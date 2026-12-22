import { connectionConfig, developmentEndpoint, hostRuntime, workbenchDataRoot } from "./core"
export { connectionConfig, developmentEndpoint } from "./core"
import { access, readFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

// Pages use /<id> and APIs use /api/<id>. Existing modules also own the listed routes.
const pages = new Set(process.env.MOON_WORKBENCH_PAGES?.split(","))
export const workbenchModules = [
  { id: "notes", plugin: "notes-workbench", title: "笔记", routes: ["/api/v2", "/api/sync"] },
  { id: "skills", plugin: "skill-workbench", title: "Skill", routes: ["/api/skill-management"] },
  { id: "creator", plugin: "creator-workbench", title: "创作", routes: [] },
  { id: "images", plugin: "image-workbench", title: "影像", routes: [] },
  { id: "sessions", plugin: "session-workbench", title: "会话", routes: [] },
  { id: "social", plugin: "social", title: "社交", routes: [] },
  { id: "board", plugin: "board", title: "Board 消息板", routes: [] },
  { id: "agents-md", plugin: "agents-md", title: "AGENTS.md", routes: [] },
  { id: "project-manager", plugin: "project-manager", title: "项目管理", routes: [] },
  { id: "git-repos", plugin: "git-repos", title: "Git 仓库", routes: [] },
].filter(({ id }) => pages.has(id))

const moduleRoutes = new Map<string, typeof workbenchModules[number]>()
const pluginRpcPath = "/api/plugins"
const reserved = ["/api/health", "/api/modules", "/api/directories", pluginRpcPath, "/_next"]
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
  entries?: Record<string, { enabled?: boolean; configuration?: string; revision?: number }>
}

export async function activePluginConfig() {
  const endpoint = developmentEndpoint()
  if (!endpoint) return process.env.MOON_WORKBENCH_PLUGIN_CONFIG
  try {
    const { pid } = JSON.parse(await readFile(endpoint, "utf8"))
    if (!Number.isSafeInteger(pid) || pid <= 0) return
    // A crashed Moon process cannot remove its endpoint on exit.
    process.kill(pid, 0)
    return connectionConfig()
  } catch (error) {
    if (["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) return
    throw error
  }
}

async function readPluginConfig(file: string | undefined): Promise<PluginConfig | null> {
  if (!file) return null
  try {
    return JSON.parse(await readFile(file, "utf8"))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}

function dataDirectory(file: string, plugin: string, id: string) {
  const module = workbenchModules.find(item => item.plugin === plugin)
  return (module && hostRuntime()?.directories[module.id]) || join(dirname(file), id)
}

export async function businessSettings(plugin: string) {
  const managed = await activePluginConfig()
  const file = managed || join(workbenchDataRoot(), "plugins", "configuration.json")
  const config = await readPluginConfig(file)
  if (managed && !pluginIsEnabled(config, plugin))
    throw Object.assign(new Error("工作台应用已停用。"), { status: 404 })
  const id = config?.aliases?.[plugin] ?? plugin
  return {
    directory: dataDirectory(file, plugin, id),
    managed: !!managed,
    revision: config?.entries?.[id]?.revision,
    configuration: JSON.parse(config?.entries?.[id]?.configuration ?? "{}"),
  }
}

export async function pluginDataDirectory(plugin: string) {
  const file = await activePluginConfig()
  if (!file) return
  const config = await readPluginConfig(file)
  return dataDirectory(file, plugin, config?.aliases?.[plugin] ?? plugin)
}

function pluginIsEnabled(config: PluginConfig | null, plugin: string) {
  return (!!process.env.MOON_WORKBENCH_DEV_ID || config?.entries?.["moon-workbench"]?.enabled !== false) &&
    config?.entries?.[config.aliases?.[plugin] ?? plugin]?.enabled === true
}

export async function enabledModules() {
  const file = await activePluginConfig()
  if (!file) return workbenchModules
  const config = await readPluginConfig(file)
  return workbenchModules.filter(({ plugin }) => pluginIsEnabled(config, plugin))
}

export async function isWorkbenchPluginEnabled(plugin: string) {
  return pluginIsEnabled(await readPluginConfig(await activePluginConfig()), plugin)
}

export async function workbenchIsUpdating(id?: string) {
  const endpoint = developmentEndpoint()
  if (endpoint) {
    try {
      const { pid } = JSON.parse(await readFile(endpoint + ".pending", "utf8"))
      if (Number.isSafeInteger(pid) && pid > 0) {
        process.kill(pid, 0)
        return true
      }
    } catch (error) {
      if (!["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error
    }
  }
  const guard = hostRuntime()?.guard
  if (guard && (guard === "*" || guard === id ||
      workbenchModules.some(item => item.plugin === id && item.id === guard))) return true
  const file = await activePluginConfig()
  if (!file) return false
  try {
    await access(resolve(file, "../../plugin-packages/.catalog-workbench.json"))
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw error
  }
}
