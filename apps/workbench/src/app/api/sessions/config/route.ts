import { NextResponse } from "next/server"
import {
  getSessionsRuntime,
  sessionErrorResponse,
} from "@/server/sessions-runtime"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  try {
    const runtime = await getSessionsRuntime(request)
    runtime.gate.assertModuleEnabled()
    const snapshot = runtime.gate.getSnapshot()
    const syncMeta = runtime.store.getSyncMeta()
    return NextResponse.json({
      moduleEnabled: snapshot.moduleEnabled,
      policyVersion: snapshot.policyVersion,
      config: snapshot.config,
      syncMeta,
    })
  } catch (error) {
    return sessionErrorResponse(error)
  }
}

export async function POST(request: Request) {
  try {
    const runtime = await getSessionsRuntime(request)
    runtime.gate.assertModuleEnabled()
    const body = (await request.json()) as Record<string, unknown>
    const { config, indexChanged } = await runtime.gate.saveConfig(
      body,
      body.policyVersion as number | undefined
    )
    const snapshot = runtime.gate.getSnapshot()
    const purged = indexChanged ? runtime.store.purgeByPolicy(snapshot) : 0
    if (indexChanged) void runtime.indexer.triggerFullScan().catch(() => {})
    return NextResponse.json({
      config,
      policyVersion: snapshot.policyVersion,
      purged,
    })
  } catch (error) {
    return sessionErrorResponse(error)
  }
}
