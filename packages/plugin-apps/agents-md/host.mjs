import { access, mkdir, readFile, stat } from "node:fs/promises"
import { constants } from "node:fs"
import { join, resolve } from "node:path"
import { randomUUID } from "node:crypto"
import lockfile from "proper-lockfile"
import { replaceJson, withAcquiredLock } from "@moon/workbench-shared/atomic-file.mjs"
import { agentsMdOperations } from "./contract.mjs"
import { composeProject, evaluateProjectBinding } from "./composition.mjs"
import { createPublications } from "./publication.mjs"

const AGENTS_FILENAME = "AGENTS.md"
const MAX_LCS_LINES = 1200

const check = (condition, message) => {
  if (!condition) throw new Error(message)
}

const pathKey = (target) =>
  process.platform === "win32" ? resolve(target).toLowerCase() : resolve(target)

const normalizeEol = (text) => String(text ?? "").replace(/\r\n/g, "\n")

const countLines = (text) => {
  if (!text) return 0
  const normalized = normalizeEol(text)
  return normalized.endsWith("\n")
    ? normalized.slice(0, -1).split("\n").length
    : normalized.split("\n").length
}

function buildLineDiff(currentText, targetText) {
  const a = normalizeEol(currentText)
  const b = normalizeEol(targetText)
  if (a === b) return ""
  const oldLines = a ? a.replace(/\n$/, "").split("\n") : []
  const newLines = b ? b.replace(/\n$/, "").split("\n") : []
  if (oldLines.length * newLines.length > MAX_LCS_LINES * MAX_LCS_LINES) {
    return [
      ...oldLines.map((line) => `-${line}`),
      ...newLines.map((line) => `+${line}`),
    ].join("\n")
  }
  const m = oldLines.length
  const n = newLines.length
  const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1))
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        oldLines[i] === newLines[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const out = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      out.push(` ${oldLines[i]}`)
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push(`-${oldLines[i]}`)
      i++
    } else {
      out.push(`+${newLines[j]}`)
      j++
    }
  }
  while (i < m) out.push(`-${oldLines[i++]}`)
  while (j < n) out.push(`+${newLines[j++]}`)
  return out.join("\n")
}

function defaultState() {
  return {
    version: 2,
    revision: 0,
    updatedAt: "",
    snippets: [],
    templates: [],
    projectBindings: {},
  }
}

function migrateLegacyState(doc) {
  const snippets = (doc.snippets || []).map((item) => ({
    id: item.id,
    name: item.name,
    content: normalizeEol(item.content),
    source: item.source === "plugin" ? "plugin" : "manual",
  }))
  const templates = (doc.templates || []).map((t) => ({
    id: t.id,
    name: t.name,
    snippetIds: Array.isArray(t.snippetIds)
      ? t.snippetIds
      : Array.isArray(t.ids)
        ? t.ids
        : [],
  }))
  const baseText = normalizeEol(doc.baseContent || "").trim()
  if (baseText) {
    const baseId = "migrated-base"
    if (!snippets.some((s) => s.id === baseId)) {
      snippets.unshift({
        id: baseId,
        name: "基础正文",
        content: normalizeEol(doc.baseContent),
        source: "manual",
      })
    }
    if (templates.length === 0) {
      const enabledIds = (doc.snippets || [])
        .filter((s) => s.enabled)
        .map((s) => s.id)
      templates.push({
        id: "migrated-default",
        name: "默认模板",
        snippetIds: [baseId, ...enabledIds],
      })
    }
  }
  return {
    version: 2,
    revision: doc.revision,
    updatedAt: doc.updatedAt || "",
    snippets,
    templates,
    projectBindings:
      doc.projectBindings && typeof doc.projectBindings === "object"
        ? doc.projectBindings
        : {},
  }
}

