import { getSessionLibrary } from "@/server/sessions/library"
import {
  getSessionsRuntime,
  sessionErrorResponse,
} from "@/server/sessions-runtime"
import { SessionServiceError } from "@/server/sessions/types"
import { exportConversation } from "@/server/sessions/export"
export const dynamic = "force-dynamic"

async function prepareExport(
  runtime: Awaited<ReturnType<typeof getSessionsRuntime>>,
  id: string
) {
  const { session } = await runtime.indexer.resolveAndRefreshSession(id, {
    minLevel: 1,
    requireFresh: true,
  })
  if (session.id !== id)
    throw new SessionServiceError("invalid_session_id", "请提供完整会话 ID。")
  return session.sourceVersion
}
export async function GET(req: Request) {
  try {
    const runtime = await getSessionsRuntime(req)
    const params = new URL(req.url).searchParams
    const id = params.get("id")
    if (id) {
      const format = params.get("export")
      const exporting =
        !params.has("body") && (format === "md" || format === "html")
      const state = exporting
        ? null
        : await runtime.indexer.resolveAndRefreshSession(id, {
            minLevel: 1,
            requireFresh: params.get("refresh") === "1",
          })
      if (params.has("body"))
        return Response.json(
          getSessionLibrary().body(
            id,
            Number(params.get("body")),
            params.get("revision"),
            runtime.gate
          )
        )

      if (format === "html" || format === "md") {
        const revision = await prepareExport(runtime, id)
        if (params.has("revision") && params.get("revision") !== revision)
          throw new SessionServiceError(
            "source_changed",
            "会话已更新，请刷新后导出。",
            409
          )
        const data = getSessionLibrary().export(
          id,
          runtime.gate,
          params.get("mode") === "all"
        )
        return new Response(exportConversation(data, format), {
          headers: {
            "content-type":
              format === "md"
                ? "text/markdown; charset=utf-8"
                : "text/html; charset=utf-8",
            "content-disposition": `attachment; filename="session.${format}"; filename*=UTF-8''${encodeURIComponent(id.replace(/[^\w.-]/g, "-"))}.${format}`,
            "cache-control": "no-store",
          },
        })
      }
      return Response.json({
        ...getSessionLibrary().transcript(id, params, runtime.gate),
        stale: state?.stale,
        staleRefreshing: state?.staleRefreshing,
      })
    }
    runtime.gate.assertModuleEnabled()
    if (params.has("status"))
      return Response.json({
        generation: runtime.indexer.generation,
        indexing: runtime.indexer.scanning,
        policyVersion: runtime.gate.getSnapshot().policyVersion,
      })
    if (!params.has("cursor")) await runtime.indexer.ensureRecentFresh()
    const list = getSessionLibrary().list(params, runtime.gate)
    const first = list.items[0]
    const firstState =
      params.get("open") === "first" && first
        ? await runtime.indexer.resolveAndRefreshSession(first.id, {
            minLevel: 1,
          })
        : null
    const firstPage =
      params.get("open") === "first" && first
        ? {
            ...getSessionLibrary().transcript(
              first.id,
              new URLSearchParams({
                start: String(first.hit || 1),
                hitQuery: params.get("q") ?? "",
                hitRevision: first.revision ?? "",
              }),
              runtime.gate
            ),
            stale: firstState?.stale,
            staleRefreshing: firstState?.staleRefreshing,
          }
        : null
    return Response.json({
      ...list,
      firstPage,
      allowToolDetail:
        runtime.gate.getSnapshot().config.l3Visibility.allowToolDetail,
      generation: runtime.indexer.generation,
      policyVersion: runtime.gate.getSnapshot().policyVersion,
      indexing: runtime.indexer.scanning,
      sync: runtime.store
        .getSyncMeta()
        .filter((s) => runtime.gate.isSourceEnabled(s.source)),
    })
  } catch (e) {
    return sessionErrorResponse(e)
  }
}

export async function POST(req: Request) {
  try {
    if (!req.headers.get("content-type")?.startsWith("application/json"))
      return new Response(null, { status: 415 })
    const { ids, change } = await req.json()
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 200 ||
      !ids.every((id) => typeof id === "string")
    )
      throw new SessionServiceError(
        "invalid_argument",
        "请选择 1 至 200 条会话。"
      )
    const runtime = await getSessionsRuntime(req)
    if (new URL(req.url).searchParams.get("export") === "md") {
      const library = getSessionLibrary()
      const revisions = new Map<string, string>()
      for (const id of ids) {
        req.signal.throwIfAborted()
        try {
          revisions.set(id, await prepareExport(runtime, id))
        } catch {
          throw new SessionServiceError(
            "workbench_unavailable",
            "无法导出会话 " + id + "，请检查来源并重试。",
            409
          )
        }
      }
      const encoder = new TextEncoder()
      let index = 0
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          req.signal.throwIfAborted()
          const id = ids[index]
          if (library.session(id, runtime.gate).revision !== revisions.get(id))
            throw new SessionServiceError(
              "source_changed",
              "导出期间会话已变化。",
              409
            )
          const document = exportConversation(
            library.export(ids[index], runtime.gate),
            "md"
          )
          controller.enqueue(
            encoder.encode((index ? "\n\n---\n\n" : "") + document)
          )
          if (++index === ids.length) controller.close()
        },
      })
      return new Response(stream, {
        headers: {
          "content-type": "text/markdown; charset=utf-8",
          "cache-control": "no-store",
          "content-disposition": "attachment; filename=sessions.md",
        },
      })
    }
    if (!change || typeof change !== "object")
      throw new SessionServiceError("invalid_argument", "缺少整理操作。")
    if (change.field === "pin")
      for (const id of ids)
        await runtime.indexer.resolveAndRefreshSession(id, {
          minLevel: 1,
          requireFresh: true,
        })
    getSessionLibrary().edit(ids, change, runtime.gate)
    return Response.json({ ok: true })
  } catch (e) {
    return sessionErrorResponse(e)
  }
}
