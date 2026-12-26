import { mediaRefInput } from "@moon/workbench-shared/media-ref.mjs"
import { handoff } from "../handoff"
import { pickMediaAssets } from "../ecosystem-media"
import { copyFilesToClipboard } from "./clipboard"
import { readRegisteredProjects } from "@moon/workbench-shared/project-registry.mjs"
import { readWorkspaceDocument } from "@moon/workbench-shared/workspace-document.mjs"
import { getSharedCore, workbenchDataRoot } from "../core"
import { trash } from "./trash"
import { linkedRun } from "@/images/creation"
import { prepare, checkTraining } from "@/images/training"
import { execution, issues } from "@/images/generation"
import type { Item } from "@/images/model"
import { Readable } from "node:stream"
import { createReadStream } from "node:fs"
import { createHash, randomBytes, createHmac } from "node:crypto"
import { readFile, stat } from "node:fs/promises"
import type { DatabaseSync } from "node:sqlite"
import { randomUUID } from "node:crypto"
import {
  asset,
  settings,
  resolvedOriginal,
  cleanLocal,
  rollbackFiles,
  register,
  ref,
  cli,
  libraries,
  openMedia,
  usable,
  batch,
  Problem,
  check,
  publicRef,
  mediaApplication,
  mediaVersion,
  type Settings,
  type Asset,
  type Ref,
} from "./media"
import {
  open,
  list,
  commit as storeItems,
  migrate,
  legacy,
  trainingRows,
  migrateTraining,
} from "./store"
import { checkStoredVideos, limit } from "./validation"
import type { Collection } from "@/images/model"

type Input = {
  handoffId?: string
  history?: string[]
  tickets?: string[]
  paths?: Record<string, string>
  scope?: Collection
  mediaType?: string
  kind?: string
  offset?: number
  limit?: number
  libraryId?: string
  query?: string
  cursor?: string
  ids?: string[]
  items?: unknown[]
  clear?: boolean
}
const json = (data: unknown) =>
  Response.json(data, { headers: { "Cache-Control": "no-store" } })
function validIds(ids?: string[]) {
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 256 ||
    !ids.every((id) => typeof id === "string" && /^[a-f0-9-]{32,64}$/.test(id))
  )
    throw new Problem("请选择 1 至 256 张图片")
  return ids
}
function hidden(db: DatabaseSync) {
  const active = new Set(
    db
      .prepare(
        "SELECT DISTINCT checksum FROM media_assets a JOIN links l ON l.asset=a.id JOIN records r ON r.id=l.owner WHERE r.scope='active'"
      )
      .all()
      .map((x) => x.checksum)
  )
  return new Set(
    db
      .prepare(
        `SELECT a.checksum,a.token,a.library lib,json_extract(a.data,'$.relPath') rel FROM media_assets a JOIN links l ON a.id=l.asset JOIN records r ON r.id=l.owner GROUP BY a.id HAVING max(r.scope='active')=0`
      )
      .all()
      .flatMap((r) => [
        r.lib + "/" + r.rel,
        r.lib + "#" + r.token,
        ...(active.has(r.checksum) ? [] : ["hash:" + r.checksum]),
      ])
  )
}
type PreviewRef = Ref & { selectedMediaId?: string }
class SelectionError extends Problem {
  constructor(public invalidIds: string[]) {
    super("部分原件已失效或发生变化，请核对标记项", 409)
  }
}
type Previews = Map<string, { ref: PreviewRef; expires: number }>
const runtime = globalThis as typeof globalThis & {
  moonImagePreviews?: Previews
}
const previews = (runtime.moonImagePreviews ??= new Map())
const signingKey = randomBytes(32)
function ticket(id: string, ref: Ref) {
  return createHmac("sha256", signingKey)
    .update(JSON.stringify([id, ref]))
    .digest("hex")
}
function temp(id: string, proof?: string) {
  const row = previews.get(id)
  if ((!row || row.expires < Date.now()) && proof) {
    const [signature, payload] = proof.split(".")
    if (payload && payload.length < 16000) {
      const value = JSON.parse(
        Buffer.from(payload, "base64url").toString()
      ) as PreviewRef
      if (
        (value.version || value.sha256 || value.fileRef) &&
        ticket(id, value) === signature
      )
        return value
    }
  }
  if (!row || row.expires < Date.now())
    throw new Problem("搜索结果已过期，请重新搜索", 410)
  return row.ref
}
async function commit(db: DatabaseSync, s: Settings, form: FormData) {
  const kind = db.prepare("SELECT json_extract(data, '$.kind') kind FROM media_assets WHERE id=?")
  const records = form.getAll("item")
  form.delete("item")
  for (const raw of records) {
    if (typeof raw !== "string") throw new Problem("缺少记录数据")
    let item: Item
    try {
      item = JSON.parse(raw)
    } catch {
      throw new Problem("无法解析记录")
    }
    checkStoredVideos(item, (id) => kind.get(id)?.kind === "video")
    if (item?.kind === "project" && typeof item.fields?.workspaceId === "string") {
      const { workspaceId, ...fields } = item.fields
      if (!fields.projectId && workspaceId.trim()) {
        const projects = await readRegisteredProjects(
          getSharedCore().projectDataRoot ?? workbenchDataRoot(), readWorkspaceDocument
        )
        const match = projects.find((p: { id: string }) => p.id === workspaceId)
          ?? projects.find((p: { workspaceId?: string; aliases?: string[] }) =>
            p.workspaceId === workspaceId || p.aliases?.includes(workspaceId))
        fields.projectId = match?.id || workspaceId.trim()
      }
      form.append("item", JSON.stringify({ ...item, fields }))
    } else form.append("item", raw)
  }
  return storeItems(db, s, form)
}

