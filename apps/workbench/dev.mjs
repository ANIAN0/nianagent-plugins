import { randomBytes } from "node:crypto"
import { existsSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const args = process.argv.slice(2)
const sibling = resolve(import.meta.dirname, "../../../nianagent/.dev/moon")
const base = process.env.MOON_REPO_ROOT
  ? resolve(process.env.MOON_REPO_ROOT, ".dev/moon")
  : existsSync(join(sibling, "bootstrap.json"))
    ? sibling
    : resolve(import.meta.dirname, "../../.dev/moon")
let dataRoot = process.env.MOON_DATA_DIR
if (!dataRoot) {
  try {
    const bootstrap = JSON.parse(
      await readFile(join(base, "bootstrap.json"), "utf8")
    )
    dataRoot = resolve(base, bootstrap.dataRoot)
  } catch (error) {
    if (error.code !== "ENOENT") throw error
    dataRoot = join(base, "data")
  }
}
process.env.MOON_DATA_DIR = resolve(dataRoot)
const port = process.env.PORT || process.env.MOON_WORKBENCH_PORT || process.env.MOON_NOTES_PORT || "19831"
process.env.MOON_WORKBENCH_PORT = port

// Only the local Moon process needs this key. Standalone startup does not depend on it.
const managedId = process.env.MOON_MANAGED_DEV_ID
const identity = /^workbench-dev-[a-f0-9]{32}$/.test(managedId ?? "")
  ? managedId
  : `workbench-dev-${randomBytes(16).toString("hex")}`
const token = randomBytes(32).toString("base64url")
const directory = join(homedir(), ".moon", "workbench-dev")
const registration = join(directory, `${identity}.key`)
try {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await writeFile(registration, token, { flag: "wx", mode: 0o600 })
  process.once("exit", () => {
    try { rmSync(registration, { force: true }) } catch { /* Process is exiting. */ }
  })
} catch {
  console.warn("无法登记本机工作台实例，仍可独立使用。")
}
process.env.MOON_WORKBENCH_DEV_ID = identity
process.env.MOON_WORKBENCH_LINK_TOKEN = token
// Avoid Turbopack entry restarts on Windows during local preview.
if (process.platform === "win32" && !args.some(arg => ["--turbo","--turbopack","--webpack"].includes(arg))) {
  args.push("--webpack")
}
const next = require.resolve("next/dist/bin/next")
process.argv = [
  process.execPath,
  next,
  "dev",
  "--hostname",
  "127.0.0.1",
  "--port",
  port,
  ...args,
]
require(next)
