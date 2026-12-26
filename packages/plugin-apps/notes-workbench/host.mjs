// @ts-check
// 笔记工作台薄监管插件（opencli 模式）：
// 仅负责独立 Next.js 工作台子进程的启停、健康探测与 HTTP 工具转发；
// 工作台本体（前端页面、API、SQLite 数据）运行在独立进程 apps/workbench 中。
import { randomUUID } from "node:crypto"
import { redactSensitive } from "@moon/plugin-app-kit/redact.mjs"
import { notesWorkbenchOperations } from "./contract.mjs"
import {
  buildNotesPagePath,
  mimeTypeForNoteKind,
  noteToResourceRef,
  notesCapabilityOperations,
  validateNoteRefInput,
} from "./resource-contract.mjs"
import {
  executeNoteTool,
  noteOperations,
  noteTools,
} from "@moon/workbench-shared/plugins/notes-workbench/tool-catalog.mjs"

export async function activate(host) {
  const supervisor = host.workbench(notesWorkbenchOperations)
  host.scope.onDispose(() => supervisor.close())

  const forwardV2 = async (opName, input, context, signal) => {
    if (!(await supervisor.isRunning())) {
      throw new Error("笔记工作台服务未运行，请在插件详情页启动或重启。")
    }
    const traceId = context?.traceId || randomUUID()
    const response = await fetch(`${supervisor.baseUrl()}/api/v2/${opName}`, {
      method: "POST",
      redirect: "error",
      headers: {
        ...supervisor.requestHeaders?.(),
        "content-type": "application/json",
        "x-moon-source": context?.source || "pi",
        "x-moon-trace": traceId,
        ...(context?.actorId
          ? { "x-moon-actor": String(context.actorId) }
          : {}),
      },
      body: JSON.stringify(input ?? {}),
      signal,
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      const summary = redactSensitive(
        body?.error || `工作台请求失败（HTTP ${response.status}）。`,
      )
      if (!body?.code || !body.errorId) throw new Error(summary)
      const { code, errorId } = body
      const outcome = body.outcome === "unknown" ? "unknown" : "rejected"
      const issue = {
        module: "workbench",
        code,
        errorId,
        traceId,
        outcome,
        summary,
        recovery: outcome === "unknown" ? "check" : "reload",
        severity: code === "cancelled" ? "info" : "error",
      }
      try {
        await host.diagnostics?.append({
          module: issue.module,
          event: opName,
          level: issue.severity,
          traceId,
          operationId: context?.callId || randomUUID(),
          outcome,
          error: { code, errorId, cause: summary },
        })
      } catch {
        // 日志写入失败时仍返回工作台的原始错误标识。
      }
      throw Object.assign(new Error(summary), {
        name: "MoonOperationError",
        code,
        errorId,
        issue,
      })
    }
    return body
  }

  const v2ForwardedOperations = {}
  for (const [operationKey, definition] of Object.entries(noteOperations)) {
    if (definition.owner !== "workbench") continue
    const opName = operationKey.replace(/^v2_/, "")
    v2ForwardedOperations[operationKey] = {
      ...definition,
      execute: async (input, context, signal) => ({
        value: await forwardV2(opName, input, context, signal),
      }),
    }
  }

  const sharedTools = noteTools.map((toolEntry) => ({
    ...toolEntry.spec,
    execute: async (input, context, signal) => {
      try {
        const value = await executeNoteTool(
          toolEntry,
          input,
          context,
          signal,
          v2ForwardedOperations,
        )
        return { content: [{ type: "text", text: JSON.stringify(value) }] }
      } catch (error) {
        const errorId = error?.errorId ? ` [${error.errorId}]` : ""
        const traceId = error?.issue?.traceId
          ? ` [traceId=${error.issue.traceId}]`
          : ""
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: redactSensitive(
                error?.code
                  ? `${error.code}：${error.message}${errorId}${traceId}`
                  : String(error?.message || error),
              ),
            },
          ],
        }
      }
    },
  }))

  const resolveNoteResource = async (ref, purpose, context, signal) => {
    const validationError = validateNoteRefInput(ref)
    if (validationError) {
      return {
        status: "error",
        ref,
        purpose,
        message: validationError,
      }
    }
    if (!(await supervisor.isRunning())) {
      return {
        status: "offline",
        ref,
        purpose,
        message: "笔记工作台服务未运行，请在插件详情页启动或重启。",
      }
    }
    try {
      const [draftId, versionId] = ref.id.split(":")
      const readData = await forwardV2(
        "read_version",
        { draftId, ...(versionId ? { versionId } : {}) },
        context,
        signal,
      )
      if (ref.revision && ref.revision !== readData.revision)
        return { status: "modified", ref, purpose }
      const kind = readData?.kind || ref.kind || "markdown"
      const title = ref.snapshot?.title || ref.id
      const updatedRef = noteToResourceRef({
        id: ref.id,
        kind,
        title,
        revision: readData?.revision || readData?.versionId,
      })
      const pagePath = buildNotesPagePath({
        documentId: draftId,
        versionId: readData?.versionId,
      })
      const url = readData?.openUrl || supervisor.baseUrl() + pagePath
      const mimeType = mimeTypeForNoteKind(kind)
      const data =
        purpose === "read" || purpose === "preview"
          ? {
              kind,
              versionId: readData?.versionId,
              revision: readData?.revision,
              ...(typeof readData?.rawMarkdown === "string"
                ? {
                    markdown:
                      purpose === "preview"
                        ? readData.rawMarkdown.slice(0, 8192)
                        : readData.rawMarkdown,
                  }
                : {}),
              ...(readData?.canvas ? { canvas: readData.canvas } : {}),
              ...(readData?.manifest ? { manifest: readData.manifest } : {}),
            }
          : undefined
      return {
        status: "available",
        ref: updatedRef,
        purpose,
        url,
        mimeType,
        ...(data ? { data } : {}),
        meta: {
          documentId: draftId,
          versionId: readData?.versionId,
          revision: readData?.revision,
          sequence: readData?.sequence,
          kind,
          reviewRevision: readData?.reviewRevision,
        },
      }
    } catch (error) {
      if (signal?.aborted) throw error
      const code = error?.code
      const message = redactSensitive(
        error instanceof Error ? error.message : String(error),
      )
      const status =
        code === "not_found" || /不存在|未找到|not.?found/i.test(message)
          ? "missing"
          : "error"
      return {
        status,
        ref,
        purpose,
        message,
      }
    }
  }

  return {
    sharedTools,
    operations: {
      ...v2ForwardedOperations,
      status: supervisor.baseOperations.status,
      notesList: {
        ...notesCapabilityOperations.notesList,
        async execute(input = {}, context, signal) {
          const payload = {}
          if (typeof input.projectId === "string" && input.projectId) {
            payload.projectId = input.projectId
          }
          if (typeof input.kind === "string" && input.kind) {
            payload.kind = input.kind
          }
          if (typeof input.archived === "boolean") {
            payload.archived = input.archived
          }
          if (typeof input.cursor === "string" && input.cursor) {
            payload.cursor = input.cursor
          }
          const page = await forwardV2("list_drafts", payload, context, signal)
          const rawItems = Array.isArray(page?.items) ? page.items : []
          return {
            items: rawItems.map((draft) => ({
              ref: noteToResourceRef(draft),
              draft,
            })),
            complete: Boolean(page?.complete),
            nextCursor: page?.nextCursor ?? null,
          }
        },
      },
      notesRead: {
        ...notesCapabilityOperations.notesRead,
        async execute(input = {}, context, signal) {
          const payload = {
            draftId: input.documentId,
            ...(typeof input.versionId === "string" && input.versionId
              ? { versionId: input.versionId }
              : {}),
          }
          const data = await forwardV2("read_version", payload, context, signal)
          const ref = noteToResourceRef({
            id: input.versionId
              ? input.documentId + ":" + input.versionId
              : input.documentId,
            kind: data?.kind,
            title: input.documentId,
            revision: data?.revision || data?.versionId,
          })
          return {
            ref,
            ...data,
          }
        },
      },
      openNotesPage: {
        ...notesCapabilityOperations.openNotesPage,
        async execute(input = {}) {
          const path = buildNotesPagePath({
            documentId: input.documentId,
            versionId: input.versionId,
            projectId: input.projectId,
          })
          return {
            path,
            url: supervisor.baseUrl() + path,
            ...(typeof input.documentId === "string" && input.documentId
              ? { documentId: input.documentId }
              : {}),
          }
        },
      },
      resourceResolve: {
        ...notesCapabilityOperations.resourceResolve,
        async execute(input, context, signal) {
          return resolveNoteResource(input.ref, input.purpose, context, signal)
        },
      },
      resourceResolveMany: {
        ...notesCapabilityOperations.resourceResolveMany,
        async execute(input, context, signal) {
          const refs = Array.isArray(input?.refs) ? input.refs : []
          const items = []
          for (const ref of refs) {
            signal?.throwIfAborted()
            items.push(
              await resolveNoteResource(ref, input.purpose, context, signal),
            )
          }
          return { items }
        },
      },
    },
    status: supervisor.statusText,
    quiesce: supervisor.quiesce,
    resume: supervisor.resume,
    close: supervisor.close,
  }
}
