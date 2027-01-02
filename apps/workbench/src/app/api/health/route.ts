import { createHmac } from "node:crypto"
import manifest from "../../../../package.json"
import { NextResponse } from "next/server"
import { inspectStores } from "@/server/notes/schema.mjs"
import { getSharedCore } from "@/server/core"
import { moduleForPath, workbenchModules } from "@/server/workbench-modules"
import { activeWorkbenchWrites } from "@/server/workbench-requests"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  try {
    const core = getSharedCore()
    const identity = process.env.MOON_WORKBENCH_DEV_ID
    const token = process.env.MOON_WORKBENCH_LINK_TOKEN
    const challenge = request.headers.get("x-moon-workbench-challenge")
    const proof = identity && token && challenge && /^[a-f0-9]{48}$/.test(challenge)
      ? createHmac("sha256", token)
          .update(`health:${challenge}:${identity}:${core.port}:${process.pid}`)
          .digest("base64url")
      : undefined
    return NextResponse.json({
      ok: true,
      stores: manifest.moon.services.workbench.stores,
      ...(identity && { data: await inspectStores(core.dataDirs) }),
      projectDataRoot: core.projectDataRoot,
      app: "moon-workbench",
      protocol: manifest.moon.services.workbench.protocol,
      modules: workbenchModules.map(({ id }) => id),
      ...activeWorkbenchWrites(workbenchModules, moduleForPath),
      developmentId: identity,
      proof,
      pid: process.pid,
      port: core.port,
      dataDirs: core.dataDirs,
      version: manifest.version,
      buildId: process.env.MOON_WORKBENCH_BUILD_ID,
    })
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        pid: process.pid,
        error: error instanceof Error ? error.message : String(error),
      },
      { status: 500 }
    )
  }
}