async function operation(
  db: DatabaseSync,
  s: Settings,
  name: string,
  input: Input,
  signal: AbortSignal
): Promise<unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Problem("请求格式错误")
  const {
    scope = "active",
    kind,
    offset,
    limit: pageSize,
    libraryId,
    query = "",
    cursor = "",
  } = input
  const video = (input.mediaType ?? kind) === "video"
  const mediaKind = video ? "video" : "image"
  switch (name) {
    case "fingerprints":
      return validIds(input.ids).map((id) => ({
        id,
        hash:
          db.prepare("SELECT checksum FROM media_assets WHERE id=?").get(id)
            ?.checksum || id,
      }))
    case "workspaces": {
      try {
        const root = getSharedCore().projectDataRoot ?? workbenchDataRoot()
        const projects = await readRegisteredProjects(root, readWorkspaceDocument, signal)
        return {
          available: true,
          items: projects.map((p: { id: string; workspaceId?: string; aliases?: string[]; name: string; available: boolean; metadata?: { label?: string } }) => ({
            projectId: p.id,
            aliases: [...(p.aliases || []), ...(p.workspaceId ? [p.workspaceId] : [])],
            name: p.name,
            available: p.available,
            label: p.metadata?.label,
          })),
        }
      } catch (error) {
        if (signal?.aborted) throw error
        return { available: false, items: [], error: error instanceof Error ? error.message : "项目名录读取失败" }
      }
    }
    case "storage":
      return { library: s.library, scope: s.managedScope, configured: !!s.media }
    case "checkTrash":
    case "purgeTrash": {
      const { detached, ...result } = trash(
        db,
        input.items,
        name === "purgeTrash",
        input.clear === true
      )
      return {
        ...result,
        kept: result.deleted ? await cleanLocal(db, s, detached) : [],
      }
    }
    case "migrateTraining":
      return migrateTraining(db, s)
    case "validateTraining":
    case "prepareTraining": {
      const rows = trainingRows(db),
        job = rows.find(
          (i) => i.id === validIds(input.ids)[0] && i.fields.type === "任务"
        )
      if (!job) throw new Problem("训练任务不存在", 404)
      const issue = checkTraining(job, rows)
      if (issue) throw new Problem(issue, 409)
      const request = prepare(job, rows)
      const files = [
        ...request.groups.flatMap((g) => g.photos),
        ...request.validation,
      ]
      const errors: string[] = [],
        warnings: string[] = []
      const assets = Array.from(new Set(files.map((p) => p.src))).map((id) =>
        asset(db, id)
      )
      for (const a of assets) {
        try {
          await resolvedOriginal(db, s, a)
        } catch {
          errors.push("原件离线或已变更 " + a.name)
        }
      }
      if (request.groups.some((g) => g.photos.some((p) => !p.caption)))
        warnings.push("部分素材未标注")
      if (request.framework !== "AI Toolkit")
        warnings.push("自定义配置请按清单手动映射目录和重复次数")
      if (errors.length && name === "prepareTraining")
        throw new Problem(errors[0], 409)
      return {
        mode: "manual",
        errors,
        warnings,
        images: assets.length,
        rev: job.rev,
        ...(name === "prepareTraining" ? { request } : {}),
      }
    }
    case "prepareExecution":
    case "checkWeights": {
      const keys = validIds(input.ids)
      const query = db.prepare(
        "SELECT data FROM records WHERE scope='active' AND id=?"
      )
      const records = keys.map((id) => {
        const row = query.get(id)
        if (!row) throw new Problem("资产或任务不存在", 404)
        return JSON.parse(String(row.data)) as Item
      })
      if (name === "prepareExecution") {
        const i = records[0]
        if (records.length !== 1 || i.kind !== "run")
          throw new Problem("请选择一条正式生成记录")
        const recipe =
          i.meta?.recipe && !i.fields.recipe
            ? query.get(i.meta.recipe)
            : undefined
        const run = recipe ? linkedRun(i, [JSON.parse(String(recipe.data))]) : i
        return {
          request: execution(run),
          ...issues(run.fields, run.photos),
          mode: "manual",
        }
      }
      const result = []
      for (const i of records) {
        signal.throwIfAborted()
        const p = i.fields.path
        if (i.kind !== "asset" || i.fields.type !== "LoRA")
          throw new Problem("只能检查登记的 LoRA")
        if (!/^[a-z]:[\\/].+\.safetensors$/i.test(p || "")) {
          result.push({ id: i.id, status: "远程或未登记" })
          continue
        }
        try {
          const file = await stat(p)
          if (!file.isFile() || !file.size) throw Error()
          const hash = createHash("sha256")
          for await (const chunk of createReadStream(p, { signal }))
            hash.update(chunk)
          const digest = hash.digest("hex")
          result.push({
            id: i.id,
            size: file.size,
            hash: digest,
            status: !i.fields.hash
              ? "可读，尚无校验基准"
              : i.fields.hash === digest
                ? "校验一致"
                : "校验不符",
          })
        } catch {
          result.push({ id: i.id, status: "文件不可读" })
        }
      }
      return result
    }
    case "list": {
      const page = list(db, scope, kind, offset, pageSize, input.history)
      return {
        ...page,
        revision: db
          .prepare(
            "SELECT count(*) n,coalesce(sum(json_extract(data,'$.rev')),0) total,max(json_extract(data,'$.updated')) stamp FROM entries"
          )
          .get(),
      }
    }
    case "batchUpdate": {
      if (
        !Array.isArray(input.items) ||
        !input.items.length ||
        input.items.length > 200
      )
        throw new Problem("批量保存需要 1 至 200 条记录")
      const form = new FormData()
      for (const item of input.items) form.append("item", JSON.stringify(item))
      return commit(db, s, form)
    }
    case "migrate":
      return migrate(db, s, input.paths)
    case "mediaStatus": {
      const { capabilities } = await mediaVersion(s, signal)
      return {
        capabilities,
        defaultLibrary: s.library,
        libraries: (await libraries(s))
          .filter((l) => !s.library || l.id === s.library)
          .map(({ id, name }) => ({ id, name })),
      }
    }
    case "searchAssets": {
      if (
        (s.library && s.library !== libraryId) ||
        typeof libraryId !== "string" ||
        !/^lib_[a-z0-9]+$/.test(libraryId) ||
        typeof query !== "string" ||
        query.length > 256 ||
        typeof cursor !== "string" ||
        cursor.length > 4096
      )
        throw new Problem("无效的媒体库或搜索条件")
      const blocked = hidden(db)
      const items = []
      let next = cursor
      for (let i = 0; i < 6; i++) {
        const data = await cli<{
          items: { primaryFile: Asset; mediaId?: string }[]
          nextCursor?: string
        }>(
          s,
          [
            "search",
            ...((await mediaVersion(s, signal)).capabilities.includes("summary")
              ? ["--summary"]
              : []),
            "--library",
            libraryId,
            "--type",
            mediaKind,
            "--limit",
            "36",
            ...(next ? ["--cursor", next] : []),
            "--",
            query,
          ],
          undefined,
          signal
        )
        for (const { primaryFile: f, mediaId } of data.items || []) {
          if (
            !f ||
            blocked.has(libraryId + "/" + f.relPath) ||
            blocked.has(libraryId + "#" + f.fileRef) ||
            blocked.has("hash:" + f.sha256) ||
            !(
              video ? /\.(mp4|webm|mov|m4v)$/i : /\.(jpg|jpeg|png|webp)$/i
            ).test(f.relPath)
          )
            continue
          const id = randomUUID()
          if (previews.size >= 4096)
            previews.delete(previews.keys().next().value!)
          previews.set(id, {
            ref: { ...publicRef(f), libraryId, selectedMediaId: mediaId },
            expires: Date.now() + 1800000,
          })
          const ref = previews.get(id)!.ref
          items.push({
            id,
            name: f.name,
            relPath: f.relPath,
            ticket:
              ticket(id, ref) +
              "." +
              Buffer.from(JSON.stringify(ref)).toString("base64url"),
          })
        }
        next = data.nextCursor || ""
        if (!next || items.length >= 18) break
      }
      return { items, cursor: next }
    }
    case "acceptMedia":
    case "pickAssets":
    case "selectAssets": {
      let rows: Asset[]
      if (name === "acceptMedia") {
        const transfer = await handoff({
          op: "read",
          target: "images",
          action: "attach",
          id: input.handoffId || "",
        })
        const refs =
          transfer.resources as import("@moon/workbench-shared/resource-ref.mjs").ResourceRef[]
        if (!refs.length || refs.some((ref) => ref.kind !== mediaKind))
          throw new Problem("请选择与交付一致的素材类型")
        const inputs = refs.map(mediaRefInput)
        rows = await batch(s, "resolve", inputs, signal)
        for (const [i, row] of rows.entries()) {
          const ref = refs[i]
          if (
            !usable(row) ||
            row.libraryId !== inputs[i].libraryId ||
            (inputs[i].sha256 && row.sha256 !== inputs[i].sha256) ||
            (ref.revision &&
              ref.revision !== row.sha256 &&
              ref.revision !== row.version)
          )
            throw new Problem(
              "原件不可用或已变化：" + (ref.snapshot?.title || ref.id),
              409
            )
        }
      } else if (name === "selectAssets") {
        const ids = validIds(input.ids)
        const invalid: string[] = []
        const bindings: (string | undefined)[] = []
        const refs = ids.map((id, index) => {
          try {
            const { selectedMediaId, ...r } = temp(id, input.tickets?.[index])
            if (r.libraryId !== libraryId) throw new Problem("素材库已切换")
            bindings[index] = selectedMediaId
            return r
          } catch {
            invalid.push(id)
            return null
          }
        })
        if (invalid.length) throw new SelectionError(invalid)
        rows = await batch(
          s,
          "resolve",
          refs.filter((ref): ref is Ref => ref !== null), signal
        )
        rows.forEach((row, index) => {
          if (row.status === "offline" || row.status === "error") check(row)
          if (
            !usable(row) ||
            (bindings[index] && bindings[index] !== row.mediaId)
          )
            invalid.push(ids[index])
        })
        if (invalid.length) throw new SelectionError(invalid)
      } else {
        const initialLibrary = s.library || libraryId
        rows = await pickMediaAssets(mediaApplication(s), {
          kind: mediaKind,
          formats: video ? [] : ["jpeg", "png", "webp"],
          libraryId: initialLibrary && /^lib_[a-z0-9]+$/.test(initialLibrary)
            ? initialLibrary : undefined,
        }, signal)
      }
      const blocked = hidden(db)
      for (const a of rows) {
        check(a, mediaKind)
        if (video && !/\.(mp4|webm|mov|m4v)$/i.test(a.relPath))
          throw new Problem("请选择 MP4、WebM、MOV 或 M4V 视频")
        if (
          !video &&
          !["image/jpeg", "image/png", "image/webp"].includes(a.mime)
        )
          throw new Problem("请选择 JPEG、PNG 或 WebP 图片")
        if (
          blocked.has(a.libraryId + "/" + a.relPath) ||
          blocked.has(a.libraryId + "#" + a.fileRef) ||
          blocked.has("hash:" + a.sha256)
        )
          throw new Problem("仅用于训练或归档的素材不能直接用于日常创作")
      }
      db.exec("BEGIN IMMEDIATE")
      const result = rows.map((a) => ({
        src: register(db, a).id,
        ...(video ? { mediaType: "video" } : {}),
        detail: a.name,
        origin: "",
      }))
      db.exec("COMMIT")
      return result
    }
    case "assetInfo": {
      const a = asset(db, validIds(input.ids)[0])
      return { libraryId: a.libraryId, mode: a.mode, relPath: a.relPath }
    }
    case "copyAssets": {
      const files = []
      for (const id of validIds(input.ids)) {
        signal.throwIfAborted()
        const stored = asset(db, id)
        if (stored.kind !== "image") throw new Problem("只支持复制参考图片")
        await resolvedOriginal(db, s, stored)
        const { path, name } = asset(db, id)
        files.push({ path, name })
      }
      return copyFilesToClipboard(s.directory, files, signal)
    }
    case "openAsset":
    case "resolveAssets": {
      const rows = validIds(input.ids).map((id) => asset(db, id))
      const results = await batch(
        s,
        "resolve",
        rows.filter((a) => a.libraryId).map(ref), signal
      )
      const output = []
      for (const a of rows) {
        const r = a.libraryId
          ? results.shift()!
          : await resolvedOriginal(db, s, a).then(
              () => a,
              () => ({ ...a, status: "missing" })
            )
        if (r.status === "moved") register(db, r, a.mode, a.id)
        if (name === "openAsset") return openMedia(s, check(r, a.kind))
        output.push({
          id: a.id,
          status: r.status,
          relPath: r.relPath || a.relPath,
          candidates: r.candidates,
          width: r.width,
          height: r.height,
          mode: a.mode,
          libraryId: a.libraryId,
        })
      }
      return output
    }
    default:
      throw new Problem("未知影像操作", 404)
  }
}

