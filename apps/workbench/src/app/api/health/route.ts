import { version } from "../../../../package.json"
import { NextResponse } from "next/server"
import { getSharedCore } from "@/server/core"
import { workbenchModules } from "@/server/workbench-modules"
import { activeWorkbenchWrites } from "@/server/workbench-requests"

export const dynamic = "force-dynamic"

export async function GET() {
  try {
    const core = getSharedCore()
    return NextResponse.json({
      ok: true,
      skillManagementVersion: 1,
      projectDataRoot: core.projectDataRoot,
      app: "moon-workbench",
      protocol: 1,
      modules: workbenchModules.map(({ id }) => id),
      activeWrites: activeWorkbenchWrites(),
      developmentId: process.env.MOON_WORKBENCH_DEV_ID,
      pid: process.pid,
      port: core.port,
      dataDirs: core.dataDirs,
      version,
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
