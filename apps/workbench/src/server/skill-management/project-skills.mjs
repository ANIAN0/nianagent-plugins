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
  symlink,
  unlink,
} from "node:fs/promises"
import { dirname, join, relative, isAbsolute, sep } from "node:path"
import { randomUUID } from "node:crypto"
import { inspectSkills } from "@moon/workbench-shared/project-skill-inventory.mjs"
import lockfile from "proper-lockfile"
import { prepareReplacement, applyReplacement } from "./replacement.mjs"
import {
  replaceJson,
  withAcquiredLock,
} from "@moon/workbench-shared/atomic-file.mjs"

const safe = (name) =>
  /^[a-zA-Z0-9_-]{1,128}$/.test(name) &&
  !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)
const nested = (a, b) => {
  const part = relative(a, b)
  return part !== ".." && !part.startsWith(".." + sep) && !isAbsolute(part)
}
async function info(path) {
  try {
    return await lstat(path, { bigint: true })
  } catch (e) {
    if (e.code !== "ENOENT") throw e
  }
}
const identity = (i) => (i ? [i.dev, i.ino, i.ctimeNs].join(":") : "")
async function tree(path, signal) {
  signal?.throwIfAborted()
  const entry = await lstat(path)
  if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile()))
    throw new Error("Skill 包含嵌套链接或特殊文件。")
  if (entry.isDirectory())
    for (const name of await readdir(path)) await tree(join(path, name), signal)
}
const locations = [".agents/skills", ".claude/skills"]

// Resolve live bindings without changing saved snapshots or pending plans.
function hydrateBindings(bindings, entries) {
  const roots = new Map()
  for (const entry of entries)
    for (const id of entry.aliases) roots.set(id, entry.path)
  return Object.values(bindings).map((binding) => {
    const root = roots.get(binding.projectId)
    const { location, name } = binding
    if (
      !root ||
      !locations.includes(location) ||
      typeof name !== "string" ||
      !safe(name)
    )
      return binding
    return { ...binding, target: join(root, location, name) }
  })
}

async function parents(root, base, create) {
  if (!locations.includes(base))
    throw new Error("未知的安装位置。")
  let dir = root
  for (const piece of base.split("/")) {
    dir = join(dir, piece)
    if (create)
      try {
        await mkdir(dir)
      } catch (e) {
        if (e.code !== "EEXIST") throw e
      }
    const i = await info(dir)
    if (i && (!i.isDirectory() || (await realpath(dir)) !== dir))
      throw new Error("安装目录已改向。")
  }
  return dir
}

