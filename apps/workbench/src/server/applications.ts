import "server-only"
import { dirname, join } from "node:path"
import { resolveApplication as resolveNative } from "@moon/workbench-shared/native-applications.mjs"
import { workbenchDataRoot } from "./core"
import { activePluginConfig, connectionConfig, isWorkbenchPluginEnabled } from "./workbench-modules"

export type NativeApplication = NonNullable<Awaited<ReturnType<typeof resolveNative>>>

const STANDALONE_COMMANDS: Record<string, string[]> = {
  "media-library":
    process.platform === "win32"
      ? ["media-library.exe", "media.exe"]
      : ["media-library", "media"],
}

export async function resolveApplication(
  id: string,
  { commandNames = [], executable }: { commandNames?: string[]; executable?: string } = {},
): Promise<NativeApplication | null> {
  const active = await activePluginConfig()
  const allowMoonRegistry = !active || (await isWorkbenchPluginEnabled(id))
  const config = active || connectionConfig()
  const defaults = Object.hasOwn(STANDALONE_COMMANDS, id) ? STANDALONE_COMMANDS[id] : []
  return resolveNative(id, {
    // Only trusted server settings may supply an explicit executable.
    executable,
    allowMoonRegistry,
    directory: config ? dirname(config) : join(workbenchDataRoot(), "plugins"),
    commandNames: [...new Set([...commandNames, ...defaults])],
  })
}
