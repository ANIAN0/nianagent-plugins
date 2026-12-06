import { access, readFile } from "node:fs/promises"
import { resolve } from "node:path"

// Pages use /<id> and APIs use /api/<id>. Existing modules also own the listed routes.
export const workbenchModules = [
  { id: "notes", plugin: "notes-workbench", title: "笔记", routes: ["/api/v2", "/api/sync"] },
  { id: "skills", plugin: "skill-workbench", title: "Skill", routes: ["/api/skill-management"] },
  { id: "sessions", plugin: "session-workbench", title: "会话", routes: [] },
]

const moduleRoutes = new Map<string, typeof workbenchModules[number]>()
const pluginRpcPath = "/api/plugins"
const reserved = ["/api/health", "/api/modules", pluginRpcPath, "/_next"]
const contains = (prefix: string, path: string) => path === prefix || path.startsWith(prefix + "/")
for (const entry of workbenchModules) {
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(entry.id) || entry.id === "api")
    throw new Error(`工作台模块标识无效：${entry.id}`)
  for (const path of [`/${entry.id}`, `/api/${entry.id}`, ...entry.routes]) {
    if ([...reserved, ...moduleRoutes.keys()].some(prefix => contains(prefix, path) || contains(path, prefix)))
      throw new Error(`工作台模块路由冲突：${path}`)
    moduleRoutes.set(path, entry)
  }
}

export function moduleForPath(path: string) {
  for (const [prefix, module] of moduleRoutes)
    if (contains(prefix, path)) return module
}

export function isPluginRpcPath(path: string) {
  return contains(pluginRpcPath, path)
}

type PluginConfig = {
  aliases?: Record<string, string>
  entries?: Record<string, { enabled?: boolean }>
}

async function readPluginConfig(): Promise<PluginConfig | null> {
  const file = process.env.MOON_WORKBENCH_PLUGIN_CONFIG
  if (!file) return null
  try {
    return JSON.parse(await readFile(file, "utf8"))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}

function pluginIsEnabled(config: PluginConfig | null, plugin: string) {
  return config?.entries?.[config.aliases?.[plugin] ?? plugin]?.enabled === true
}

export async function enabledModules() {
  if (!process.env.MOON_WORKBENCH_PLUGIN_CONFIG) return workbenchModules
  const config = await readPluginConfig()
  return workbenchModules.filter(({ plugin }) => pluginIsEnabled(config, plugin))
}

export async function isWorkbenchPluginEnabled(plugin: string) {
  return pluginIsEnabled(await readPluginConfig(), plugin)
}

export async function workbenchIsUpdating() {
  const file = process.env.MOON_WORKBENCH_PLUGIN_CONFIG
  if (!file) return false
  try {
    await access(resolve(file, "../../plugin-packages/.catalog-workbench.json"))
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw error
  }
}
