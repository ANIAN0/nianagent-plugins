import { NextResponse } from "next/server"
import { getSessionsRuntime, sessionErrorResponse } from "@/server/sessions-runtime"

export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  try {
    const runtime = await getSessionsRuntime(request)
    const body = (await request.json().catch(() => ({}))) as {
      enabled?: boolean
      closing?: boolean
    }
    if (typeof body.enabled !== "boolean") {
      return NextResponse.json(
        { error: "enabled 必须为布尔值。" },
        { status: 400 }
      )
    }
    runtime.setWorkerState(body.enabled, body.closing === true)
    return NextResponse.json({
      ok: true,
      moduleEnabled: runtime.gate.isModuleEnabled(),
    })
  } catch (error) {
    return sessionErrorResponse(error)
  }
}
