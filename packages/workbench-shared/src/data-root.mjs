import { existsSync, readFileSync } from "node:fs"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"

function bootstrapRoot(base) {
  const file = join(base, "bootstrap.json")
  try {
    const config = JSON.parse(readFileSync(file, "utf8"))
    if (config?.formatVersion !== 1 || typeof config.dataRoot !== "string" ||
        (config.dataRoot !== "data" && !isAbsolute(config.dataRoot))) {
      throw new Error("需要 formatVersion 1，dataRoot 必须为绝对路径或 data。")
    }
    return resolve(base, config.dataRoot)
  } catch (cause) {
    if (cause.code === "ENOENT") return null
    throw new Error(`数据目录引导文件损坏，请检查 ${file}。`, { cause })
  }
}

/** @param {{ repoRoot?: string, env?: NodeJS.ProcessEnv }} [options] */
export function resolveWorkbenchDataRoot({ repoRoot, env = process.env } = {}) {
  const explicit = env.MOON_WORKBENCH_DATA_DIR?.trim() || env.MOON_DATA_DIR?.trim()
  if (explicit) return resolve(explicit)

  const config = env.MOON_WORKBENCH_PLUGIN_CONFIG?.trim()
  if (config) {
    const plugins = dirname(resolve(config))
    if (basename(plugins) === "plugins") return dirname(plugins)
  }

  const cwd = process.cwd()
  const root = resolve(env.MOON_REPO_ROOT?.trim() || repoRoot ||
    (basename(cwd) === "workbench" ? resolve(cwd, "../..") : cwd))
  const sibling = resolve(root, "../nianagent/.dev/moon")
  const local = join(root, ".dev/moon")
  const siblingData = join(sibling, "data")
  return bootstrapRoot(sibling) ?? bootstrapRoot(local) ??
    (existsSync(siblingData) ? siblingData : join(local, "data"))
}