function validateState(doc) {
  check(
    doc &&
      typeof doc === "object" &&
      (doc.version === 1 || doc.version === 2) &&
      Number.isInteger(doc.revision) &&
      doc.revision >= 0 &&
      typeof doc.updatedAt === "string" &&
      Array.isArray(doc.snippets),
    "AGENTS.md 管理插件数据文件损坏；原文件未覆盖。"
  )
  if (doc.version === 1) return migrateLegacyState(doc)
  check(
    Array.isArray(doc.templates) &&
      doc.projectBindings &&
      typeof doc.projectBindings === "object",
    "AGENTS.md 管理插件数据文件损坏；原文件未覆盖。"
  )
  return doc
}

function sanitizeSnippets(snippets) {
  check(Array.isArray(snippets), "片段必须是列表。")
  check(snippets.length <= 128, "片段数量不能超过 128 条。")
  const seen = new Set()
  return snippets.map((item) => {
    check(item && typeof item === "object", "片段条目无效。")
    const id =
      typeof item.id === "string" && item.id.trim()
        ? item.id.trim()
        : randomUUID()
    check(id.length <= 128 && !seen.has(id), "片段标识重复或无效。")
    seen.add(id)
    const name = typeof item.name === "string" ? item.name.trim() : ""
    check(name.length >= 1 && name.length <= 120, "片段名称须为 1–120 字。")
    check(typeof item.content === "string", "片段内容必须是文本。")
    check(item.content.length <= 200_000, "单条片段内容过长。")
    const source = item.source === "plugin" ? "plugin" : "manual"
    return {
      id,
      name,
      content: normalizeEol(item.content),
      source,
    }
  })
}

function sanitizeTemplates(templates, snippets) {
  check(Array.isArray(templates), "模板必须是列表。")
  check(templates.length <= 64, "模板数量不能超过 64 个。")
  const snippetIds = new Set(snippets.map((s) => s.id))
  const seenIds = new Set()
  const seenNames = new Set()
  return templates.map((item) => {
    check(item && typeof item === "object", "模板条目无效。")
    const id =
      typeof item.id === "string" && item.id.trim()
        ? item.id.trim()
        : randomUUID()
    check(id.length <= 128 && !seenIds.has(id), "模板标识重复或无效。")
    seenIds.add(id)
    const name = typeof item.name === "string" ? item.name.trim() : ""
    check(name.length >= 1 && name.length <= 120, "模板名称须为 1–120 字。")
    check(!seenNames.has(name), `模板名称「${name}」重复。`)
    seenNames.add(name)
    check(Array.isArray(item.snippetIds), "模板片段列表无效。")
    check(item.snippetIds.length <= 64, "单个模板最多引用 64 个片段。")
    const unique = []
    const seenRef = new Set()
    for (const ref of item.snippetIds) {
      check(
        typeof ref === "string" && snippetIds.has(ref),
        "模板引用了不存在的片段。"
      )
      check(!seenRef.has(ref), "模板中存在重复片段引用。")
      seenRef.add(ref)
      unique.push(ref)
    }
    return { id, name, snippetIds: unique }
  })
}

