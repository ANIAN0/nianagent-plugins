import "server-only"
import { dirname, join } from "node:path"
import { resolveApplication as resolveNative } from "@moon/workbench-shared/native-applications.mjs"
import { workbenchDataRoot } from "./core"
import { activePluginConfig, connectionConfig, isWorkbenchPluginEnabled } from "./workbench-modules"

export type NativeApplication = NonNullable<Awaited<ReturnType<typeof resolveNative>>>

export async function resolveApplication(id: string): Promise<NativeApplication | null> {
  const active = await activePluginConfig()
  if (active && !(await isWorkbenchPluginEnabled(id))) return null
  const config = active || connectionConfig()
  return resolveNative(id, {
    managed: !!active,
    directory: config ? dirname(config) : join(workbenchDataRoot(), "plugins"),
  })
}
