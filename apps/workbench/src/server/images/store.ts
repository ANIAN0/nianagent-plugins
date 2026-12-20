import { createHash } from "node:crypto"
import { checkTraining } from "@/images/training"
import { layers, finish, issues } from "@/images/generation"
import { DatabaseSync } from "node:sqlite"
import { join } from "node:path"
import {
  collections,
  labels,
  recordVersion,
  type Item,
  type Collection,
} from "@/images/model"
import {
  Problem,
  asset,
  original,
  register,
  upload,
  uploadMany,
  check,
  batch,
  digest,
  type Settings,
  type Asset,
} from "./media"
import { replaceRef, parse, prepareFiles, checkRun } from "./validation"

export function open(s: Settings) {
  const db = new DatabaseSync(join(s.directory, "images.db"))
  db.exec("PRAGMA busy_timeout=3000")
  if (
    !db.prepare("SELECT 1 FROM sqlite_master WHERE name='media_assets'").get()
  ) {
    db.exec(`BEGIN IMMEDIATE;
 CREATE TABLE IF NOT EXISTS entries(id TEXT PRIMARY KEY,data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS links(owner TEXT,asset TEXT,PRIMARY KEY(owner,asset));
 CREATE INDEX IF NOT EXISTS by_asset ON links(asset);
 CREATE TABLE IF NOT EXISTS media_assets(id TEXT PRIMARY KEY,library TEXT NOT NULL,token TEXT NOT NULL,checksum TEXT NOT NULL,data TEXT NOT NULL,UNIQUE(library,token,checksum));
 CREATE INDEX IF NOT EXISTS by_checksum ON media_assets(checksum);
 CREATE VIEW IF NOT EXISTS records AS SELECT id,data,json_extract(data,'$.kind') kind,
 CASE WHEN json_extract(data,'$.shelf')='training' OR json_extract(data,'$.previousShelf')='training' THEN 'training' ELSE 'creation' END purpose,
 CASE WHEN json_extract(data,'$.shelf') IN ('trash','archive') THEN json_extract(data,'$.shelf') ELSE 'active' END lifecycle,
 coalesce(nullif(json_extract(data,'$.shelf'),''),'active') scope FROM entries;
 CREATE INDEX IF NOT EXISTS by_scope ON entries(coalesce(nullif(json_extract(data,'$.shelf'),''),'active'),json_extract(data,'$.kind'));
 CREATE VIEW IF NOT EXISTS media_uses AS SELECT r.id owner,r.scope, f.key slot,p.key position,json_extract(p.value,'$.src') asset,json_extract(p.value,'$.role') role,p.value details
 FROM records r,json_each(r.data) f,json_each(f.value) p WHERE f.key IN ('photos','outputs');
 CREATE VIEW IF NOT EXISTS task_snapshots AS SELECT id,scope,json_extract(data,'$.fields') parameters,json_extract(data,'$.fields.character') characterId,json_extract(data,'$.fields.promptId') promptId,json_extract(data,'$.fields.preset') presetId,json_extract(data,'$.fields.parent') parentId FROM records WHERE kind='run';
 CREATE VIEW IF NOT EXISTS prompt_versions AS SELECT r.id owner,v.key+1 version,v.value data FROM records r,json_each(r.data,'$.versions') v WHERE kind='prompt';
 COMMIT;`)
  }
  db.exec(
    "CREATE TABLE IF NOT EXISTS image_receipts (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, mapping TEXT NOT NULL)"
  )
  return db
}
export function legacy(db: DatabaseSync) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE name='assets'").get()
}
export function list(
  db: DatabaseSync,
  scope: Collection,
  kind?: string,
  offset = 0,
  limit = 500,
  history?: string[]
) {
  if (
    !collections.includes(scope) ||
    (kind !== undefined && !Object.hasOwn(labels, kind)) ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 500
  )
    throw new Problem("无效的影像库范围或分页参数")
  const counts: Record<string, number> = {}
  for (const r of db
    .prepare(
      "SELECT CASE WHEN scope='active' THEN kind ELSE scope END bucket,count(*) n FROM records GROUP BY bucket"
    )
    .all())
    counts[String(r.bucket)] = Number(r.n)
  const include = Array.isArray(history)
    ? Object.keys(labels).filter((k) => history.includes(k))
    : []
  const projection =
    history === undefined
      ? "data"
      : "CASE WHEN kind IN (" +
        include.map(() => "?").join(",") +
        ") THEN data ELSE json_remove(data,'$.versions') END AS data"
  const rows = db
    .prepare(
      "SELECT " +
        projection +
        " FROM records WHERE scope=? AND (? IS NULL OR kind=?) ORDER BY json_extract(records.data,'$.updated') DESC,id LIMIT ? OFFSET ?"
    )
    .all(...include, scope, kind ?? null, kind ?? null, limit + 1, offset)
  return {
    counts,
    items: rows.slice(0, limit).map((r) => JSON.parse(String(r.data)) as Item),
    next: rows.length > limit ? offset + limit : null,
  }
}
export function trainingRows(db: DatabaseSync) {
  return db
    .prepare(
      "SELECT data FROM records WHERE scope='training' AND kind='training'"
    )
    .all()
    .map((x) => JSON.parse(String(x.data)) as Item)
}
export async function migrateTraining(db: DatabaseSync, s: Settings) {
  if (!s.library) throw new Problem("请先配置统一媒体库")
  const rows = db
    .prepare(
      "SELECT DISTINCT a.id FROM media_uses u JOIN media_assets a ON a.id=u.asset WHERE u.scope='training' AND a.library=''"
    )
    .all()
  let migrated = 0
  try {
    for (let k = 0; k < rows.length; k += 24) {
      const files = new Map<
        string,
        { bytes: Buffer; mime: string; folder: string }
      >()
      for (const row of rows.slice(k, k + 24)) {
        const a = asset(db, String(row.id))
        if (a.id !== a.sha256) throw new Problem("来源标识异常", 409)
        files.set(a.id, {
          bytes: await original(a),
          mime: a.mime,
          folder: "模型训练",
        })
      }
      const uploads = await uploadMany(s, files)
      db.exec("BEGIN IMMEDIATE")
      for (const [hash, a] of uploads) {
        register(db, a, "managed", hash)
        migrated++
      }
      db.exec("COMMIT")
    }
  } catch (e) {
    throw new Problem(
      "已迁移 " +
        migrated +
        " / " +
        rows.length +
        " 项，可重试继续。" +
        (e instanceof Problem ? e.message : "请检查媒体库"),
      409
    )
  }
  return { migrated, library: s.library }
}
export async function migrate(
  db: DatabaseSync,
  s: Settings,
  paths?: Record<string, string>
) {
  if (!legacy(db)) return { migrated: 0 }
  if (!s.library) throw new Problem("请先配置迁移来源媒体库")
  const ids = db
    .prepare("SELECT id FROM assets ORDER BY id")
    .all()
    .map((r) => String(r.id))
  const matches = await batch(
    s,
    paths ? "resolve" : "locate",
    ids.map((sha256) => {
      const relPath = paths?.[sha256]
      if (paths && (!relPath || typeof relPath !== "string"))
        throw new Problem("缺少迁移路径")
      return { libraryId: s.library, sha256, relPath: relPath || "" }
    })
  )
  const rows: Asset[] = []
  for (const [i, id] of ids.entries()) {
    const a = matches[i]
    if (a.status === "available" && a.sha256 === id) {
      rows.push(check(a))
      continue
    }
    if (paths) throw new Problem("来源文件校验失败 " + id + " " + a.status, 409)
    const old = db.prepare("SELECT mime,bytes FROM assets WHERE id=?").get(id)!
    const bytes = Buffer.from(old.bytes as Uint8Array)
    if (digest(bytes) !== id) throw new Problem("旧素材校验失败", 409)
    rows.push(await upload(s, bytes, String(old.mime)))
  }
  db.prepare("VACUUM INTO ?").run(
    join(s.directory, "images.before-media-" + Date.now() + ".db")
  )
  db.exec("BEGIN IMMEDIATE")
  if (
    JSON.stringify(ids) !==
    JSON.stringify(
      db
        .prepare("SELECT id FROM assets ORDER BY id")
        .all()
        .map((r) => String(r.id))
    )
  )
    throw new Problem("迁移期间素材发生变化，请重试", 409)
  for (const [i, a] of rows.entries()) {
    if (a.sha256 !== ids[i]) throw new Problem("迁移校验失败", 409)
    register(db, a, a.libraryId === s.library ? "external" : "managed", ids[i])
  }
  if (
    db
      .prepare(
        "SELECT 1 FROM media_uses u LEFT JOIN media_assets a ON u.asset=a.id WHERE a.id IS NULL LIMIT 1"
      )
      .get()
  )
    throw new Problem("存在未迁移的关联", 409)
  const uses = db.prepare("SELECT count(*) n FROM media_uses").get()!.n
  db.exec("DROP TABLE assets; PRAGMA user_version=2; COMMIT")
  return {
    migrated: rows.length,
    external: rows.filter((a) => a.libraryId === s.library).length,
    uses,
  }
}
export async function commit(
  db: DatabaseSync,
  s: Settings,
  form: FormData | null,
  remove?: { id: string; rev: number }
) {
  const raw = remove ? [null] : form!.getAll("item")
  if (!raw.length || raw.length > 200)
    throw new Problem("请一次保存 1 至 200 条记录")
  const content = createHash("sha256").update(JSON.stringify(raw))
  if (form)
    for (const [k, v] of form)
      if (typeof v !== "string")
        content.update(k).update(Buffer.from(await v.arrayBuffer()))
  const fingerprint = content.digest("hex")
  const replay = remove
    ? []
    : raw.map((v) => {
        if (typeof v !== "string") return
        let key
        try {
          key = JSON.parse(v)
        } catch {
          return
        }
        if (typeof key?.id !== "string" || !Number.isSafeInteger(key.rev))
          return
        return db
          .prepare(
            "SELECT r.data, a.mapping FROM image_receipts a JOIN entries r ON r.id=a.id WHERE a.id=? AND a.fingerprint=? AND json_extract(r.data,'$.rev')=?"
          )
          .get(key.id, fingerprint, key.rev + 1)
      })
  if (replay.length && replay.every((x) => !!x))
    return {
      items: replay.map((x) => JSON.parse(String(x!.data)) as Item),
      mapping: JSON.parse(String(replay[0]!.mapping)),
    }
  const ids = new Set<string>(),
    changes: { item: Item | null; key: { id: string; rev: number } }[] = []
  const prepared = new Map<string, string>()
  const local = new Map<Item, Map<import("@/images/model").Photo, string>>()
  const pending = new Map<
    string,
    { bytes: Buffer; mime: string; folder: string }
  >()
  function previous(key: { id: string; rev: number }) {
    const row = db.prepare("SELECT data FROM entries WHERE id=?").get(key.id)
    const old: Item | undefined = row ? JSON.parse(String(row.data)) : undefined
    if ((old?.rev ?? 0) !== key.rev || (!old && remove))
      throw new Problem("记录已变更，请刷新后重试", 409)
    return old
  }
  for (const v of raw) {
    const single = new FormData()
    if (typeof v === "string") single.set("item", v)
    const item = remove ? null : finish(parse(single))
    if (
      item &&
      (item.kind === "preset" || (item.kind === "run" && !item.rev))
    ) {
      const issue = issues(
        item.fields,
        item.kind === "run" ? item.photos : undefined
      ).errors[0]
      if (issue) throw new Problem(issue)
    }
    if (
      item?.kind === "asset" &&
      !["基础模型", "LoRA", "运行环境"].includes(item.fields.type)
    )
      throw new Problem("资产类型不正确")
    const key = item || remove!
    if (
      !key ||
      typeof key.id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(key.id) ||
      !Number.isSafeInteger(key.rev) ||
      ids.has(key.id)
    )
      throw new Problem("无效或重复的记录标识或版本")
    ids.add(key.id)
    previous(key)
    if (item) {
      local.set(
        item,
        new Map(
          [...item.photos, ...item.outputs]
            .filter((p) => p.src.startsWith("blob:"))
            .map((p) => [p, p.src])
        )
      )
    }
    if (item)
      for (const [hash, file] of await prepareFiles(item, form!, prepared))
        pending.set(hash, {
          ...file,
          folder:
            item.shelf === "training"
              ? "模型训练"
              : item.kind === "run" && item.outputs.some((p) => p.src === hash)
                ? "生成作品"
                : item.kind === "character"
                  ? "角色原图"
                  : "参考素材",
        })
    changes.push({ item, key })
  }
  const uploads = await uploadMany(s, pending)
  db.exec("BEGIN IMMEDIATE")
  const mapped = new Map<string, string>()
  for (const [hash, a] of uploads)
    mapped.set(hash, register(db, a, "managed").id)
  for (const [item, refs] of local) {
    for (const [photo] of refs) {
      const next = mapped.get(photo.src)
      if (next) {
        replaceRef(item, photo.src, next)
        photo.src = next
      }
    }
  }
  const catalog = db
    .prepare(
      "SELECT data FROM records WHERE scope='active' AND kind IN ('asset','preset','project')"
    )
    .all()
    .map((r) => JSON.parse(String(r.data)) as Item)
  const digests = new Map<string, string>()
  const lookup = db.prepare("SELECT checksum FROM media_assets WHERE id=?")
  function checksum(src: string) {
    const cached = digests.get(src)
    if (cached) return cached
    const value = String(lookup.get(src)?.checksum || src)
    digests.set(src, value)
    return value
  }
  const byContent = (i: Item) => ({
    ...i,
    photos: i.photos.map((p) => ({ ...p, src: checksum(p.src) })),
  })
  const projected = [
    ...changes.flatMap((c) => (c.item && !c.item.shelf ? [c.item] : [])),
    ...catalog.filter((x) => !ids.has(x.id)),
  ]
  for (const { item, key } of changes) {
    const old = previous(key)
    if (item && !item.shelf && !old && ["run", "preset"].includes(item.kind)) {
      const refs = [
        item.fields.runtimeId,
        item.fields.modelId,
        ...layers(item.fields)
          .filter((x) => !x.off)
          .map((x) => x.id),
      ]
      if (
        refs.some(
          (id) =>
            /^[0-9a-f-]{36}$/.test(id || "") &&
            !projected.some((x) => x.id === id && x.kind === "asset")
        )
      )
        throw new Problem("关联资产已归档或缺失，请重新选择", 409)
    }
    if (
      item &&
      !item.shelf &&
      ((item.kind === "preset" && !old?.shelf) || (item.kind === "run" && !old))
    ) {
      const assets = projected.filter((a) => a.kind === "asset")
      for (const adapter of layers(item.fields).filter((x) => !x.off && x.id)) {
        const asset = assets.find((x) => x.id === adapter.id)
        if (
          asset &&
          (asset.fields.type !== "LoRA" ||
            (asset.fields.modelId &&
              item.fields.modelId &&
              asset.fields.modelId !== item.fields.modelId) ||
            (adapter.hash &&
              asset.fields.hash &&
              adapter.hash !== asset.fields.hash))
        )
          throw new Problem("权重版本或底模已变化，请重新选择", 409)
      }
      const issue = issues(
        item.fields,
        item.kind === "run" ? item.photos : undefined,
        projected
      ).errors[0]
      if (issue) throw new Problem(issue, 409)
    }
    if (item && !item.shelf && ["recipe", "run"].includes(item.kind)) {
      const project = item.meta?.project ?? item.fields.project
      const scene = item.meta?.scene ?? item.fields.scene
      if (
        project &&
        (!old ||
          old.shelf ||
          project !== (old.meta?.project ?? old.fields.project) ||
          scene !== (old.meta?.scene ?? old.fields.scene))
      ) {
        const target = projected.find(
          (p) => p.kind === "project" && p.id === project
        )
        if (
          !target ||
          (scene && !JSON.parse(target.fields.scenes || "[]").includes(scene))
        )
          throw new Problem("项目或场景已变化，请重新选择", 409)
      }
    }
    db.prepare("DELETE FROM links WHERE owner=?").run(key.id)
    if (old?.kind === "training") {
      if (
        !item &&
        trainingRows(db).some(
          (x) =>
            x.id !== key.id &&
            Object.values(x.fields).some((v) => v.split(",").includes(key.id))
        )
      )
        throw new Problem("仍有训练记录引用该条目", 409)
      if (
        item &&
        (old.fields.version ||
          item.fields.version ||
          old.fields.type !== item.fields.type)
      )
        throw new Problem("已发布的版本不可覆盖，请另存为新版本", 409)
      if (item && old.fields.type === "任务" && old.fields.state !== "草稿") {
        for (const field of [
          "trigger",
          "environment",
          "instructions",
          "validationRefs",
          "sets",
          "project",
          "config",
          "platform",
          "modelId",
          "prompts",
          "seed",
          "mode",
          "initial",
          "resume",
          "initialPath",
          "device",
          "modelPath",
          "output",
          "validationRole",
          "validationPrompt",
          ...Object.keys({ ...item.fields, ...old.fields }).filter((k) =>
            k.startsWith("repeat.")
          ),
        ])
          if (item.fields[field] !== old.fields[field])
            throw new Problem("执行输入已冻结，请复制任务", 409)
        if (
          item.fields.state === "草稿" ||
          JSON.stringify(item.photos) !== JSON.stringify(old.photos)
        )
          throw new Problem("不可覆盖已执行任务", 409)
      }
    }
    if (item?.kind === "training" && item.shelf !== "trash") {
      const all = trainingRows(db)
      if (
        item.fields.version &&
        (!all.some(
          (x) =>
            x.id === item.fields.parent &&
            x.fields.type === item.fields.type &&
            !x.fields.version
        ) ||
          all.some(
            (x) =>
              x.fields.parent === item.fields.parent &&
              x.fields.version === item.fields.version
          ))
      )
        throw new Problem("版本来源不存在或版本冲突", 409)
      if (item.fields.type === "任务") {
        const get = db.prepare("SELECT data FROM records WHERE id=?")
        for (const id of [
          item.fields.modelId,
          ...(item.fields.weights || "").split(","),
          ...(item.fields.samples || "").split(","),
          item.fields.initial,
        ].filter(Boolean)) {
          const raw = get.get(id)
          if (!raw) throw new Problem("训练关联不存在，请刷新", 409)
          const linked: Item = JSON.parse(String(raw.data))
          if (
            id === item.fields.modelId
              ? linked.fields.type !== "基础模型"
              : item.fields.samples?.split(",").includes(id)
                ? linked.kind !== "run" || linked.shelf !== "training"
                : linked.fields.type !== "LoRA" ||
                  linked.fields.modelId !== item.fields.modelId
          )
            throw new Problem("权重、训练预览与底模关联不匹配", 409)
        }
      }
      const error = checkTraining(
        byContent(item),
        item.fields.type === "任务" ? all.map(byContent) : all
      )
      if (error) throw new Problem(error)
    }
    if (!item) {
      db.prepare("DELETE FROM entries WHERE id=?").run(key.id)
      continue
    }
    if (item.kind === "run") {
      const prior = new Set(old?.outputs.map((p) => p.src))
      const retained = item.outputs.filter((p) => prior.has(p.src))
      const seen = new Set(retained.map((p) => checksum(p.src)))
      for (const p of item.outputs) {
        if (prior.has(p.src)) continue
        if (seen.has(checksum(p.src)))
          throw new Problem("该任务已有相同的成片，请移除重复图片", 409)
        seen.add(checksum(p.src))
      }
      const added = item.outputs.length > retained.length
      const removed = retained.length < (old?.outputs.length ?? 0)
      if (old && (added || removed)) {
        const meta = { ...old.meta, ...item.meta }
        const kept = new Set(retained.map((p) => p.src))
        for (const src of prior) if (!kept.has(src)) delete meta["pick." + src]
        if (added) meta.reviewFrom = String(retained.length)
        else delete meta.reviewFrom
        const selected = retained.some((p) => meta["pick." + p.src] === "正式成片")
        if (selected || (!removed && old.meta?.state === "已完成"))
          meta.state = "已完成"
        else if (!item.outputs.length) meta.state = "待执行"
        else meta.state = item.outputs.length < Number(item.fields.count) ? "部分完成" : "待选片"
        item.meta = meta
      }
    }
    if (old && old.kind !== item.kind) throw new Problem("不能更改类型")
    if (old?.kind === "run") checkRun(old, item)
    if (item.kind === "run" && !item.shelf && !old) {
      if (item.fields.recipeType === "模板" && !item.fields.character)
        throw new Problem("请为模板选择角色")
      if (/{{[^{}]+}}/.test(item.fields.resolved || item.fields.prompt || ""))
        throw new Problem("请填写提示词变量")
      const deps = new Set(
        [item.fields.parent, ...(item.fields.parents || "").split(",")].filter(
          Boolean
        )
      )
      for (const id of deps) {
        const parent = db
          .prepare(
            "SELECT data FROM records WHERE kind='run' AND scope='active' AND id=?"
          )
          .get(id)
        if (!parent) throw new Problem("前序记录不可用，请重新选择", 409)
        const source: Item = JSON.parse(String(parent.data))
        if (
          item.photos.some(
            (p) =>
              p.origin === id &&
              p.role === "上一步成片" &&
              !source.outputs.some((x) => x.src === p.src)
          )
        )
          throw new Problem("前序图片关联不正确", 409)
      }
    }
    const link = db.prepare("INSERT OR IGNORE INTO links VALUES(?,?)")
    const exists = db.prepare(
      "SELECT 1 FROM media_assets WHERE id=?" +
        (legacy(db) ? " UNION ALL SELECT 1 FROM assets WHERE id=?" : "")
    )
    const compat = legacy(db)
    for (const p of [...item.photos, ...item.outputs]) {
      if (!exists.get(...(compat ? [p.src, p.src] : [p.src])))
        throw new Problem(
          item.name + " 引用的图片不存在：" + p.detail + " " + p.src,
          409
        )
      link.run(key.id, p.src)
    }
    if (item.kind === "project") {
      let values: unknown
      try {
        values = JSON.parse(item.fields.scenes || "[]")
      } catch {
        throw new Problem("无效项目场景")
      }
      if (
        !Array.isArray(values) ||
        !values.every((x) => typeof x === "string" && x.trim()) ||
        new Set(values).size !== values.length
      )
        throw new Problem("请检查场景名称")
      if (
        projected.some(
          (p) =>
            p.kind === "project" &&
            p.id !== item.id &&
            p.name.trim() === item.name.trim()
        )
      )
        throw new Problem("项目名称重复", 409)
      const used = db
        .prepare("SELECT data FROM records WHERE kind IN ('run','recipe')")
        .all()
      for (const row of used) {
        const original = JSON.parse(String(row.data)) as Item
        const x =
          changes.find((c) => c.item?.id === original.id)?.item ?? original
        const scene = x.meta?.scene ?? x.fields.scene
        if (
          (x.meta?.project ?? x.fields.project) === item.id &&
          scene &&
          !values.includes(scene)
        )
          throw new Problem("场景仍被记录或归档引用：" + scene, 409)
      }
    }
    if (item.kind === "recipe") {
      const capture = (v: Item) => ({
        _fields: JSON.stringify(v.fields),
        _photos: JSON.stringify(v.photos),
        _name: v.name,
        _note: v.note,
        _date: String(v.updated),
      })
      const history = old?.versions?.length
        ? [...old.versions]
        : old
          ? [capture(old)]
          : []
      if (
        !old ||
        JSON.stringify([item.name, item.fields, item.photos, item.note]) !==
          JSON.stringify([old.name, old.fields, old.photos, old.note])
      )
        history.push(capture({ ...item, updated: Date.now() }))
      item.versions = history
      for (const v of history)
        for (const p of JSON.parse(v._photos)) link.run(item.id, p.src)
    } else if (item.kind === "prompt") {
      if (
        !old &&
        item.versions !== undefined &&
        (!Array.isArray(item.versions) ||
          !item.versions.every(
            (v) =>
              v &&
              typeof v === "object" &&
              !Array.isArray(v) &&
              Object.values(v).every((x) => typeof x === "string")
          ))
      )
        throw new Problem("提示词历史版本无效")
      recordVersion(item, old)
      for (const v of item.versions || []) {
        const photos = JSON.parse(v._photos || "[]")
        if (!Array.isArray(photos) || photos.length > 500)
          throw new Problem("无效历史素材")
        for (const p of photos) {
          if (
            !p ||
            typeof p.src !== "string" ||
            typeof p.role !== "string" ||
            typeof p.detail !== "string" ||
            !Object.values(p).every((x) => typeof x === "string")
          )
            throw new Problem("历史图片结构无效")
          if (!exists.get(...(compat ? [p.src, p.src] : [p.src])))
            throw new Problem(
              item.name + " 历史素材缺失：" + p.detail + " " + p.src,
              409
            )
          link.run(item.id, p.src)
        }
      }
    } else if (item.kind === "preset" || item.kind === "asset") {
      const snapshot = (i: Item) => ({
        ...i.fields,
        _name: i.name,
        _note: i.note,
        _date: String(i.updated),
        _rev: String(i.rev),
      })
      const versions = old?.versions?.length
        ? [...old.versions]
        : old
          ? [snapshot(old)]
          : []
      const config = (i: Item) =>
        JSON.stringify([
          i.name,
          i.note,
          Object.entries(i.fields)
            .filter(
              ([k]) =>
                ![
                  "star",
                  "cover",
                  "folders",
                  "tags",
                  "recommended",
                  "state",
                  "characters",
                  "prompts",
                  "refs",
                  "reason",
                ].includes(k)
            )
            .sort(),
        ])
      if (!old || config(item) !== config(old))
        versions.push(
          snapshot({ ...item, updated: Date.now(), rev: item.rev + 1 })
        )
      item.versions = versions
      delete item.fields.reason
    } else delete item.versions
    item.rev++
    item.updated = Date.now()
    db.prepare("INSERT OR REPLACE INTO entries VALUES(?,?)").run(
      item.id,
      JSON.stringify(item)
    )
  }
  const mapping = Object.fromEntries(
    [...local.values()].flatMap((refs) =>
      [...refs].map(([p, src]) => [src, p.src])
    )
  )
  for (const id of ids)
    db.prepare("INSERT OR REPLACE INTO image_receipts VALUES(?,?,?)").run(
      id,
      fingerprint,
      JSON.stringify(mapping)
    )
  db.exec("COMMIT")
  return remove ? { ok: true } : { items: changes.map((x) => x.item), mapping }
}
