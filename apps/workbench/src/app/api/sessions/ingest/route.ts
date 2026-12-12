import { NextResponse } from "next/server"
import { getSessionsRuntime, sessionErrorResponse } from "@/server/sessions-runtime"
import type { ExternalLifecycleInput } from "@/server/sessions/indexer"
import { SessionServiceError, SessionSource } from "@/server/sessions/types"

export const dynamic = "force-dynamic"

const ALLOWED_SOURCES = new Set<SessionSource>(["moon", "codex", "antigravity"])
const ALLOWED_EVENTS = new Set<ExternalLifecycleInput["event"]>([
  "turn.started",
  "tool.started",
  "tool.completed",
  "turn.completed",
  "turn.failed",
  "session.ended",
])

function normalizeLifecyclePayload(body: Record<string, unknown>): ExternalLifecycleInput {
  const rawSource = typeof body.source === "string" ? body.source.trim().toLowerCase() : ""
  if (!ALLOWED_SOURCES.has(rawSource as SessionSource)) {
    throw new SessionServiceError("invalid_argument", "Invalid or unsupported session source", 400)
  }
  const source = rawSource as SessionSource
  const nativeId =
    typeof body.nativeId === "string"
      ? body.nativeId.trim()
      : typeof body.sessionId === "string"
        ? body.sessionId.trim()
        : ""
  if (!nativeId || nativeId.length > 160) {
    throw new SessionServiceError("invalid_session_id", "Missing or invalid nativeId", 400)
  }

  let event: ExternalLifecycleInput["event"] | undefined
  if (typeof body.event === "string" && ALLOWED_EVENTS.has(body.event as ExternalLifecycleInput["event"])) {
    event = body.event as ExternalLifecycleInput["event"]
  } else if (body.protocol === "acp" || typeof body.acpMethod === "string" || typeof body.stopReason === "string") {
    const stopReason = typeof body.stopReason === "string" ? body.stopReason : ""
    const sessionUpdate = typeof body.sessionUpdate === "string" ? body.sessionUpdate : ""
    if (stopReason === "end_turn" || stopReason === "max_tokens") {
      event = "turn.completed"
    } else if (stopReason === "cancelled" || stopReason === "refusal") {
      event = "turn.failed"
    } else if (sessionUpdate === "tool_call") {
      event = "tool.started"
    } else if (sessionUpdate === "tool_call_update") {
      event = "tool.completed"
    } else if (sessionUpdate === "agent_message_chunk" || body.acpMethod === "session/prompt") {
      event = "turn.started"
    }
  }

  if (!event) {
    throw new SessionServiceError("invalid_argument", "Missing or unsupported lifecycle event", 400)
  }

  const protocol =
    body.protocol === "acp" || body.protocol === "telemetry" || body.protocol === "hook"
      ? body.protocol
      : "hook"

  return {
    protocol,
    source,
    nativeId,
    event,
    cwd: typeof body.cwd === "string" ? body.cwd : undefined,
    title: typeof body.title === "string" ? body.title : undefined,
    preview: typeof body.preview === "string" ? body.preview : undefined,
    timestamp: typeof body.timestamp === "string" ? body.timestamp : undefined,
  }
}

export async function POST(request: Request) {
  try {
    const runtime = await getSessionsRuntime(request)
    runtime.gate.assertModuleEnabled()
    const body = await request.json().catch(() => null) as Record<string, unknown> | null
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new SessionServiceError("invalid_argument", "Request body must be a JSON object", 400)
    }
    const payload = normalizeLifecyclePayload(body)
    const result = await runtime.indexer.ingestLifecycleEvent(payload)
    return NextResponse.json(result)
  } catch (error) {
    return sessionErrorResponse(error)
  }
}
