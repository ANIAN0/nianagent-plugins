import {
  link,
  lstat,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
} from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import { composeProject, compositionConflict } from "./agents-composition.mjs"
import { randomUUID } from "node:crypto"
import { replaceJson } from "@moon/workbench-shared/atomic-file.mjs"
import { operationError } from "@moon/workbench-shared/operation-issue.mjs"

const previewLifetime = 30 * 60_000
const maxSnapshotBytes = 64 * 1024 * 1024
const receiptName = /^[0-9a-f-]{36}\.json$/u
const stagedName = /^\.AGENTS\.md-[0-9a-f-]{36}\.tmp$/u
const changed = "目标在预览后发生变化，请重新预览。"
const stopped = "发布已停止，未写入此目标。"
const unknown = "宿主中断，无法确认此目标是否已写入，请查看项目文件。"

const reject = (code, message) => operationError(code, message, "reload")
const conflict = () => reject("agents_target_conflict", changed)
const identity = (info) => `${info.dev}:${info.ino}`
const version = (info) =>
  `${identity(info)}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`

async function entryInfo(file) {
  try {
    return await lstat(file, { bigint: true })
  } catch (error) {
    if (error.code === "ENOENT") return null
    throw error
  }
}

async function directorySnapshot(path, pathKey, expected) {
  const canonical = await realpath(path).catch((error) => {
    if (expected && ["ENOENT", "ENOTDIR"].includes(error.code)) throw conflict()
    throw error
  })
  const info = await entryInfo(canonical)
  if (!info?.isDirectory()) throw conflict()
  const directory = { canonical, identity: identity(info) }
  if (
    expected &&
    (pathKey(canonical) !== pathKey(expected.canonical) ||
      directory.identity !== expected.identity)
  )
    throw conflict()
  return directory
}

async function fileSnapshot(file, limit, expected) {
  const info = await entryInfo(file)
  if (!info) {
    if (expected) throw conflict()
    return null
  }
  if (!info.isFile()) throw conflict()
  const fileVersion = version(info)
  if (expected === null || (expected && fileVersion !== expected.version))
    throw conflict()
  if (info.size > limit) {
    throw reject(
      "agents_preview_too_large",
      "目标文件总大小超过 64 MiB，请分批预览。"
    )
  }
  const handle = await open(file, "r")
  let bytes
  try {
    const opened = await handle.stat({ bigint: true })
    if (!opened.isFile() || version(opened) !== fileVersion) throw conflict()
    bytes = await handle.readFile()
  } finally {
    await handle.close()
  }
  const after = await entryInfo(file)
  if (
    !after?.isFile() ||
    version(after) !== fileVersion ||
    BigInt(bytes.length) !== info.size
  ) {
    throw conflict()
  }
  const content = bytes.toString("base64")
  if (expected && content !== expected.content) throw conflict()
  return { version: fileVersion, content }
}

const receiptResult = ({ publicationId, state, targets }) => ({
  publicationId,
  state,
  results: targets.map(({ path, name, outcome, reason }) => ({
    path,
    name,
    outcome: outcome ?? "pending",
    reason: reason ?? "",
  })),
})

function complete(target, outcome, reason = "") {
  target.outcome = outcome
  target.reason = reason
  delete target.snapshot
  delete target.directory
  delete target.attempt
}

