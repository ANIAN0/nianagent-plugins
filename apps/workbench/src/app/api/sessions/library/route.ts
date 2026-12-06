import { getSessionLibrary } from "@/server/sessions/library"
import {
  getSessionsRuntime,
  sessionErrorResponse,
} from "@/server/sessions-runtime"
import { SessionServiceError } from "@/server/sessions/types"
import { exportConversation } from "@/server/sessions/export"
export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  try {
    const runtime = await getSessionsRuntime(req)
    const params = new URL(req.url).searchParams
    const id = params.get("id")
    if (id) {
      await runtime.indexer.resolveAndRefreshSession(id, { minLevel: 1 })
      if (params.has("body"))
        return Response.json(
          getSessionLibrary().body(
            id,
            Number(params.get("body")),
            params.get("revision"),
            runtime.gate
          )
        )
      const format = params.get("export")
      if (format === "html" || format === "md") {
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
      return Response.json(
        getSessionLibrary().transcript(id, params, runtime.gate)
      )
    }
    await runtime.indexer.ensureRecentFresh()
    const list = getSessionLibrary().list(params, runtime.gate)
    const first = list.items[0]
    if (params.get("open") === "first" && first) {
      await runtime.indexer.resolveAndRefreshSession(first.id, { minLevel: 1 })
    }
    const firstPage =
      params.get("open") === "first" && first
        ? getSessionLibrary().transcript(
            first.id,
            new URLSearchParams({ start: String(first.hit || 1) }),
            runtime.gate
          )
        : null
    return Response.json({
      ...list,
      firstPage,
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
      for (const id of ids) library.session(id, runtime.gate)
      const encoder = new TextEncoder()
      let index = 0
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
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
    getSessionLibrary().edit(ids, change, runtime.gate)
    return Response.json({ ok: true })
  } catch (e) {
    return sessionErrorResponse(e)
  }
}
