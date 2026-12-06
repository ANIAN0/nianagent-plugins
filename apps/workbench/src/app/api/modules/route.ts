import { enabledModules } from "@/server/workbench-modules"

export const dynamic = "force-dynamic"

export async function GET() {
  return Response.json((await enabledModules()).map(({ id, title }) => ({ id, title })))
}