export function createPublications({
  directory,
  legacyReceiptDirectory,
  withStateLock,
  readState,
  collectRegisteredProjects,
  resolveTargetPlan,
  buildLineDiff,
  pathKey,
  ensureOpen,
  saveCompositions,
}) {
  const receiptDirectory = join(directory, "agents-publications")
  const receiptPath = (id) => join(receiptDirectory, `${id}.json`)
  const save = (receipt) =>
    replaceJson(receiptPath(receipt.publicationId), receipt)

  async function readFromDir(dir, id) {
    const doc = JSON.parse(await readFile(join(dir, `${id}.json`), "utf8"))
    if (
      doc.publicationId !== id ||
      ![1, 2].includes(doc.version) ||
      !Array.isArray(doc.targets) ||
      !["previewed", "running", "finished"].includes(doc.state)
    ) {
      throw reject(
        "agents_receipt_invalid",
        "发布回执无法读取，请核对项目文件。"
      )
    }
    if (doc.state === "previewed") {
      if (doc.version === 1)
        throw reject("agents_preview_expired", "发布预览已升级，请重新预览。")
      if (
        !doc.targets.every(
          (target) => typeof target?.proposedContent === "string"
        )
      )
        throw reject(
          "agents_receipt_invalid",
          "发布预览缺少目标正文，请重新预览。"
        )
    }
    if (
      doc.version === 1 &&
      doc.state === "running" &&
      doc.composition &&
      doc.targets.length === 1 &&
      typeof doc.proposedContent === "string"
    ) {
      doc.targets[0].composition = doc.composition
      doc.targets[0].proposedContent = doc.proposedContent
    }
    return doc
  }

  async function read(id, { allowLegacy = false } = {}) {
    try {
      return await readFromDir(receiptDirectory, id)
    } catch (error) {
      if (error.code !== "ENOENT") throw error
      if (allowLegacy && legacyReceiptDirectory) {
        try {
          return await readFromDir(legacyReceiptDirectory, id)
        } catch (legacyError) {
          if (legacyError.code !== "ENOENT") throw legacyError
        }
      }
      throw reject("agents_preview_missing", "未找到本次发布预览，请重新预览。")
    }
  }

  function keys(paths) {
    return [
      ...new Set(
        paths.map((path) => {
          if (!isAbsolute(path))
            throw reject("agents_path_invalid", "请选择已登记的绝对目录路径。")
          return pathKey(path)
        })
      ),
    ]
  }

  function checkRevision(state, revision) {
    if (state.revision !== revision) {
      throw reject(
        "agents_template_conflict",
        "片段库或模板库已更新，请刷新后重新预览。"
      )
    }
  }

  async function registered(state, signal) {
    return new Map(
      (await collectRegisteredProjects(state, signal)).map((entry) => [
        pathKey(entry.path),
        entry,
      ])
    )
  }

  const latestFile = join(receiptDirectory, "latest.json")
  async function latest() {
    const record = await readFile(latestFile, "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error
    })
    if (!record) {
      if (legacyReceiptDirectory) {
        const legacyRecord = await readFile(
          join(legacyReceiptDirectory, "latest.json"),
          "utf8"
        ).catch((error) => {
          if (error.code !== "ENOENT") throw error
        })
        if (legacyRecord) {
          const { id } = JSON.parse(legacyRecord)
          if (receiptName.test(id + ".json")) {
            const receipt = await read(id, { allowLegacy: true }).catch(
              () => null
            )
            if (receipt?.state === "finished") return { id }
          }
        }
      }
      return { id: "" }
    }
    const { id, previous = "" } = JSON.parse(record)
    if (!receiptName.test(id + ".json")) throw new Error("最近发布编号无效。")
    const receipt = await read(id).catch((error) => {
      if (error.issue?.code === "agents_preview_missing") return null
      throw error
    })
    if (receipt?.state === "running") await recover(receipt)
    if (receipt?.state === "finished") return { id }
    if (previous) await replaceJson(latestFile, { id: previous })
    else await rm(latestFile, { force: true })
    return { id: previous }
  }
  const recent = (_, signal) => withStateLock(latest, signal)
  async function finish(receipt) {
    await saveCompositions?.(receipt)
    receipt.state = "finished"
    receipt.targets = receiptResult(receipt).results
    await save(receipt)
    return receiptResult(receipt)
  }
  function original(target) {
    return target.snapshot
      ? Buffer.from(target.snapshot.content, "base64").toString("utf8")
      : ""
  }
  function warningFor(target) {
    return [
      target.warning,
      original(target).trim() && !target.proposedContent.trim()
        ? "将清空整个 AGENTS.md。"
        : "",
    ]
      .filter(Boolean)
      .join(" ")
  }
  function summarize(target) {
    const {
      path,
      name,
      composed,
      actionLabel,
      proposedContent,
      conflict = "",
    } = target
    const before = original(target)
    let added = 0,
      removed = 0
    for (const line of buildLineDiff(before, proposedContent).split("\n")) {
      if (line.startsWith("+")) added++
      if (line.startsWith("-")) removed++
    }
    return {
      path,
      name,
      composed,
      actionLabel,
      exists: !!target.snapshot,
      conflict,
      canMerge: !!(conflict && target.composition),
      unchanged: !!target.snapshot && before === proposedContent,
      added,
      removed,
      warning: warningFor(target),
    }
  }
  async function storePreview(receipt) {
    if (Buffer.byteLength(JSON.stringify(receipt)) > maxSnapshotBytes)
      throw reject(
        "agents_preview_too_large",
        "文件和拟写入正文总量过大，请分批预览。"
      )
    const targets = receipt.targets.map(summarize)
    await save(receipt)
    return { publicationId: receipt.publicationId, targets }
  }
  async function inspect({ publicationId, path }) {
    const receipt = await read(publicationId)
    if (receipt.state !== "previewed" || receipt.expiresAt <= Date.now())
      throw reject("agents_preview_expired", "预览已过期或已执行，请重新预览。")
    const target = receipt.targets.find((t) => t.path === path)
    if (!target) throw conflict()
    return { receipt, target }
  }
  async function detail(input, signal) {
    ensureOpen(signal)
    const { target } = await inspect(input)
    const before = original(target)
    return {
      original: before,
      proposed: target.proposedContent,
      template: (target.composition?.segments ?? [])
        .map((s) => s.text)
        .filter(Boolean)
        .join("\n\n"),
      diff: buildLineDiff(before, target.proposedContent),
    }
  }
  const resolve = (input, signal) =>
    withStateLock(async () => {
      const { receipt, target } = await inspect(input)
      const state = await readState()
      checkRevision(state, receipt.revision)
      if (!target.composition || !target.conflict) throw conflict()
      const { segments, projectId } = target.composition
      const before = original(target)
      const merged = composeProject(
        before,
        state.projectBindings[projectId],
        state.snippets,
        segments.map((s) => s.id),
        input.resolution.replace(
          /\r?\n/g,
          before.includes("\r\n") ? "\r\n" : "\n"
        )
      )
      target.proposedContent = merged.content
      target.composition.segments = merged.segments
      if (merged.segments.length !== segments.length) {
        target.composition.templateId = ""
        target.warning = [
          target.warning,
          "仅保留能唯一定位的片段绑定，手工修改部分将改为项目自定义规则。",
        ]
          .filter(Boolean)
          .join(" ")
      }
      target.conflict = ""
      target.actionLabel = "已合并，待写入"
      receipt.publicationId = randomUUID()
      const updated = await storePreview(receipt)
      return updated
    }, signal)

  async function expirePreviews() {
    const entries = await readdir(receiptDirectory).catch((error) => {
      if (error.code === "ENOENT") return []
      throw error
    })
    for (const name of entries.filter((name) => receiptName.test(name))) {
      const file = join(receiptDirectory, name)
      const info = await entryInfo(file)
      if (
        !info?.isFile() ||
        Date.now() - Number(info.mtimeMs) < previewLifetime
      )
        continue
      const doc = await read(name.slice(0, -5)).catch(() => null)
      if (doc?.state === "previewed" && Date.now() >= doc.expiresAt)
        await rm(file, { force: true })
    }
  }

  const preview = (input, signal) =>
    withStateLock(async () => {
      await latest()
      const state = await readState()
      checkRevision(state, input.revision)
      await expirePreviews()
      const entries = await registered(state, signal)
      const targets = []
      const canonicalKeys = new Set()
      let remaining = maxSnapshotBytes
      for (const key of keys(input.paths)) {
        ensureOpen(signal)
        const entry = entries.get(key)
        if (entry?.knownUnavailable && !input.edit) {
          targets.push({
            path: entry.path,
            name: entry.name,
            snapshot: null,
            composed: false,
            actionLabel: "跳过",
            conflict: "项目目录不可用",
            proposedContent: "",
          })
          continue
        }
        if (!entry || entry.knownUnavailable) {
          throw reject(
            "agents_path_invalid",
            "目标目录未登记或不可访问，请重新选择。"
          )
        }
        const directory = await directorySnapshot(entry.path, pathKey)
        const canonicalKey = pathKey(directory.canonical)
        if (canonicalKeys.has(canonicalKey)) {
          throw reject(
            "agents_path_invalid",
            "多个目标指向同一目录，请去除重复目标。"
          )
        }
        canonicalKeys.add(canonicalKey)
        const snapshot = await fileSnapshot(
          join(directory.canonical, "AGENTS.md"),
          remaining
        )
        await directorySnapshot(entry.path, pathKey, directory)
        const currentText = snapshot
          ? Buffer.from(snapshot.content, "base64").toString("utf8")
          : ""
        if (
          input.edit &&
          (Boolean(snapshot) !== input.edit.exists ||
            currentText !== input.edit.original)
        )
          throw conflict()
        if (snapshot) remaining -= Buffer.byteLength(snapshot.content, "base64")

        if (
          !input.edit &&
          !input.templateId &&
          !state.projectBindings[entry.id]
        ) {
          targets.push({
            path: entry.path,
            name: entry.name,
            snapshot,
            composed: false,
            actionLabel: "跳过",
            conflict: "尚未绑定模板或片段",
            proposedContent: currentText,
          })
          continue
        }
        let plan
        try {
          plan = input.edit
            ? {
                proposedContent: input.edit.content,
                warning: input.edit.warning,
                composition: input.edit.composition,
                actionLabel: snapshot ? "更新" : "新建",
              }
            : resolveTargetPlan(state, entry, currentText, snapshot !== null, {
                templateId: input.templateId,
              })
        } catch (error) {
          if (input.edit || error.message !== compositionConflict) throw error
          targets.push({
            path: entry.path,
            name: entry.name,
            snapshot,
            composed: true,
            actionLabel: "跳过",
            conflict: error.message,
            proposedContent: currentText,
          })
          continue
        }
        remaining -=
          Buffer.byteLength(plan.proposedContent) +
          Buffer.byteLength(JSON.stringify(plan.composition ?? null))
        if (remaining < 0)
          throw reject("agents_preview_too_large", "合并内容过大，请分批预览。")
        targets.push({
          conflict: plan.conflict,
          warning: plan.warning,
          path: entry.path,
          name: entry.name,
          composed: !!state.projectBindings?.[entry.id],
          actionLabel: plan.actionLabel,
          proposedContent: plan.proposedContent,
          ...(plan.composition ? { composition: plan.composition } : {}),
          directory,
          snapshot,
        })
      }
      const publicationId = randomUUID()
      ensureOpen(signal)
      return storePreview({
        version: 2,
        singleEdit: !!input.edit,
        publicationId,
        revision: state.revision,
        expiresAt: Date.now() + previewLifetime,
        state: "previewed",
        targets,
      })
    }, signal)

  async function cleanupAttempt(target, attempt) {
    if (!stagedName.test(attempt.temporary)) return
    try {
      const folder = await directorySnapshot(
        target.path,
        pathKey,
        target.directory
      )
      const file = join(folder.canonical, attempt.temporary)
      const info = await entryInfo(file)
      if (info?.isFile() && identity(info) === attempt.identity)
        await rm(file, { force: true })
    } catch {
      // 目录可能在写入后消失或改向，此时不能清理路径上的新条目。
    }
  }

  async function recover(receipt) {
    for (const target of receipt.targets) {
      if (target.outcome) continue
      const attempt = target.attempt
      if (!attempt) {
        complete(target, "stopped", stopped)
        continue
      }
      let committed = false
      try {
        const folder = await directorySnapshot(
          target.path,
          pathKey,
          target.directory
        )
        const info = await entryInfo(join(folder.canonical, "AGENTS.md"))
        committed =
          info?.isFile() &&
          info.ino !== 0n &&
          identity(info) === attempt.identity
      } catch {
        // 保留不确定结果，恢复过程从不重新写入项目文件。
      }
      await cleanupAttempt(target, attempt)
      complete(
        target,
        committed ? attempt.outcome : "unknown",
        committed ? "" : unknown
      )
    }
    return finish(receipt)
  }

  async function publishTarget(receipt, target, entry, signal) {
    if (!entry || entry.knownUnavailable) {
      complete(target, "conflict", "目标目录已不可用，请重新预览。")
      await save(receipt)
      return
    }
    if (target.conflict) {
      complete(target, "conflict", target.conflict)
      await save(receipt)
      return
    }
    if (target.snapshot && original(target) === target.proposedContent) {
      try {
        await directorySnapshot(entry.path, pathKey, target.directory)
        await fileSnapshot(
          join(target.directory.canonical, "AGENTS.md"),
          maxSnapshotBytes,
          target.snapshot
        )
        complete(
          target,
          receipt.singleEdit ? "replaced" : "unchanged",
          "正文未变化，未重写文件，已核对绑定。"
        )
      } catch {
        complete(target, "conflict", changed)
      }
      await save(receipt)
      return
    }
    const content = target.proposedContent
    const temporary = `.AGENTS.md-${randomUUID()}.tmp`
    const folder = target.directory
    const targetFile = join(folder.canonical, "AGENTS.md")
    const stagedFile = join(folder.canonical, temporary)
    const outcome = target.snapshot ? "replaced" : "created"
    let attempt
    let written = false
    let failure
    try {
      await directorySnapshot(entry.path, pathKey, folder)
      ensureOpen(signal)
      const handle = await open(stagedFile, "wx")
      try {
        attempt = {
          temporary,
          identity: identity(await handle.stat({ bigint: true })),
          outcome,
        }
        if (target.snapshot)
          await handle.chmod(Number((await lstat(targetFile)).mode))
        await handle.writeFile(content)
      } finally {
        await handle.close()
      }
    } catch (error) {
      failure = error
    }
    try {
      if (attempt && !failure) {
        target.attempt = attempt
        await save(receipt)
        try {
          await directorySnapshot(entry.path, pathKey, folder)
          await fileSnapshot(targetFile, maxSnapshotBytes, target.snapshot)
          ensureOpen(signal)
          if (target.snapshot) await rename(stagedFile, targetFile)
          else await link(stagedFile, targetFile)
          written = true
        } catch (error) {
          failure = error
        }
      }
    } finally {
      if (attempt)
        await cleanupAttempt({ path: target.path, directory: folder }, attempt)
    }
    if (written) complete(target, outcome)
    else if (
      failure?.code === "EEXIST" ||
      failure?.issue?.code === "agents_target_conflict"
    ) {
      complete(target, "conflict", changed)
    } else if (signal?.aborted || failure?.name === "AbortError")
      complete(target, "stopped", stopped)
    else
      complete(target, "failed", "写入失败，请检查目录、文件类型及写入权限。")
    await save(receipt)
  }

  const publish = (input, signal) => {
    if (!input.publicationId) {
      throw reject(
        "agents_preview_required",
        "请先预览目标，再确认写入 AGENTS.md。"
      )
    }
    return withStateLock(async (committed) => {
      const previous = await latest()
      const receipt = await read(input.publicationId)
      if (
        input.revision !== receipt.revision ||
        JSON.stringify(keys(input.paths)) !==
          JSON.stringify(receipt.targets.map(({ path }) => pathKey(path)))
      ) {
        throw reject(
          "agents_preview_mismatch",
          "提交的版本或目标与预览不符，请重新预览。"
        )
      }
      if (receipt.state === "finished") return receiptResult(receipt)
      if (receipt.state === "running") return recover(receipt)
      if (Date.now() >= receipt.expiresAt) {
        throw reject("agents_preview_expired", "发布预览已过期，请重新预览。")
      }
      const state = await readState()
      checkRevision(state, receipt.revision)
      const entries = await registered(state, signal)
      ensureOpen(signal)
      for (const target of receipt.targets) {
        if (
          !target.conflict &&
          warningFor(target) &&
          !input.confirmedPaths?.includes(target.path) &&
          !receipt.singleEdit
        )
          throw reject(
            "agents_preview_mismatch",
            "请逐项确认清空文件或更改绑定的风险。"
          )
      }
      receipt.state = "running"
      await replaceJson(latestFile, {
        id: receipt.publicationId,
        previous: previous.id,
      })
      await save(receipt)
      committed()
      for (const target of receipt.targets) {
        if (signal?.aborted) complete(target, "stopped", stopped)
        else
          await publishTarget(
            receipt,
            target,
            entries.get(pathKey(target.path)),
            signal
          )
      }
      return finish(receipt)
    }, signal)
  }

  const result = async ({ publicationId }, signal) => {
    ensureOpen(signal)
    const receipt = await read(publicationId, { allowLegacy: true })
    if (receipt.state === "previewed" && Date.now() >= receipt.expiresAt) {
      throw reject("agents_preview_expired", "发布预览已过期，请重新预览。")
    }
    if (receipt.state !== "running") return receiptResult(receipt)
    return withStateLock(async () => {
      const current = await read(publicationId)
      return current.state === "running"
        ? recover(current)
        : receiptResult(current)
    }, signal)
  }

  return {
    preview,
    publish,
    result,
    recent,
    detail,
    resolve,
    recentLocked: latest,
  }
}
