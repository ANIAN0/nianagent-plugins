import { sessionPath } from "@/sessions/session-path"
import {
  getSessionsRuntime,
  sessionErrorResponse,
} from "@/server/sessions-runtime"
import type { SessionRealtimeEvent } from "@/server/sessions/types"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  try {
    const runtime = await getSessionsRuntime(request)
    runtime.gate.assertModuleEnabled()

    const encoder = new TextEncoder()
    let closed = false
    let cleanup: (() => void) | undefined

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (eventName: string, payload: unknown) => {
          if (closed) return
          try {
            controller.enqueue(
              encoder.encode(
                `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`
              )
            )
          } catch {
            closed = true
            cleanup?.()
          }
        }

        const lifetime = AbortSignal.any([
          request.signal,
          runtime.gate.policyChangeSignal,
        ])
        const policy = runtime.gate.getSnapshot()
        const running = runtime.store.getRunningSessions(policy)
        const recent = (["moon", "codex", "antigravity"] as const)
          .flatMap((source) =>
            runtime.store.getRecentSessions(8, source, policy)
          )
          .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        send("snapshot", {
          generation: runtime.indexer.generation,
          indexing: runtime.indexer.scanning,
          policyVersion: policy.policyVersion,
          eventSeq: runtime.indexer.getEventSeq(),
          copyMode: policy.config.overlayCopyMode,
          running: running.map((s) => ({
            id: s.id,
            source: s.source,
            nativeId: s.nativeId,
            title: s.titleSafe ? s.title : "未命名会话",
            cwd: s.cwd,
            projectName: s.projectName,
            status: s.status ?? "running",
            updatedAt: s.updatedAt,
            lastAssistantPreview: s.lastAssistantPreview ?? "",
            lastAssistantAt: s.lastAssistantAt ?? "",
          })),
          recent: recent.map((s) => ({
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

        const unsubscribe = runtime.indexer.subscribe(
          (event: SessionRealtimeEvent) => {
            send(event.type, event)
          }
        )

        let copyMode = policy.config.overlayCopyMode
        let lastStatus = ""
        const statusTimer = setInterval(() => {
          const current = runtime.gate.getSnapshot()
          if (copyMode !== current.config.overlayCopyMode) {
            copyMode = current.config.overlayCopyMode
            send("copy-mode", { copyMode })
          }
          const state = {
            policyVersion: current.policyVersion,
            generation: runtime.indexer.generation,
            indexing: runtime.indexer.scanning,
          }
          const key = JSON.stringify(state)
          if (lastStatus !== key) send("index.status", state)
          lastStatus = key
        }, 1500)
        const heartbeat = setInterval(() => {
          if (closed) return
          try {
            controller.enqueue(encoder.encode(": keep-alive\n\n"))
          } catch {
            closed = true
            cleanup?.()
          }
        }, 15_000)

        function closeStream() {
          if (
            !closed &&
            runtime.gate.getSnapshot().policyVersion !== policy.policyVersion
          )
            send("policy.changed", {})
          closed = true
          lifetime.removeEventListener("abort", closeStream)
          clearInterval(statusTimer)
          clearInterval(heartbeat)
          unsubscribe()
          try {
            controller.close()
          } catch {
            // already closed
          }
        }

        cleanup = closeStream
        if (lifetime.aborted) closeStream()
        else lifetime.addEventListener("abort", closeStream, { once: true })
      },
      cancel() {
        cleanup?.()
      },
    })

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    })
  } catch (error) {
    return sessionErrorResponse(error)
  }
}
