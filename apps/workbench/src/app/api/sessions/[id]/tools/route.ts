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
    const result = await runtime.reader.getSessionTools({
      session_id: decodeURIComponent(id),
      turn_index: num("turn_index"),
      turn_from: num("turn_from"),
      turn_to: num("turn_to"),
      category: url.searchParams.get("category") || undefined,
      only_errors: url.searchParams.get("only_errors") === "true",
      limit: num("limit"),
      cursor: url.searchParams.get("cursor") || undefined,
    })
    return NextResponse.json(result)
  } catch (error) {
    return sessionErrorResponse(error)
  }
}
