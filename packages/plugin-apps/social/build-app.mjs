import { business } from "./business.mjs"
import { execFileSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { operations as socialOperations } from "./contract.mjs"

export const entry = "app-entry.mjs"

const exe = process.platform === "win32" ? "social.exe" : "social"
export const assets = [exe]

export function prepareAssets() {
  const native = join(import.meta.dirname, "native")
  const outDir = join(import.meta.dirname, "../../../.dev/social-native")
  mkdirSync(outDir, { recursive: true })
  const outExe = join(outDir, exe)
  execFileSync("go", ["build", "-trimpath", "-o", outExe, "./cmd/social"], {
    cwd: native,
    stdio: "inherit",
    windowsHide: true,
  })
  return { [exe]: outExe }
}

export const operations = { ...socialOperations, ...business.operations }
export const piTools = business.piTools
