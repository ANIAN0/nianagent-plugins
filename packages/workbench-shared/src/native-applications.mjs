import { execFile } from "node:child_process"
import { readFile, stat } from "node:fs/promises"
import { delimiter, isAbsolute, join } from "node:path"
import { promisify } from "node:util"

const run = promisify(execFile)
/**
 * @typedef {Readonly<{
 *   id: string, executable: string, source: "standalone" | "path" | "moon",
 *   buildId: string | null, version: string, protocolVersion: number,
 *   capabilities: readonly string[]
 * }>} NativeApplication
 */
/** @type {Map<string, {key: string, value: Promise<NativeApplication>}>} */
const probes = new Map()

function findAllInPath(commandNames) {
  const candidates = new Map()
  if (!commandNames.length) return []
  const path = process.env.PATH || process.env.Path || ""
  for (const dir of path.split(delimiter)) {
    if (!isAbsolute(dir)) continue
    for (const name of commandNames) {
      if (typeof name !== "string" || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(name)) continue
      const candidate = join(dir, name)
      const key = process.platform === "win32" ? candidate.toLowerCase() : candidate
      if (!candidates.has(key)) candidates.set(key, candidate)
    }
  }
  return candidates.values()
}

function validPath(executable) {
  return isAbsolute(executable) && (process.platform !== "win32" ||
    /^[a-z]:[\\/].*\.exe$/i.test(executable))
}

async function registered(directory, id) {
  let text
  try {
    text = await readFile(join(directory, "native-applications.json"), "utf8")
  } catch (error) {
    if (error.code === "ENOENT") return
    throw error
  }
  const data = JSON.parse(text)
  if (data?.schemaVersion !== 1 || !data.applications || typeof data.applications !== "object" ||
      Array.isArray(data.applications))
    throw new Error("独立应用目录格式不兼容。")
  if (!Object.hasOwn(data.applications, id)) return
  const app = data.applications[id]
  if (typeof app?.buildId !== "string" || !app.buildId || typeof app.executable !== "string" ||
      !validPath(app.executable) || typeof app.version !== "string" || !app.version)
    throw new Error("独立应用登记信息不完整。")
  return app
}

/**
 * @param {string} id
 * @param {string} executable
 * @param {string | null} buildId
 * @param {"standalone" | "path" | "moon"} source
 * @returns {Promise<NativeApplication>}
 */
async function probe(id, executable, buildId, source) {
  const { stdout } = await run(executable, ["version", "--json"], {
    windowsHide: true, timeout: 5000, maxBuffer: 65536, encoding: "utf8",
  })
  const reply = JSON.parse(stdout)
  const info = reply?.data
  if (reply?.ok !== true || reply.command !== "version" || reply.schemaVersion !== 1 ||
      typeof info?.appVersion !== "string" || info.protocolVersion !== 1 ||
      (info.capabilities !== undefined && (!Array.isArray(info.capabilities) ||
        !info.capabilities.every((value) => typeof value === "string"))))
    throw new Error("独立应用未返回兼容的版本信息。")
  /** @type {string[]} */
  const capabilities = info.capabilities ?? []
  return Object.freeze({
    id, executable, buildId, source, version: info.appVersion,
    protocolVersion: info.protocolVersion,
    capabilities: Object.freeze([...new Set(capabilities)]),
  })
}

async function checkedApplication(cacheKey, id, executable, buildId, source) {
  if (!validPath(executable)) throw new Error("独立应用必须使用本机绝对路径。")
  const file = await stat(executable)
  if (!file.isFile()) throw new Error("独立应用入口不是普通文件。")
  const key = JSON.stringify([executable, buildId, source, file.size, file.mtimeMs, file.ino])
  let entry = probes.get(cacheKey)
  if (entry?.key !== key) {
    entry = { key, value: probe(id, executable, buildId, source) }
    probes.set(cacheKey, entry)
  }
  try {
    return await entry.value
  } catch (error) {
    if (probes.get(cacheKey) === entry) probes.delete(cacheKey)
    throw error
  }
}

/**
 * Server only. Directory and command names must come from trusted configuration.
 * Only Moon writes native-applications.json. Re-read its selection on each lookup.
 * @param {string} id
 * @param {{directory: string, allowMoonRegistry?: boolean, commandNames?: string[], executable?: string}} options
 * @returns {Promise<NativeApplication | null>}
 */
export async function resolveApplication(id, { directory, allowMoonRegistry = true, commandNames = [], executable }) {
  if (typeof id !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(id) || !isAbsolute(directory))
    throw new TypeError("应用标识或插件数据目录无效。")
  const cacheKey = join(directory, id)
  const override = executable ?? process.env["MOON_APPLICATION_" + id.toUpperCase().replaceAll("-", "_")]
  try {
    if (override !== undefined) {
      return await checkedApplication(cacheKey, id, override, null, "standalone")
    }
    for (const candidate of findAllInPath(commandNames)) {
      try {
        return await checkedApplication(cacheKey, id, candidate, null, "path")
      } catch {
        // A matching filename alone does not identify a compatible application.
      }
    }
    const app = allowMoonRegistry !== false && await registered(directory, id)
    if (!app) return null
    // A valid selection can outlive the installed build.
    return checkedApplication(cacheKey, id, app.executable, app.buildId, "moon").catch(() => null)
  } catch (cause) {
    throw Object.assign(new Error("无法读取独立应用，请检查指定的入口或 Moon 应用清单。", { cause }),
      { code: "application_unavailable", applicationId: id })
  }
}
