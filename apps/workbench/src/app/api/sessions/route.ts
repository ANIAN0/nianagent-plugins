import { NextResponse } from "next/server"
import { getSessionsRuntime, sessionErrorResponse } from "@/server/sessions-runtime"
import { SessionSource } from "@/server/sessions/types"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  try {
    const runtime = await getSessionsRuntime(request)
    const url = new URL(request.url)
    const sourceParam = url.searchParams.get("source") || undefined
    const source =
      sourceParam && ["moon", "codex", "antigravity"].includes(sourceParam)
        ? (sourceParam as SessionSource)
        : undefined
    const limitParam = url.searchParams.get("limit")
    const limit = limitParam ? Number(limitParam) : undefined
    const result = await runtime.reader.listSessions({
      source,
      project: url.searchParams.get("project") || undefined,
      query: url.searchParams.get("query") || undefined,
      since: url.searchParams.get("since") || undefined,
      current_session_id:
        url.searchParams.get("current_session_id") || undefined,
      limit: Number.isFinite(limit) ? limit : undefined,
      cursor: url.searchParams.get("cursor") || undefined,
    })
    return NextResponse.json(result)
  } catch (error) {
    return sessionErrorResponse(error)
  }
}