export async function activate(host) {
  const stateFile = join(host.directory, "state.json")
  let closed = false

  const ensureOpen = (signal) => {
    signal?.throwIfAborted()
    host.scope.guard()
    check(!closed, "AGENTS.md 管理插件已停止。")
  }

  async function readState() {
    return validateState(
      await host.storage.readJson("state.json", defaultState(), "AGENTS.md")
    )
  }

  async function withStateLock(action, signal) {
    ensureOpen(signal)
    await mkdir(host.directory, { recursive: true })
    const release = await lockfile
      .lock(stateFile, {
        realpath: false,
        lockfilePath: `${stateFile}.lock`,
        retries: { retries: 40, minTimeout: 20, maxTimeout: 100 },
      })
      .catch((error) => {
        throw new Error("AGENTS.md 配置正在保存，请稍后重试。", {
          cause: error,
        })
      })
    return withAcquiredLock(release, (committed) => {
      ensureOpen(signal)
      return action(committed)
    })
  }

  async function mutateState(mutator, signal) {
    return withStateLock(async (committed) => {
      const current = await readState()
      const { next, changed, result } = await mutator(current)
      if (changed) {
        ensureOpen(signal)
        await replaceJson(stateFile, next, { signal, pretty: true })
        committed()
      }
      return { state: changed ? next : current, result }
    }, signal)
  }

  async function collectRegisteredProjects(_state, signal) {
    return (await host.projects.list(signal)).map((project) => ({
      ...project,
      source: project.sources.includes("custom") ? "custom" : "workspace",
      knownUnavailable: !project.available,
    }))
  }

  async function inspectProject(entry, state, signal) {
    signal?.throwIfAborted()
    const filePath = join(entry.path, AGENTS_FILENAME)
    const binding = state.projectBindings?.[entry.id]
    const emptyBinding = {
      templateId: "",
      templateName: "",
      snippetIds: [],
    }
    if (entry.knownUnavailable) {
      return {
        id: entry.id,
        name: entry.name,
        path: entry.path,
        source: entry.source,
        status: "unavailable",
        filePath,
        updatedAt: "",
        lineCount: 0,
        unavailableReason: entry.unavailableReason || "目录不可访问。",
        ...emptyBinding,
        expectedContent: null,
      }
    }
    try {
      const dirInfo = await stat(entry.path)
      check(dirInfo.isDirectory(), "路径不是目录。")
      await access(entry.path, constants.R_OK)
    } catch {
      return {
        id: entry.id,
        name: entry.name,
        path: entry.path,
        source: entry.source,
        status: "unavailable",
        filePath,
        updatedAt: "",
        lineCount: 0,
        unavailableReason: "目录不存在或无读取权限。",
        ...emptyBinding,
        expectedContent: null,
      }
    }

    try {
      const fileInfo = await stat(filePath)
      if (!fileInfo.isFile()) {
        return {
          id: entry.id,
          name: entry.name,
          path: entry.path,
          source: entry.source,
          status: "unavailable",
          filePath,
          updatedAt: "",
          lineCount: 0,
          unavailableReason: "目标路径存在同名非文件条目。",
          ...emptyBinding,
          expectedContent: null,
        }
      }
      const raw = await readFile(filePath, "utf8")
      const normalizedFile = normalizeEol(raw)
      const evalResult = evaluateProjectBinding(
        normalizedFile,
        binding,
        state.snippets,
        state.templates
      )
      return {
        id: entry.id,
        name: entry.name,
        path: entry.path,
        source: entry.source,
        status: evalResult.status,
        filePath,
        updatedAt: fileInfo.mtime.toISOString(),
        lineCount: countLines(normalizedFile),
        unavailableReason: "",
        templateId: evalResult.templateId,
        templateName: evalResult.templateName,
        snippetIds: evalResult.snippetIds,
        expectedContent: evalResult.expectedContent,
      }
    } catch (error) {
      if (error.code === "ENOENT") {
        const evalMissing = binding
          ? evaluateProjectBinding("", binding, state.snippets, state.templates)
          : { templateId: "", templateName: "", snippetIds: [] }
        return {
          id: entry.id,
          name: entry.name,
          path: entry.path,
          source: entry.source,
          status: "missing",
          filePath,
          updatedAt: "",
          lineCount: 0,
          unavailableReason: "",
          templateId: evalMissing.templateId,
          templateName: evalMissing.templateName,
          snippetIds: evalMissing.snippetIds,
          expectedContent: null,
        }
      }
      return {
        id: entry.id,
        name: entry.name,
        path: entry.path,
        source: entry.source,
        status: "unavailable",
        filePath,
        updatedAt: "",
        lineCount: 0,
        unavailableReason: "AGENTS.md 无法读取，请检查文件权限。",
        ...emptyBinding,
        expectedContent: null,
      }
    }
  }

  function stripInternalSummary(summary) {
    const { expectedContent: _ignored, ...rest } = summary
    return rest
  }

  async function buildStatus(state, signal) {
    const registered = await collectRegisteredProjects(state, signal)
    const projects = await Promise.all(
      registered.map(async (entry) =>
        stripInternalSummary(await inspectProject(entry, state, signal))
      )
    )
    return {
      revision: state.revision,
      updatedAt: state.updatedAt,
      snippets: state.snippets,
      templates: state.templates,
      projects,
    }
  }

  function resolveTargetPlan(
    state,
    entry,
    currentText,
    exists,
    { templateId }
  ) {
    const binding = state.projectBindings?.[entry.id]
    if (templateId) {
      const template = state.templates.find((t) => t.id === templateId)
      check(template, "所选模板不存在，请刷新后重试。")
      check(template.snippetIds.length > 0, "所选模板未包含任何片段。")
      const composed = composeProject(
        currentText,
        binding,
        state.snippets,
        template.snippetIds
      )
      return {
        proposedContent: composed.content,
        composition: {
          projectId: entry.id,
          templateId: template.id,
          segments: composed.segments,
        },
        actionLabel: exists
          ? `应用模板「${template.name}」`
          : `以模板「${template.name}」新建`,
      }
    }
    check(binding, `项目「${entry.name}」尚未绑定模板或片段，无法自动同步。`)
    const template = binding.templateId
      ? state.templates.find((t) => t.id === binding.templateId)
      : undefined
    const targetIds = template
      ? template.snippetIds
      : (binding.segments || [])
          .map((s) => s.id)
          .filter((id) => state.snippets.some((s) => s.id === id))
    const composed = composeProject(
      currentText,
      binding,
      state.snippets,
      targetIds
    )
    return {
      proposedContent: composed.content,
      composition: {
        projectId: entry.id,
        templateId: template?.id ?? "",
        segments: composed.segments,
      },
      actionLabel: template ? `同步模板「${template.name}」` : "同步已绑定片段",
    }
  }

  const operation = (name, execute) => ({
    ...agentsMdOperations[name],
    execute: async (input, _context, signal) => ({
      value: await execute(input || {}, signal),
    }),
  })

  const publications = createPublications({
    directory: host.directory,
    withStateLock,
    readState,
    collectRegisteredProjects,
    resolveTargetPlan,
    pathKey,
    ensureOpen,
    async saveCompositions(receipt) {
      const updates = receipt.targets.filter(
        (t) => t.composition && ["created", "replaced"].includes(t.outcome)
      )
      if (!updates.length) return
      const state = await readState()
      state.projectBindings ??= {}
      let dirty = false
      for (const target of updates) {
        const { composition } = target
        if (
          state.projectBindings[composition.projectId]?.publicationId ===
          receipt.publicationId
        )
          continue
        state.projectBindings[composition.projectId] = {
          publicationId: receipt.publicationId,
          templateId: composition.templateId ?? "",
          segments: composition.segments,
          baseline: target.proposedContent,
        }
        dirty = true
      }
      if (dirty) await replaceJson(stateFile, state, { pretty: true })
    },
  })

  return {
    operations: {
      status: operation("status", async (_input, signal) => {
        ensureOpen(signal)
        const state = await readState()
        return buildStatus(state, signal)
      }),
      saveSnippets: operation("saveSnippets", async (input, signal) => {
        ensureOpen(signal)
        const sanitized = sanitizeSnippets(input.snippets)
        const validIds = new Set(sanitized.map((s) => s.id))
        const { state } = await mutateState((current) => {
          check(
            input.revision === current.revision,
            "配置已被其他操作更新，请刷新后重试。"
          )
          // Prune deleted snippet IDs from templates so references stay valid.
          const nextTemplates = current.templates.map((t) => ({
            ...t,
            snippetIds: t.snippetIds.filter((id) => validIds.has(id)),
          }))
          const next = {
            ...current,
            revision: current.revision + 1,
            snippets: sanitized,
            templates: nextTemplates,
            updatedAt: new Date().toISOString(),
          }
          return { next, changed: true }
        }, signal)
        return buildStatus(state, signal)
      }),
      saveTemplates: operation("saveTemplates", async (input, signal) => {
        ensureOpen(signal)
        const { state } = await mutateState((current) => {
          check(
            input.revision === current.revision,
            "配置已被其他操作更新，请刷新后重试。"
          )
          const sanitized = sanitizeTemplates(input.templates, current.snippets)
          const next = {
            ...current,
            revision: current.revision + 1,
            templates: sanitized,
            updatedAt: new Date().toISOString(),
          }
          return { next, changed: true }
        }, signal)
        return buildStatus(state, signal)
      }),
      readProject: operation("readProject", async (input, signal) => {
        ensureOpen(signal)
        check(
          typeof input.path === "string" && input.path.trim(),
          "项目路径无效。"
        )
        const state = await readState()
        const registered = await collectRegisteredProjects(state, signal)
        const key = pathKey(input.path)
        const entry = registered.find((item) => pathKey(item.path) === key)
        check(entry, "该项目未登记，无法读取。")
        const summary = await inspectProject(entry, state, signal)
        if (summary.status === "unavailable") {
          throw new Error(summary.unavailableReason || "目标目录不可访问。")
        }
        if (summary.status === "missing") {
          return {
            id: summary.id,
            name: summary.name,
            path: summary.path,
            filePath: summary.filePath,
            status: "missing",
            exists: false,
            content: "",
            updatedAt: "",
            lineCount: 0,
            templateId: summary.templateId,
            templateName: summary.templateName,
            snippetIds: summary.snippetIds,
            diff: "",
          }
        }
        const raw = await readFile(summary.filePath, "utf8")
        const normalized = normalizeEol(raw)
        return {
          id: summary.id,
          name: summary.name,
          path: summary.path,
          filePath: summary.filePath,
          status: summary.status,
          exists: true,
          content: normalized,
          updatedAt: summary.updatedAt,
          lineCount: countLines(normalized),
          templateId: summary.templateId,
          templateName: summary.templateName,
          snippetIds: summary.snippetIds,
          diff:
            summary.expectedContent !== null
              ? buildLineDiff(normalized, summary.expectedContent)
              : "",
        }
      }),
      projectLibrary: operation(
        "projectLibrary",
        async ({ projectId }, signal) => {
          ensureOpen(signal)
          const state = await readState()
          const registered = await collectRegisteredProjects(state, signal)
          const entry = registered.find((p) => p.aliases.includes(projectId))
          check(entry, "项目已取消登记。")
          const summary = await inspectProject(entry, state, signal)
          return {
            snippets: state.snippets,
            templates: state.templates,
            binding: {
              status: summary.status,
              templateId: summary.templateId,
              templateName: summary.templateName,
              snippetIds: summary.snippetIds,
            },
          }
        }
      ),
      previewProjectEdit: operation(
        "previewProjectEdit",
        async (input, signal) => {
          ensureOpen(signal)
          const state = await readState()
          const project = (await host.projects.list(signal)).find((row) =>
            row.aliases.includes(input.projectId)
          )
          check(project?.available, "项目已失联或取消登记。")
          const binding = state.projectBindings?.[project.id]
          const edit = {
            original: input.original,
            exists: input.exists,
            content: input.content ?? "",
          }
          if (input.sync) {
            const plan = resolveTargetPlan(
              state,
              project,
              input.original,
              input.exists,
              {}
            )
            edit.content = plan.proposedContent
            edit.composition = plan.composition
          } else if (input.snippetIds !== undefined || input.templateId) {
            const template = input.templateId
              ? state.templates.find((t) => t.id === input.templateId)
              : undefined
            if (input.templateId)
              check(template, "所选模板不存在，请刷新后重试。")
            const ids = input.snippetIds ?? template?.snippetIds ?? []
            const selection = composeProject(
              input.original,
              binding,
              state.snippets,
              ids,
              input.resolution
            )
            edit.content = selection.content
            edit.composition = {
              projectId: project.id,
              templateId:
                template &&
                JSON.stringify(template.snippetIds) === JSON.stringify(ids)
                  ? template.id
                  : "",
              segments: selection.segments,
            }
          }
          const preview = await publications.preview(
            { revision: state.revision, paths: [project.path], edit },
            signal
          )
          return {
            publicationId: preview.publicationId,
            revision: state.revision,
            path: project.path,
            diff: buildLineDiff(input.original, edit.content),
          }
        }
      ),
      previewSync: operation("previewSync", publications.preview),
      replaceProjects: operation("replaceProjects", publications.publish),
      replaceResult: operation("replaceResult", publications.result),
    },
    status: () => "可用",
    close() {
      closed = true
    },
  }
}
