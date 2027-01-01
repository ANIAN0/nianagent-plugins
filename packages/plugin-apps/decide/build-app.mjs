import { execFileSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { agentTools } from "./agent-tools.mjs"
import manifest from "./package.json" with { type: "json" }

export const { operations, piTools } = agentTools
export const assets = ["decide.exe"]

export function prepareAssets() {
  const out = resolve(import.meta.dirname, "../../../.dev/artifacts/decide-" + manifest.version)
  mkdirSync(out, { recursive: true })
  const binary = join(out, "decide.exe")
  execFileSync("go", [
    "build", "-mod=readonly", "-buildvcs=false", "-trimpath",
    "-ldflags", "-s -w -X main.version=" + manifest.version, "-o", binary, ".",
  ], {
    cwd: join(import.meta.dirname, "native"),
    windowsHide: true,
    stdio: "inherit",
    env: { ...process.env, CGO_ENABLED: "0", GOWORK: "off", GOOS: "windows", GOARCH: "amd64" },
  })
  return { "decide.exe": binary }
}
