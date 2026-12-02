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
    const turnFrom = url.searchParams.get("turn_from")
    const limit = url.searchParams.get("limit")
    const result = await runtime.reader.getSessionOutline({
      session_id: decodeURIComponent(id),
      turn_from: turnFrom ? Number(turnFrom) : undefined,
      limit: limit ? Number(limit) : undefined,
      cursor: url.searchParams.get("cursor") || undefined,
    })
    return NextResponse.json(result)
  } catch (error) {
    return sessionErrorResponse(error)
  }
}
