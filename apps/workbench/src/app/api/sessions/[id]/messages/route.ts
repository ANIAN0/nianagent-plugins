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
    const num = (key: string) => {
      const v = url.searchParams.get(key)
      return v ? Number(v) : undefined
    }
    const dir = url.searchParams.get("direction")
    const result = await runtime.reader.getSessionMessages({
      session_id: decodeURIComponent(id),
      from_ordinal: num("from_ordinal"),
      turn_from: num("turn_from"),
      turn_to: num("turn_to"),
      direction: dir === "desc" ? "desc" : "asc",
      limit: num("limit"),
      max_chars_per_message: num("max_chars_per_message"),
      cursor: url.searchParams.get("cursor") || undefined,
      body_cursor: url.searchParams.get("body_cursor") || undefined,
    })
    return NextResponse.json(result)
  } catch (error) {
    return sessionErrorResponse(error)
  }
}
