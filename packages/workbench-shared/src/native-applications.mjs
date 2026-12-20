import { execFile } from "node:child_process"
import { readFile, stat } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import { promisify } from "node:util"

const run = promisify(execFile)
/**
 * @typedef {Readonly<{
 *   id: string, executable: string, source: "standalone" | "moon",
 *   buildId: string | null, version: string, protocolVersion: number,
 *   capabilities: readonly string[]
 * }>} NativeApplication
 */
/** @type {Map<string, {key: string, value: Promise<NativeApplication>}>} */
const probes = new Map()

async function registered(directory, id) {
  let text
  try {
    text = await readFile(join(directory, "native-applications.json"), "utf8")
  } catch (error) {
    if (error.code === "ENOENT") return
    throw error
  }
  const data = JSON.parse(text)
  if (data?.schemaVersion !== 1 || !data.applications || typeof data.applications !== "object")
    throw new Error("独立应用目录格式不兼容。")
  if (!Object.hasOwn(data.applications, id)) return
  const app = data.applications[id]
  if (typeof app?.buildId !== "string" || !app.buildId || typeof app.executable !== "string")
    throw new Error("独立应用登记信息不完整。")
  return app
}

/**
 * @param {string} id
 * @param {string} executable
 * @param {string | null} buildId
 * @param {"standalone" | "moon"} source
 * @returns {Promise<NativeApplication>}
 */
async function probe(id, executable, buildId, source) {
  const { stdout } = await run(executable, ["version", "--json"], {
    windowsHide: true, timeout: 5000, maxBuffer: 65536, encoding: "utf8",
  })
  const reply = JSON.parse(stdout)
  const info = reply?.data
  if (reply?.ok !== true || reply.command !== "version" || reply.schemaVersion !== 1 ||
      typeof info?.appVersion !== "string" || !Number.isSafeInteger(info.protocolVersion) ||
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

// Server only. Callers supply a trusted data directory, never a request path.
// Re-read the host selection on each call. Only the version probe is shared.
/**
 * @param {string} id
 * @param {{directory: string, managed?: boolean}} options
 * @returns {Promise<NativeApplication | null>}
 */
export async function resolveApplication(id, { directory, managed = false }) {
  if (typeof id !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(id) || !isAbsolute(directory))
    throw new TypeError("应用标识或插件数据目录无效。")
  const cacheKey = join(directory, id)
  const override = !managed && process.env["MOON_APPLICATION_" + id.toUpperCase().replaceAll("-", "_")]
  try {
    const app = override ? { executable: override, buildId: null } : await registered(directory, id)
    if (!app) {
      probes.delete(cacheKey)
      return null
    }
    const { executable, buildId } = app
    if (!isAbsolute(executable) || (process.platform === "win32" &&
        !/^[a-z]:[\\/].*\.exe$/i.test(executable))) throw new Error("独立应用必须使用本机绝对路径。")
    const file = await stat(executable)
    if (!file.isFile()) throw new Error("独立应用入口不是普通文件。")
    const key = JSON.stringify([executable, buildId, file.size, file.mtimeMs, file.ino])
    let entry = probes.get(cacheKey)
    if (entry?.key !== key) {
      entry = { key, value: probe(id, executable, buildId, override ? "standalone" : "moon") }
      probes.set(cacheKey, entry)
    }
    return await entry.value
  } catch (cause) {
    probes.delete(cacheKey)
    throw Object.assign(new Error("无法读取独立应用，请检查安装或版本。", { cause }),
      { code: "application_unavailable", applicationId: id })
  }
}
