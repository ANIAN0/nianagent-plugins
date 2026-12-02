import { spawnSync } from "node:child_process"
import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { resolve } from "node:path"

const root = resolve(import.meta.dirname, "..")
const pin = JSON.parse(await readFile(resolve(root, "moon-sdk.json"), "utf8"))
const versionPattern = /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/
if (!versionPattern.test(pin.version) || pin.asset !== `moon-plugin-sdk-${pin.version}.tgz` ||
  pin.tag !== `sdk-v${pin.version}` || !/^[\w.-]+\/[\w.-]+$/.test(pin.repository)) {
  throw new Error("Moon SDK 版本锁无效。")
}
const directory = resolve(root, ".moon-sdk")
const archive = resolve(directory, pin.asset)
await mkdir(directory, { recursive: true })
const found = await stat(archive).catch((error) => {
  if (error.code !== "ENOENT") throw error
  return null
})
if (!found) {
  const url = `https://github.com/${pin.repository}/releases/download/${pin.tag}/${pin.asset}`
  const response = await fetch(url, {
    signal: AbortSignal.timeout(15000),
  }).catch(() => null)
  if (response?.ok) {
    await writeFile(archive, Buffer.from(await response.arrayBuffer()), { flag: "wx" })
  } else {
    const result = spawnSync("gh", ["release", "download", pin.tag, "--repo", pin.repository, "--pattern", pin.asset, "--dir", directory], {
      cwd: root, stdio: "inherit",
    })
    if (result.error) throw result.error
    if (result.status !== 0) process.exit(result.status ?? 1)
  }
}
const listed = spawnSync("tar", ["-xOf", archive, "package/package.json"], { encoding: "utf8" })
if (listed.status !== 0) throw new Error("无法读取已下载的 SDK 包声明。")
const metadata = JSON.parse(listed.stdout)
if (metadata.name !== "@moon/plugin-sdk" || metadata.version !== pin.version)
  throw new Error("SDK 产物身份与版本锁不符。")
console.log(`Moon SDK ${pin.version} · ${pin.repository}@${pin.tag}`)