export function createProjectSkills(
  directory,
  registry,
  authoredService,
  external
) {
  const dir = join(directory, "project-skills")
  async function state() {
    try {
      return JSON.parse(await readFile(join(dir, "state.json"), "utf8"))
    } catch (e) {
      if (e.code !== "ENOENT") throw e
      return { sources: {}, bindings: {} }
    }
  }
  async function currentBindings(signal) {
    const { bindings } = await state()
    return hydrateBindings(bindings, await registry(signal))
  }
  async function authored(signal) {
    const rows = (await authoredService()).listSkills()
    const doc = await state()
    return Promise.all(
      rows.map(async (row) => {
        signal?.throwIfAborted()
        const source = doc.sources[row.id]?.path ?? ""
        let history = ""
        const receipt = /^从项目目录登记的共享 Skill（([0-9a-f-]{36})）$/.exec(
          row.description
        )
        if (receipt) {
          const plan = await readFile(
            join(dir, "operations", receipt[1] + ".json"),
            "utf8"
          )
            .then(JSON.parse)
            .catch((error) => {
              if (error.code !== "ENOENT") throw error
            })
          history =
            plan?.mode === "source" &&
            plan.outcome === "written" &&
            plan.target === source
              ? "历史项目登记"
              : "历史来源待核对"
        }
        return {
          id: row.id,
          name: row.name,
          slug: row.slug,
          description: row.description,
          history,
          version: row.currentVersion,
          source,
        }
      })
    )
  }
  async function catalog(signal) {
    const [own, other] = await Promise.allSettled([
      authored(signal),
      external.list(),
    ])
    return {
      globalDirectory: await realpath(external.globalDirectory).catch(
        (error) => {
          if (error.code === "ENOENT") return external.globalDirectory
          throw error
        }
      ),
      authored: own.status === "fulfilled" ? own.value : [],
      external:
        other.status === "fulfilled"
          ? other.value.map(
              ({
                id,
                slug,
                name,
                description,
                origin,
                subdir,
                revision,
                source,
                kind,
              }) => ({
                id,
                slug,
                name,
                description,
                origin,
                subdir,
                revision,
                source,
                kind,
              })
            )
          : [],
      authoredError:
        own.status === "rejected"
          ? String(own.reason.message ?? own.reason)
          : "",
      externalError:
        other.status === "rejected"
          ? String(other.reason.message ?? other.reason)
          : "",
    }
  }
  async function list(signal) {
    const data = await catalog(signal)
    const rows = [...data.authored, ...data.external]
    if (!rows.length && (data.authoredError || data.externalError))
      throw new Error(data.authoredError || data.externalError)
    return rows.map(({ id, name, slug, source, version = 0 }) => ({
      id,
      name,
      slug,
      source,
      version,
    }))
  }
  async function project(id, signal) {
    const entry = (await registry(signal)).find((p) => p.aliases.includes(id))
    if (!entry?.available)
      throw Object.assign(new Error("项目不可访问。"), { status: 503 })
    return entry
  }
  async function expire() {
    await mkdir(join(dir, "operations"), { recursive: true })
    const release = await lockfile.lock(dir, { retries: 5 })
    return withAcquiredLock(release, async () => {
      for (const name of await readdir(join(dir, "operations"))) {
        if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue
        const file = join(dir, "operations", name)
        const metadata = await lstat(file)
        if (Date.now() - metadata.mtimeMs < 30 * 60_000) continue
        const plan = JSON.parse(await readFile(file, "utf8"))
        if (
          plan.outcome !== "pending" ||
          plan.started ||
          plan.replacement?.swap ||
          !(Date.now() >= plan.expiresAt)
        )
          continue
        const path = plan.replacement?.work
        if (
          path &&
          dirname(path) === dir &&
          /^preview-[A-Za-z0-9]+$/.test(relative(dir, path))
        )
          await rm(path, { recursive: true, force: true })
        await rm(file)
      }
    })
  }
  async function prepare(input, signal) {
    await expire()
    const { projectId, libraryId, location, mode } = input
    const entry = await project(projectId, signal)
    const library = mode === "source" ? [] : await list(signal)
    let row = library.find((r) => r.id === libraryId)
    const slug = libraryId.startsWith("local--") ? libraryId.slice(7) : ""
    if (
      !row &&
      mode === "source" &&
      /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]?$/.test(slug)
    )
      row = { id: libraryId, slug, name: slug, version: 0, source: "" }
    if (!row || !safe(row.slug) || !safe(row.id))
      throw new Error("无效的库条目。")
    if (
      ["link", "takeover"].includes(mode) &&
      !row.id.startsWith("external--") &&
      row.version < 1
    )
      throw new Error("自建 Skill 须先发布版本才能部署。")
    const target = join(await parents(entry.path, location, false), row.slug)
    const current = await info(target)
    if (
      mode === "link" &&
      current?.isSymbolicLink() &&
      row.source &&
      (await realpath(target)) === (await realpath(row.source))
    )
      throw Object.assign(new Error("已经链接到该共享源：" + target), {
        status: 409,
        code: "ALREADY_LINKED",
      })
    const replacing = ["publish", "takeover", "detach"].includes(mode)
    if (replacing) {
      if (!row.source) throw new Error("请先登记共享源。")
    } else if (mode === "source") {
      if (
        row.source ||
        !current?.isDirectory() ||
        (await realpath(target)) !== target
      )
        throw new Error("请选择未登记共享源的本地 Skill。")
      if (!(await lstat(join(target, "SKILL.md"))).isFile())
        throw new Error("缺少 SKILL.md。")
      await tree(target, signal)
    } else if (mode === "unlink") {
      if (
        !current?.isSymbolicLink() ||
        !row.source ||
        (await realpath(target)) !== (await realpath(row.source))
      )
        throw new Error("仅可解绑指向此共享源的目录链接。")
    } else if (current)
      throw new Error("安装位置已有同名内容，请先核对并保留原目录。")
    else if (!row.source && row.version < 1)
      throw new Error("请先在工作台发布版本，或登记已有项目目录作为共享源。")
    const previewId = randomUUID()
    const rootInfo = await info(entry.path)
    const plan = {
      expiresAt: Date.now() + 30 * 60_000,
      ...input,
      root: entry.path,
      rootIdentity: [rootInfo.dev, rootInfo.ino].join(":"),
      target,
      targetIdentity: identity(current),
      row,
      managedSource: Boolean(
        row.source && nested(external.globalDirectory, row.source)
      ),
      sourceIdentity: row.source ? identity(await info(row.source)) : "",
      outcome: "pending",
      reason: "",
    }
    let summary
    if (mode === "source") {
      const preview = await external.preview({ origin: target }, signal)
      plan.importRequest = {
        previewId: preview.previewId,
        keys: preview.candidates.map((item) => item.key),
      }
      summary = "将完整目录收入外部库，保留项目原目录\n" + target
    }
    if (replacing) {
      const doc = await state()
      if (mode === "publish" && row.id.startsWith("external--"))
        throw new Error("外部条目请从原来源更新。")
      plan.baseVersion = doc.sources[libraryId]?.version
      summary = await prepareReplacement(
        plan,
        dir,
        async (base, version) => {
          await mkdir(base, { recursive: true })
          const exported = await (
            await authoredService()
          ).exportSkillDirectory(libraryId, {
            targetDir: base,
            versionNumber: version,
          })
          if (exported.skillDir !== join(await realpath(base), row.slug))
            throw new Error("导出目录不符。")
          return exported.skillDir
        },
        hydrateBindings(doc.bindings, await registry(signal)),
        signal
      )
    }
    if (summary?.conflicts) return summary
    await replaceJson(join(dir, "operations", previewId + ".json"), plan, {
      signal,
    })
    const action = {
      source: "登记共享源",
      link: "创建共享链接",
      copy: "安装独立副本",
      unlink: "解除项目链接",
    }
    return {
      previewId,
      diff:
        summary ??
        action[mode] +
          "\n" +
          target +
          "\n" +
          (row.source || "工作台版本 " + row.version),
    }
  }
  const fileFor = (id) => join(dir, "operations", id + ".json")
  async function result(id) {
    const { outcome, reason } = JSON.parse(await readFile(fileFor(id), "utf8"))
    return { outcome, reason }
  }
  async function installBinding(file, plan, doc, signal) {
    const { libraryId, row, mode, target } = plan
    let source = row.id.startsWith("external--")
      ? row.source
      : doc.sources[libraryId]?.path
    if (!source) {
      const authoredRoot = join(external.globalDirectory, "authored")
      await mkdir(authoredRoot, { recursive: true })
      const base = await mkdtemp(join(authoredRoot, "source-"))
      try {
        const exported = await (
          await authoredService()
        ).exportSkillDirectory(libraryId, {
          targetDir: base,
          versionNumber: row.version,
        })
        if (exported.skillDir !== join(await realpath(base), row.slug))
          throw new Error("导出目录不符。")
        source = join(base, row.slug)
        doc.sources[libraryId] = { path: source, version: row.version }
        await replaceJson(join(dir, "state.json"), doc)
      } catch (error) {
        if (!signal?.aborted) await rm(base, { recursive: true, force: true })
        throw error
      }
    }
    if (nested(target, source) || nested(source, target))
      throw new Error("共享源与目标目录不能相互包含。")
    await tree(source, signal)
    plan.started = true
    await replaceJson(file, plan, { signal })
    if (mode === "link")
      await symlink(
        source,
        target,
        process.platform === "win32" ? "junction" : "dir"
      )
    else if (mode === "unlink") {
      if ((await realpath(target)) !== (await realpath(source)))
        throw new Error("链接已改向。")
      await unlink(target)
    } else {
      const stage = await mkdtemp(join(dirname(target), ".moon-copy-"))
      try {
        await cp(source, stage, { recursive: true, dereference: false })
        await tree(stage, signal)
        const staged = await info(stage)
        plan.copyIdentity = [staged.dev, staged.ino].join(":")
        await replaceJson(file, plan, { signal })
        if (await info(target)) throw new Error("目标目录已存在。")
        await rename(stage, target)
      } finally {
        await rm(stage, { recursive: true, force: true })
      }
    }
  }
  async function apply(id, signal) {
    const file = fileFor(id)
    const release = await lockfile.lock(dir, { retries: 5 })
    return withAcquiredLock(release, async (committed) => {
      const plan = JSON.parse(await readFile(file, "utf8"))
      if (plan.outcome === "written") return result(id)
      if (
        !plan.started &&
        !plan.replacement?.swap &&
        Date.now() >= plan.expiresAt
      )
        throw new Error("预览已过期，请重新预览。")
      const { mode, target, row } = plan
      if (
        ["copy", "detach"].includes(mode) &&
        !plan.started &&
        !plan.replacement?.swap
      )
        throw new Error("旧副本预览已失效，请重新预览项目链接。")
      const libraryId = plan.libraryId
      const entry = await project(plan.projectId, signal)
      const rootInfo = await info(entry.path)
      if (
        entry.path !== plan.root ||
        [rootInfo.dev, rootInfo.ino].join(":") !== plan.rootIdentity
      )
        throw new Error("项目已移动。")
      await parents(entry.path, plan.location, true)
      const doc = await state()
      const current = await info(target)
      const source = row.id.startsWith("external--")
        ? (await external.list()).find((item) => item.id === libraryId)?.source
        : doc.sources[libraryId]?.path
      const bindingKey = JSON.stringify([entry.id, plan.location, libraryId])
      if (plan.replacement) {
        if (
          source !== row.source ||
          (mode === "publish" &&
            doc.sources[libraryId].version !== plan.baseVersion &&
            !plan.replacement.swap)
        )
          throw new Error("共享源基线已更新。")
        await applyReplacement(plan, () => replaceJson(file, plan), signal)
        if (mode === "publish") doc.sources[libraryId].version = row.version
      } else if (
        plan.started &&
        ((mode === "link" &&
          current?.isSymbolicLink() &&
          (await realpath(target)) === (await realpath(source))) ||
          (mode === "unlink" && !current) ||
          (mode === "copy" &&
            current &&
            identity(current).split(":").slice(0, 2).join(":") ===
              plan.copyIdentity))
      ) {
        // Reconcile a filesystem commit whose acknowledgement was interrupted.
      } else {
        if (identity(current) !== plan.targetIdentity)
          throw new Error("安装目标已变化，请重新预览。")
        if (
          row.source &&
          (source !== row.source ||
            identity(await info(source)) !== plan.sourceIdentity)
        )
          throw new Error("共享源已变化，请重新预览。")
        signal?.throwIfAborted()
        if (mode === "source") {
          if (plan.importRequest) {
            const ids = await external.apply(plan.importRequest, signal)
            plan.reason = "已收入外部库：" + ids.join(", ")
          } else if (plan.started) {
            const legacy = (await authoredService())
              .listSkills()
              .find(
                (item) =>
                  item.slug === row.slug &&
                  item.description ===
                    "从项目目录登记的共享 Skill（" + id + "）"
              )
            if (
              !legacy ||
              (doc.sources[legacy.id] && doc.sources[legacy.id].path !== target)
            )
              throw new Error("请核对旧操作的工作台条目后重新预览。")
            doc.sources[legacy.id] = { path: target, version: 0 }
            plan.reason = "已恢复历史项目登记"
          } else throw new Error("旧登记预览已失效，请重新预览导入。")
        } else {
          await installBinding(file, plan, doc, signal)
        }
      }
      if (
        ["link", "takeover"].includes(mode) &&
        (!(await info(target))?.isSymbolicLink() ||
          (await realpath(target)) !==
            (await realpath(source || doc.sources[libraryId]?.path)))
      )
        throw new Error("项目链接未指向选定的共享源。")
      for (const [key, binding] of Object.entries(doc.bindings))
        if (
          binding.target === target &&
          binding.libraryId === libraryId &&
          ["unlink", "link", "takeover"].includes(mode)
        )
          delete doc.bindings[key]
      if (mode === "unlink") delete doc.bindings[bindingKey]
      else if (!["source", "publish"].includes(mode))
        doc.bindings[bindingKey] = {
          libraryId,
          projectId: entry.id,
          location: plan.location,
          name: row.slug,
          target,
          mode:
            mode === "takeover" ? "link" : mode === "detach" ? "copy" : mode,
        }
      await replaceJson(join(dir, "state.json"), doc)
      committed()
      plan.outcome = "written"
      await replaceJson(file, plan)
      return result(id)
    })
  }
  async function installations({ projectId }, signal) {
    const doc = await state()
    const sources = new Map(
      Object.entries(doc.sources).map(([id, row]) => [row.path, id])
    )
    for (const row of await external.list()) sources.set(row.source, row.id)
    for (const [path, id] of [...sources]) {
      const canonical = await realpath(path).catch((error) => {
        if (error.code !== "ENOENT") throw error
      })
      if (canonical) sources.set(canonical, id)
    }
    const result = []
    const entries = await registry(signal)
    const current = hydrateBindings(doc.bindings, entries)
    for (const entry of entries) {
      if (projectId && !entry.aliases.includes(projectId)) continue
      const scanned = entry.available
        ? await inspectSkills(entry.path, signal, sources)
        : { items: [], error: "项目不可访问。" }
      const bindings = current.filter((row) =>
        entry.aliases.includes(row.projectId)
      )
      const items = scanned.items.map((row) => {
        const binding = bindings.find((item) => item.target === row.path)
        const actual = sources.get(row.resolved) || ""
        return {
          ...row,
          libraryId: binding?.libraryId || actual,
          state:
            binding?.mode === "link" &&
            row.state !== "broken" &&
            actual !== binding.libraryId
              ? "redirected"
              : binding?.mode === "copy" && row.state === "local"
                ? "copy"
                : row.state,
        }
      })
      for (const binding of bindings.filter(
        (binding) => !items.some((row) => row.path === binding.target)
      )) {
        items.push({
          name: binding.libraryId,
          libraryId: binding.libraryId,
          path: binding.target,
          resolved: "",
          location: "",
          state: "missing",
        })
      }
      result.push({
        projectId: entry.id,
        name: entry.name,
        error: scanned.error,
        items,
      })
    }
    return result
  }
  return {
    authoredService,
    hasSource: async (id) => Object.hasOwn((await state()).sources, id),
    bindings: async (id) =>
      (await currentBindings()).filter((item) => item.libraryId === id),
    forget: async (id) => {
      const doc = await state()
      if (Object.values(doc.bindings).some((row) => row.libraryId === id))
        throw new Error("仍有绑定，已保留来源登记。")
      const source = doc.sources[id]?.path
      delete doc.sources[id]
      await replaceJson(join(dir, "state.json"), doc)
      if (source && nested(join(external.globalDirectory, "authored"), source))
        await rm(source, { recursive: true, force: true })
    },
    bindingPaths: async () =>
      (await currentBindings())
        .map((row) => row.target)
        .sort(),
    installations,
    previewUpdate: async (input, signal) =>
      external.previewUpdate(input, await currentBindings(signal), signal),
    applyUpdate: async (input, signal) => {
      await mkdir(dir, { recursive: true })
      const release = await lockfile.lock(dir, { retries: 5 })
      return withAcquiredLock(release, async () =>
        external.applyUpdate(input, await currentBindings(signal), signal)
      )
    },
    catalog,
    list,
    prepare,
    apply,
    result,
    sharedSources: async () => [
      ...Object.values((await state()).sources).map((s) => s.path),
      ...(await external.list()).map((row) => row.source),
    ],
  }
}
