import { access, readFile } from "node:fs/promises"
import { resolve } from "node:path"

// Pages use /<id> and APIs use /api/<id>. Existing modules also own the listed routes.
export const workbenchModules = [
  { id: "notes", plugin: "notes-workbench", title: "笔记", routes: ["/api/v2", "/api/sync"] },
  { id: "skills", plugin: "skill-workbench", title: "Skill", routes: ["/api/skill-management"] },
  { id: "sessions", plugin: "session-workbench", title: "会话", routes: [] },
]

const moduleRoutes = new Map<string, typeof workbenchModules[number]>()
const reserved = ["/api/health", "/api/modules", "/_next"]
const contains = (prefix: string, path: string) => path === prefix || path.startsWith(prefix + "/")
for (const module of workbenchModules) {
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(module.id) || module.id === "api")
    throw new Error(`工作台模块标识无效：${module.id}`)
  for (const path of [`/${module.id}`, `/api/${module.id}`, ...module.routes]) {
    if ([...reserved, ...moduleRoutes.keys()].some(prefix => contains(prefix, path) || contains(path, prefix)))
      throw new Error(`工作台模块路由冲突：${path}`)
    moduleRoutes.set(path, module)
  }
}

export function moduleForPath(path: string) {
  for (const [prefix, module] of moduleRoutes)
    if (contains(prefix, path)) return module
}

export async function enabledModules() {
  const file = process.env.MOON_WORKBENCH_PLUGIN_CONFIG
  if (!file) return workbenchModules
  try {
    const config = JSON.parse(await readFile(file, "utf8"))
    return workbenchModules.filter(({ plugin }) =>
      config.entries?.[config.aliases?.[plugin] ?? plugin]?.enabled === true
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw error
  }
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
