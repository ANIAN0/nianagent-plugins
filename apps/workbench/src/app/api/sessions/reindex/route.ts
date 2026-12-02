import { NextResponse } from "next/server"
import { getSessionsRuntime, sessionErrorResponse } from "@/server/sessions-runtime"

export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  try {
    const runtime = await getSessionsRuntime(request)
    runtime.gate.assertModuleEnabled()
    void runtime.indexer.triggerFullScan({ force: true }).catch(() => {})
    return NextResponse.json({ ok: true, status: "scanning" })
  } catch (error) {
    return sessionErrorResponse(error)
  }
}
