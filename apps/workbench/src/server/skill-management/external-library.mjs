import { checkSkillIdentity } from "./library-lock.mjs"
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
} from "node:fs/promises"
import { basename, isAbsolute, join, relative, sep } from "node:path"
import { randomUUID } from "node:crypto"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { fetchPack } from "./market-pack.mjs"
import { extractArchive, maxArchiveBytes } from "./import-archive.mjs"
import { applyReplacement } from "./replacement.mjs"
import lockfile from "proper-lockfile"
import {
  replaceJson,
  withAcquiredLock,
} from "@moon/workbench-shared/atomic-file.mjs"
import {
  compareTrees,
  equalFile,
  manifest,
  mergeVersion,
} from "./package-tree.mjs"

const run = promisify(execFile)
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"))
const copy = (source, target) =>
  cp(source, target, { recursive: true, errorOnExist: true, force: false })
const idPattern = /^external--[0-9a-f-]{36}$/
const inside = (root, child) => {
  const path = relative(root, child)
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep)
}

async function metadata(file, directoryName) {
  const head =
    (await lstat(file)).size <= 4 * 1024 * 1024
      ? (await readFile(file, "utf8")).match(
          /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\s|$)/
        )?.[1]
      : ""
  const field = (key) =>
    (head?.match(new RegExp("^" + key + ":\\s*([^\\r\\n]+)$", "m"))?.[1] || "")
      .trim()
      .replace(/^["']|["']$/g, "")
  const name = field("name") || directoryName
  return { name, description: field("description") }
}

export function externalLibrary(directory, authored) {
  const globalDirectory = join(directory, "library")
  const root = join(globalDirectory, "external")
  const entries = join(root, "entries")
  const previews = join(root, "previews")
  async function list() {
    await mkdir(entries, { recursive: true })
    return Promise.all(
      (await readdir(entries))
        .filter((id) => idPattern.test(id))
        .map(async (id) => ({
          description: "",
          ...(await readJson(join(entries, id, "entry.json"))),
          source: join(entries, id, "package"),
        }))
    )
  }

  async function pruneBaselines(entry, baseline) {
    const retained = new Set([join(entry, baseline)])
    for (const dir of await readdir(previews, { withFileTypes: true })) {
      if (!dir.isDirectory() || !/^[a-f0-9-]{36}$/.test(dir.name)) continue
      const other = await readJson(
        join(previews, dir.name, "update.json")
      ).catch((e) => {
        if (e.code !== "ENOENT") throw e
      })
      if (other && !other.finished) {
        retained.add(other.versionPaths.base)
        if (other.id === basename(entry))
          retained.add(join(entry, "baseline-" + dir.name))
      }
    }
    for (const dir of await readdir(entry, { withFileTypes: true })) {
      if (!dir.isDirectory() || !/^baseline(?:-[0-9a-f-]{36})?$/.test(dir.name))
        continue
      const path = join(entry, dir.name)
      if (!retained.has(path)) await rm(path, { recursive: true, force: true })
    }
  }
  async function preview({ origin }, signal) {
    await mkdir(previews, { recursive: true })
    await withAcquiredLock(
      await lockfile.lock(root, { retries: 5 }),
      async () => {
        for (const dir of await readdir(previews, { withFileTypes: true })) {
          if (!dir.isDirectory() || !/^[a-f0-9-]{36}$/.test(dir.name)) continue
          const path = join(previews, dir.name)
          if (Date.now() - (await lstat(path)).mtimeMs < 86400000) continue
          const update = await readJson(join(path, "update.json")).catch(
            (error) => {
              if (error.code !== "ENOENT") throw error
            }
          )
          if (update?.replacement?.swap && !update.finished) continue
          await rm(path, { recursive: true, force: true })
        }
      }
    )
    const previewId = randomUUID()
    const work = join(previews, previewId)
    await mkdir(work)
    try {
      let issues = []
      let base,
        revision = "",
        kind = "folder",
        selectedSlug = "",
        selectedPath = "",
        branch = ""
      if (isAbsolute(origin)) {
        base = origin = await realpath(origin)
        const physicalRoot = await realpath(globalDirectory)
        if (inside(base, physicalRoot) || inside(physicalRoot, base))
          throw new Error("来源与库目录不可相互包含。")
        const entry = await lstat(origin)
        if (entry.isFile()) {
          if (!/\.(zip|skill)$/i.test(origin))
            throw new Error("请选择 ZIP 或 .skill 归档。")
          if (entry.size > maxArchiveBytes) throw new Error("归档超过 64 MiB。")
          kind = "archive"
          await cp(origin, join(work, "archive"))
          base = join(work, "unpacked")
          await mkdir(base)
          await extractArchive(join(work, "archive"), base)
        }
      } else if (
        /^https:\/\/(www\.)?skills\.sh\/p\/[a-zA-Z0-9_-]+\/?$/.test(origin)
      ) {
        kind = "pack"
        base = join(work, "pack")
        await mkdir(base)
        issues = await fetchPack(origin, base, signal)
      } else {
        if (/^[\w.-]+\/[\w.-]+$/.test(origin))
          origin = "https://github.com/" + origin
        const url = new URL(origin)
        if (
          url.protocol !== "https:" ||
          url.username ||
          url.password ||
          url.search ||
          url.hash
        )
          throw new Error("请输入本机绝对目录或 HTTPS Git 仓库地址。")
        const parts = url.pathname.split("/").filter(Boolean)
        if (["skills.sh", "www.skills.sh"].includes(url.hostname)) {
          if (
            parts.length !== 3 ||
            !parts.every((part) => /^[a-z0-9_.-]+$/i.test(part))
          )
            throw new Error("请粘贴 skills.sh 的具体 Skill 条目链接。")
          selectedSlug = parts[2]
          origin = "https://github.com/" + parts.slice(0, 2).join("/")
        } else if (url.hostname === "github.com" && parts[2] === "tree") {
          branch = parts[3]
          selectedPath = parts.slice(4).join("/")
          origin = "https://github.com/" + parts.slice(0, 2).join("/")
        }
        kind = "git"
        base = join(work, "checkout")
        const options = {
          signal,
          windowsHide: true,
          timeout: 120000,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        }
        await run(
          "git",
          [
            "clone",
            "--depth=1",
            ...(branch ? ["--branch", branch] : []),
            "--",
            origin,
            base,
          ],
          options
        )
        revision = (
          await run("git", ["-C", base, "rev-parse", "HEAD"], options)
        ).stdout.trim()
        await rm(join(base, ".git"), { recursive: true, force: true })
      }
      const candidates = []
      async function walk(dir) {
        signal?.throwIfAborted()
        const children = await readdir(dir, { withFileTypes: true })
        if (
          children.some((file) => file.name === "SKILL.md" && file.isFile())
        ) {
          const subdir = relative(base, dir).split(sep).join("/")
          const directoryName = subdir
            ? basename(dir)
            : kind === "git"
              ? basename(origin).replace(/\.git$/, "")
              : kind === "archive"
                ? basename(origin).replace(/\.(zip|skill)$/i, "")
                : basename(dir)
          const file = join(dir, "SKILL.md")
          const { name, description } = await metadata(file, directoryName)
          const validName = /^[a-zA-Z0-9_-]{1,128}$/
          const slug = validName.test(directoryName) ? directoryName : name
          if (
            !validName.test(slug) ||
            /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(slug)
          )
            throw new Error("不支持的安装目录名：" + slug)

          if (selectedSlug && selectedSlug !== slug && selectedSlug !== name)
            return
          if (
            selectedPath &&
            subdir !== selectedPath &&
            !subdir.startsWith(selectedPath + "/")
          )
            return
          const key = randomUUID()
          await manifest(dir, signal)
          await copy(dir, join(work, key))
          if ((await compareTrees(dir, join(work, key), signal)).length)
            throw new Error("预览期间来源发生变化。")
          candidates.push({ key, slug, subdir, name, description })
        } else {
          for (const child of children)
            if (
              child.isDirectory() &&
              ![".git", "node_modules"].includes(child.name)
            )
              await walk(join(dir, child.name))
        }
      }
      await walk(base)
      if (!candidates.length)
        throw new Error(issues.join("\n") || "没有找到含 SKILL.md 的目录。")
      if (kind !== "folder") await rm(base, { recursive: true, force: true })
      await replaceJson(join(work, "plan.json"), {
        kind,
        origin,
        branch,
        revision,
        candidates,
        expires: Date.now() + 1800000,
      })
      return { previewId, candidates, revision, issues }
    } catch (error) {
      await rm(work, { recursive: true, force: true })
      throw error
    }
  }

  async function checkOrigin(plan, work, subdir, snapshot, signal) {
    if (plan.kind === "git") {
      const ref = plan.branch ? "refs/heads/" + plan.branch : "HEAD"
      const current = await run("git", ["ls-remote", "--", plan.origin, ref], {
        signal,
        windowsHide: true,
        timeout: 30000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      })
      if (current.stdout.split(/\s+/)[0] !== plan.revision)
        throw new Error("Git 来源修订已经变化，请重新预览。")
    }
    if (plan.kind === "archive") {
      const archived = join(work, "archive")
      if (
        !(await equalFile(
          { path: plan.origin, size: (await lstat(plan.origin)).size },
          { path: archived, size: (await lstat(archived)).size },
          signal
        ))
      )
        throw new Error("归档在预览后已变化。")
    }
    if (
      plan.kind === "folder" &&
      (await compareTrees(join(plan.origin, subdir), snapshot, signal)).length
    )
      throw new Error("来源在预览后已变化，请重新预览。")
  }
  async function importSelected({ previewId, keys }, signal) {
    const work = join(previews, previewId)
    const plan = await readJson(join(work, "plan.json"))
    const release = await lockfile.lock(root, { retries: 5 })
    return withAcquiredLock(release, async () => {
      const rows = await list()
      const results = []
      for (const key of new Set(keys)) {
        const item = plan.candidates.find((candidate) => candidate.key === key)
        if (!item) throw new Error("候选不在本次预览中。")
        const existing = rows.find(
          (row) =>
            row.origin === plan.origin &&
            row.subdir === item.subdir &&
            (row.branch || "") === (plan.branch || "")
        )
        if (existing?.importKey === key) {
          results.push(existing.id)
          continue
        }
        if (Date.now() > plan.expires) throw new Error("预览已过期。")
        const snapshot = join(work, key)
        await checkOrigin(plan, work, item.subdir, snapshot, signal)
        if (existing) {
          if (
            (
              await compareTrees(
                join(entries, existing.id, existing.baseline || "baseline"),
                snapshot,
                signal
              )
            ).length
          )
            throw new Error("同源条目已有新内容，请先审查更新。")
          results.push(existing.id)
          continue
        }
        checkSkillIdentity(
          { ...item, name: item.name || item.slug },
          (await authored()).listSkills(),
          rows
        )
        const id = "external--" + randomUUID()
        const stage = await mkdtemp(join(entries, ".import-"))
        try {
          await copy(snapshot, join(stage, "package"))
          await copy(snapshot, join(stage, "baseline"))
          await replaceJson(join(stage, "entry.json"), {
            id,
            slug: item.slug,
            name: item.name || item.slug,
            description: item.description || "",
            kind: plan.kind,
            origin: plan.origin,
            subdir: item.subdir,
            branch: plan.branch || "",
            revision: plan.revision || key,
            importKey: key,
          })
          signal?.throwIfAborted()
          await rename(stage, join(entries, id))
          rows.push({ ...item, id })
          results.push(id)
        } finally {
          await rm(stage, { recursive: true, force: true })
        }
      }
      return results
    })
  }

  const receipts = join(directory, "external-receipts")
  async function importResult({ previewId }) {
    const receipt = await readJson(
      join(receipts, "import-" + previewId + ".json")
    ).catch((error) => {
      if (error.code !== "ENOENT") throw error
    })
    return receipt?.items || []
  }
  async function apply({ previewId, keys }, signal) {
    const path = join(receipts, "import-" + previewId + ".json")
    const items = await importResult({ previewId })
    const results = []
    const known = new Set((await list()).map((item) => item.id))
    for (const key of keys) {
      const prior = items.find((item) => item.key === key)
      if (prior?.outcome === "written") {
        results.push(prior.id)
        continue
      }
      let item
      try {
        const [id] = await importSelected({ previewId, keys: [key] }, signal)
        item = {
          key,
          id,
          outcome: "written",
          reason: known.has(id) ? "已存在" : "已导入",
        }
        results.push(id)
      } catch (error) {
        item = {
          key,
          id: "",
          outcome: "failed",
          reason: String(error.message || error),
        }
      }
      if (prior) Object.assign(prior, item)
      else items.push(item)
      await replaceJson(path, { time: new Date().toISOString(), items })
      signal?.throwIfAborted()
    }
    const errors = items.filter(
      (item) => keys.includes(item.key) && item.outcome === "failed"
    )
    if (errors.length)
      throw new Error(errors.map((item) => item.reason).join("\n"))
    return results
  }
  async function updateResult({ previewId }) {
    const receipt = await readJson(
      join(receipts, "update-" + previewId + ".json")
    ).catch((error) => {
      if (error.code !== "ENOENT") throw error
    })
    if (!receipt) {
      const committed = (await list()).find(
        (row) => row.importKey === previewId
      )
      if (committed) return { outcome: "written", reason: committed.revision }
    }
    return {
      outcome: receipt ? "written" : "pending",
      reason: receipt?.revision || "",
    }
  }
  async function activity() {
    const names = await readdir(receipts).catch((error) => {
      if (error.code === "ENOENT") return []
      throw error
    })
    const rows = []
    for (const name of names) {
      if (!/^(import|update)-[a-f0-9-]{36}\.json$/.test(name)) continue
      const doc = await readJson(join(receipts, name))
      if (doc.items) {
        for (const item of doc.items)
          rows.push({
            id: name + item.key,
            time: doc.time,
            action: "import",
            entry: item.id || item.key,
            target: "",
            outcome: item.outcome,
            reason: item.reason,
          })
      } else
        rows.push({
          id: name,
          time: doc.time,
          action: "update",
          entry: doc.id,
          target: "",
          outcome: "written",
          reason: doc.revision,
        })
    }
    return rows
  }
  async function previewUpdate({ id, decisions = {} }, bindings, signal) {
    const row = (await list()).find((row) => row.id === id)
    if (!row)
      throw Object.assign(new Error("外部条目不存在。"), { status: 404 })
    const incoming = await preview(
      { origin: row.branch ? row.origin + "/tree/" + row.branch : row.origin },
      signal
    )
    const work = join(previews, incoming.previewId)
    const candidate = incoming.candidates.find(
      (item) => item.subdir === row.subdir
    )
    if (!candidate) throw new Error("来源已移除这个条目。")
    const next = join(work, candidate.key)
    const entry = join(entries, id)
    const physical = await realpath(row.source)
    const baseline = join(entry, row.baseline || "baseline")
    const stage = join(work, "swap")
    await mkdir(stage)
    const old = join(stage, "original")
    await copy(row.source, old)
    const changes = await compareTrees(baseline, next, signal)
    const local = await compareTrees(baseline, old, signal)
    const merged = await mergeVersion(
      baseline,
      old,
      next,
      undefined,
      decisions,
      signal
    )
    const effective = merged.changes.includes("SKILL.md") ? next : old
    const meta = await metadata(join(effective, "SKILL.md"), row.slug)
    if (!merged.conflicts.length) {
      checkSkillIdentity(
        { ...meta, slug: row.slug },
        (await authored()).listSkills(),
        await list(),
        id
      )
      if (meta.name !== row.name)
        changes.push("名称：" + row.name + " → " + meta.name)
      if (meta.description !== row.description)
        changes.push("描述：" + meta.description)
    }
    const affected = bindings
      .filter((item) => item.libraryId === id && item.mode === "link")
      .map((item) => item.target)
      .sort()
    if (!merged.conflicts.length) {
      const info = await lstat(row.source, { bigint: true })
      await replaceJson(join(work, "update.json"), {
        id,
        mode: "publish",
        affected,
        decisions,
        meta,
        before: row.importKey,
        revision: incoming.revision || incoming.previewId,
        versionPaths: { base: baseline, next },
        replacement: {
          work: stage,
          old,
          source: row.source,
          destination: physical,
          originalId: [info.dev, info.ino].join(":"),
        },
      })
    }
    return {
      previewId: incoming.previewId,
      changes,
      local,
      conflicts: merged.conflicts,
      affected,
    }
  }
  async function applyUpdate({ previewId }, bindings, signal) {
    const work = join(previews, previewId)
    const file = join(work, "update.json")
    const release = await lockfile.lock(root, { retries: 5 })
    return withAcquiredLock(release, async (committed) => {
      const plan = await readJson(file)
      const entry = join(entries, plan.id)
      const meta = join(entry, "entry.json")
      const row = await readJson(meta)
      if (row.importKey === previewId) {
        plan.finished = true
        await replaceJson(file, plan)
        await replaceJson(join(receipts, "update-" + previewId + ".json"), {
          time: new Date().toISOString(),
          id: row.id,
          revision: row.revision,
        })
        return { outcome: "written", reason: row.revision }
      }
      const affected = bindings
        .filter((item) => item.libraryId === row.id && item.mode === "link")
        .map((item) => item.target)
        .sort()
      if (
        row.importKey !== plan.before ||
        JSON.stringify(affected) !== JSON.stringify(plan.affected)
      )
        throw new Error("条目或项目绑定已变化，请重新预览。")
      if (
        !plan.replacement.swap &&
        Date.now() > (await readJson(join(work, "plan.json"))).expires
      )
        throw new Error("预览已过期。")
      if (!plan.replacement.swap) {
        if (
          (await realpath(join(entry, "package"))) !==
          plan.replacement.destination
        )
          throw new Error("库目录已迁移，请重新预览。")
        await checkOrigin(
          await readJson(join(work, "plan.json")),
          work,
          row.subdir,
          plan.versionPaths.next,
          signal
        )
      }
      checkSkillIdentity(
        { ...plan.meta, slug: row.slug },
        (await authored()).listSkills(),
        await list(),
        row.id
      )
      const baseline = "baseline-" + previewId
      if (!plan.baselineReady) {
        await cp(plan.versionPaths.next, join(entry, baseline), {
          recursive: true,
        })
        plan.baselineReady = true
        await replaceJson(file, plan)
      }
      await applyReplacement(plan, () => replaceJson(file, plan), signal)
      await replaceJson(meta, {
        ...row,
        ...plan.meta,
        revision: plan.revision,
        importKey: previewId,
        baseline,
      })
      committed()
      await replaceJson(join(receipts, "update-" + previewId + ".json"), {
        time: new Date().toISOString(),
        id: row.id,
        revision: plan.revision,
      })
      plan.finished = true
      await replaceJson(file, plan)
      await pruneBaselines(entry, baseline).catch(() => {
        /* Retry cleanup on a future update. */
      })
      return { outcome: "written", reason: plan.revision }
    })
  }
  async function detail({ id, file = "SKILL.md" }, signal) {
    if (!idPattern.test(id)) throw new Error("无效的外部条目。")
    const files = await manifest(join(entries, id, "package"), signal)
    const entry = files.get(file)
    if (!entry) throw Object.assign(new Error("文件不存在。"), { status: 404 })
    if (entry.size > 4194304) throw new Error("超过单文件预览上限（4 MiB）。")
    const data = await readFile(entry.path)
    const binary =
      data.includes(0) || !Buffer.from(data.toString("utf8")).equals(data)
    return {
      files: [...files.keys()],
      file,
      binary,
      content: data.toString(binary ? "base64" : "utf8"),
    }
  }
  return {
    globalDirectory,
    activity,
    importResult,
    updateResult,
    remove: async (id, receipt) => {
      if (!idPattern.test(id)) throw new Error("无效条目。")
      const tombstone = join(entries, ".removed-" + receipt)
      await rename(join(entries, id), tombstone)
      await rm(tombstone, { recursive: true, force: true })
    },
    list,
    preview,
    apply,
    detail,
    previewUpdate,
    applyUpdate,
  }
}