type Waiter = {
  input: Ref
  done: (a: Asset) => void
  fail: (e: unknown) => void
}
const queue = new Map<string, Waiter[]>()
function thumbnail(s: Settings, input: Ref) {
  return new Promise<Asset>((done, fail) => {
    const key = s.directory
    let jobs = queue.get(key)
    if (!jobs) {
      jobs = []
      queue.set(key, jobs)
      setTimeout(async () => {
        const work = queue.get(key)!
        queue.delete(key)
        try {
          const result = await batch(
            s,
            "thumbnail",
            work.map((w) => w.input)
          )
          work.forEach((w, i) => w.done(result[i]))
        } catch (e) {
          work.forEach((w) => w.fail(e))
        }
      }, 24)
    }
    jobs.push({ input, done, fail })
  })
}
const image = (bytes: Uint8Array, mime: string) =>
  new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": mime,
      "Cache-Control": "private, no-cache",
      "X-Content-Type-Options": "nosniff",
    },
  })
async function binary(
  db: DatabaseSync,
  s: Settings,
  id: string,
  small: boolean,
  range: string | null
) {
  if (legacy(db)) {
    const old = db.prepare("SELECT mime,bytes FROM assets WHERE id=?").get(id)
    if (old) return image(old.bytes as Uint8Array, String(old.mime))
  }
  const a = id.includes("-") ? null : asset(db, id)
  if (!a || (small && a.libraryId && s.media)) {
    try {
      const result = await thumbnail(s, a ? publicRef(a) : publicRef(temp(id)))
      if (usable(result)) return image(await readFile(result.path), result.mime)
    } catch (e) {
      if (!a) throw e
    }
  }
  if (!a) throw new Problem("预览不可用", 404)
  if (a.kind === "video") {
    if (small) throw new Problem("视频缩略图不可用", 404)
    if (!a.libraryId) await resolvedOriginal(db, s, a)
    const file = a.libraryId
      ? check((await batch(s, "resolve", [ref(a)]))[0], "video")
      : a
    if (file.sha256 !== a.sha256 || file.libraryId !== a.libraryId)
      throw new Problem("视频原件已变更", 409)
    const { size } = await stat(file.path)
    const match = range?.match(/^bytes=(\d*)-(\d*)$/)
    const start = match
      ? match[1]
        ? Number(match[1])
        : Math.max(0, size - Number(match[2]))
      : 0
    const end =
      match?.[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
    if (start > end || (range && !match))
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": "bytes */" + size },
      })
    const mime = /\.webm$/i.test(file.relPath)
      ? "video/webm"
      : /\.mov$/i.test(file.relPath)
        ? "video/quicktime"
        : "video/mp4"
    const stream = createReadStream(file.path, { start, end })
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      status: range ? 206 : 200,
      headers: {
        "Accept-Ranges": "bytes",
        "Content-Type": mime,
        "Content-Length": String(end - start + 1),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-cache",
        ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
      },
    })
  }
  return image(await resolvedOriginal(db, s, a), a.mime)
}

