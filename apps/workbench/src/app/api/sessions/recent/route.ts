import { sessionPath } from "@/sessions/session-path"
import { NextResponse } from "next/server"
import {
  getSessionsRuntime,
  sessionErrorResponse,
} from "@/server/sessions-runtime"
import { SessionSource } from "@/server/sessions/types"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  try {
    const runtime = await getSessionsRuntime(request)
    const url = new URL(request.url)
    const after = url.searchParams.get("afterPolicyVersion")
    if (after !== null) {
      const changed = await runtime.gate.waitForPolicyChange(
        Number(after),
        request.signal
      )
      return NextResponse.json({ changed })
    }
    // The indexer already watches each source and polls for missed events.
    // Overlay polling must not enqueue another directory walk on every read.
    runtime.gate.assertModuleEnabled()
    const limitParam = Number(url.searchParams.get("limit") || "8")
    const limit = Number.isFinite(limitParam)
      ? Math.max(1, Math.min(20, Math.floor(limitParam)))
      : 8
    const sourceParam = url.searchParams.get("source") || undefined
    const source =
      sourceParam && ["moon", "codex", "antigravity"].includes(sourceParam)
        ? (sourceParam as SessionSource)
        : undefined
    const policy = runtime.gate.getSnapshot()
    let sessions = runtime.store.getRecentSessions(limit, source, policy)
    if (!sessions.length) {
      await runtime.indexer.ensureRecentFresh()
      sessions = runtime.store.getRecentSessions(limit, source, policy)
    }
    return NextResponse.json({
      available: true,
      policyVersion: policy.policyVersion,
      eventSeq: runtime.indexer.getEventSeq(),
      copyMode: policy.config.overlayCopyMode,
      items: sessions.map((s) => ({
        session_id: s.id,
        short_id: s.nativeId.slice(0, 8),
        source: s.source,
        title: s.titleSafe ? s.title : "未命名会话",
        project: s.projectName,
        cwd: s.cwd,
        status: s.status ?? "idle",
        last_assistant_preview: s.lastAssistantPreview ?? "",
        last_assistant_at: s.lastAssistantAt ?? "",
        updated_at: s.updatedAt,
        web_url: `http://127.0.0.1:${runtime.port}${sessionPath(s.id)}`,
      })),
    })
  } catch (error) {
    return sessionErrorResponse(error)
  }
}
