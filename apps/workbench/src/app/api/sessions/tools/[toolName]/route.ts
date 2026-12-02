import { NextResponse } from "next/server"
import { getSessionsRuntime, sessionErrorResponse } from "@/server/sessions-runtime"

export const dynamic = "force-dynamic"

export async function POST(
  request: Request,
  context: { params: Promise<{ toolName: string }> }
) {
  try {
    const runtime = await getSessionsRuntime(request)
    runtime.gate.assertModuleEnabled()
    const { toolName } = await context.params
    const handler = runtime.toolsByName.get(toolName)
    if (!handler) {
      return NextResponse.json(
        { error: `未知会话工具：${toolName}`, code: "unknown_tool" },
        { status: 404 }
      )
    }
    const input = (await request.json().catch(() => ({}))) as Record<
      string,
      unknown
    >
    const data = await handler(input)
    return NextResponse.json({
      content: [{ type: "text", text: JSON.stringify(data) }],
    })
  } catch (error) {
    return sessionErrorResponse(error)
  }
}
