import { NextResponse } from "next/server"
import { getSessionsRuntime, sessionErrorResponse } from "@/server/sessions-runtime"

export const dynamic = "force-dynamic"

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const runtime = await getSessionsRuntime(request)
    const { id } = await context.params
    const url = new URL(request.url)
    const targetType = url.searchParams.get("target_type") as
      | "tool_call"
      | "artifact"
      | "thinking"
    const ordinalParam = url.searchParams.get("ordinal")
    const maxCharsParam = url.searchParams.get("max_chars")
    const result = await runtime.reader.getSessionDetail({
      session_id: decodeURIComponent(id),
      target_type: targetType,
      call_id: url.searchParams.get("call_id") || undefined,
      artifact_id: url.searchParams.get("artifact_id") || undefined,
      ordinal: ordinalParam ? Number(ordinalParam) : undefined,
      detail_cursor: url.searchParams.get("detail_cursor") || undefined,
      max_chars: maxCharsParam ? Number(maxCharsParam) : undefined,
    })
    return NextResponse.json(result)
  } catch (error) {
    return sessionErrorResponse(error)
  }
}