const writer = globalThis as typeof globalThis & {
  moonImageWrites?: Promise<void>
}
writer.moonImageWrites ??= Promise.resolve()
export async function handle(request: Request, name?: string) {
  if (
    name
      ? ["batchUpdate", "migrateTraining", "purgeTrash", "migrate"].includes(
          name
        )
      : request.method !== "GET"
  ) {
    const task = writer.moonImageWrites!.then(() => dispatch(request, name))
    writer.moonImageWrites = task.then(
      () => {},
      () => {}
    )
    return task
  }
  return dispatch(request, name)
}
async function dispatch(request: Request, name?: string) {
  let storage: Settings | undefined
  let db: DatabaseSync | undefined
  try {
    const s = await settings()
    storage = s
    s.created = new Set()
    db = open(s)
    if (Number(request.headers.get("content-length")) > limit)
      throw new Problem("单次上传不能超过 64 MB", 413)
    if (name) {
      const input = await request.json().catch(() => {
        throw new Problem("请求需要 JSON")
      })
      return json({
        value: await operation(db, s, name, input, request.signal),
      })
    }
    if (request.method === "GET") {
      const p = new URL(request.url).searchParams,
        id = p.get("asset")
      if (id !== null)
        return await binary(
          db,
          s,
          id,
          p.get("size") === "thumb",
          request.headers.get("range")
        )
      const scope = (p.get("scope") ?? "active") as Collection
      const result = list(db, scope)
      while (result.next !== null) {
        const more = list(db, scope, undefined, result.next)
        result.items.push(...more.items)
        result.next = more.next
      }
      return json({ items: result.items, counts: result.counts })
    }
    if (request.method === "DELETE") {
      const key = await request.json().catch(() => null)
      if (!key || typeof key.id !== "string" || !Number.isSafeInteger(key.rev))
        throw new Problem("需要记录标识和版本")
      const { detached, ...result } = trash(db, [key], true, false)
      return json({
        ...result,
        ok: true,
        kept: await cleanLocal(db, s, detached),
      })
    }
    const form = await request.formData().catch(() => {
      throw new Problem("无效表单")
    })
    const data = await commit(db, s, form)
    return json(
      request.method === "POST" && "items" in data ? data.items?.[0] : data
    )
  } catch (e) {
    if (db && storage) {
      try {
        db.exec("ROLLBACK")
      } catch {}
      await rollbackFiles(db, storage).catch(() => {})
    }
    const status =
      e instanceof Problem
        ? e.status
        : typeof e === "object" && e && "status" in e
          ? Number(e.status)
          : 500
    if (status === 500) console.error("image-workbench", e)
    return Response.json(
      {
        ...(e instanceof SelectionError ? { invalidIds: e.invalidIds } : {}),
        error:
          (e instanceof Error && status < 500) || e instanceof Problem
            ? (e as Error).message
            : "无法访问影像数据，请检查存储及媒体库配置",
      },
      { status }
    )
  } finally {
    db?.close()
  }
}
