import { resolveWorkbenchDataRoot } from "@moon/workbench-shared/data-root.mjs"
import { registerDevelopment } from "./src/server/development-registration.mjs"
import { randomBytes } from "node:crypto"
import { rmSync } from "node:fs"
import { resolve } from "node:path"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const args = process.argv.slice(2)
process.env.MOON_DATA_DIR = resolveWorkbenchDataRoot({
  repoRoot: resolve(import.meta.dirname, "../.."),
})
const port = process.env.PORT || process.env.MOON_WORKBENCH_PORT || process.env.MOON_NOTES_PORT || "19831"
process.env.MOON_WORKBENCH_PORT = port

// Only the local Moon process needs this key. Standalone startup does not depend on it.
const managedId = process.env.MOON_MANAGED_DEV_ID
const identity = /^workbench-dev-[a-f0-9]{32}$/.test(managedId ?? "")
  ? managedId
  : `workbench-dev-${randomBytes(16).toString("hex")}`
const token = randomBytes(32).toString("base64url")
// For managed starts Moon waits for this file before probing /api/health.
// Next binds its port before initialization, so let instrumentation publish it.
if (identity !== managedId) {
  try {
    const registration = await registerDevelopment(identity, token)
    process.once("exit", () => {
      try { rmSync(registration, { force: true }) } catch { /* Process is exiting. */ }
    })
  } catch {
    console.warn("无法登记本机工作台实例，仍可独立使用。")
  }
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
