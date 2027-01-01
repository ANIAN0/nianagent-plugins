import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { gzipSync } from "node:zlib"
import { agentTools } from "./agent-tools.mjs"
import manifest from "./package.json" with { type: "json" }

export const { operations, piTools } = agentTools
export const assets = ["setup.exe", "decide.gz"]

export function prepareAssets() {
  const out = resolve(import.meta.dirname, "../../../.dev/artifacts/decide-" + manifest.version)
  mkdirSync(out, { recursive: true })
  function build(name, ...sources) {
    execFileSync("go", [
      "build", "-mod=readonly", "-buildvcs=false", "-trimpath",
      "-ldflags", "-s -w -X main.version=" + manifest.version, "-o", join(out, name), ...sources,
    ], {
      cwd: join(import.meta.dirname, "native"),
      windowsHide: true,
      stdio: "inherit",
      env: { ...process.env, CGO_ENABLED: "0", GOWORK: "off", GOOS: "windows", GOARCH: "amd64" },
    })
  }
  build("decide.exe", ".")
  build("setup.exe", "setup.go", "install.go")
  writeFileSync(join(out, "decide.gz"), gzipSync(readFileSync(join(out, "decide.exe"))))
  return Object.fromEntries(assets.map(name => [name, join(out, name)]))
}
