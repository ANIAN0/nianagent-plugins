import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { agentTools } from "./agent-tools.mjs"
import { mediaCapabilityOperations } from "./resource-contract.mjs"
import manifest from "./package.json" with { type: "json" }

export const operations = {
  ...agentTools.operations,
  ...mediaCapabilityOperations,
}
export const { piTools } = agentTools
export const assets = ["media.exe", "media-desktop.exe"]

const root = resolve(import.meta.dirname, "../../..")
const source =
  process.env.GITHUB_ACTIONS === "true"
    ? join(root, ".dev/media-library")
    : resolve(
        process.env.MOON_MEDIA_LIBRARY_SOURCE || join(root, "../media-library")
      )

function sourceDigest() {
  function files(dir) {
    return readdirSync(join(source, dir), { withFileTypes: true }).flatMap(
      (item) => {
        const path = dir + "/" + item.name
        if (item.isDirectory()) return files(path)
        if (!item.isFile())
          throw new Error("媒体库构建输入必须为普通文件：" + path)
        return [path]
      }
    )
  }
  const digest = createHash("sha256")
  for (const file of [
    "go.mod",
    "go.sum",
    ...files("cmd"),
    ...files("internal"),
  ].sort()) {
    const bytes = readFileSync(join(source, file))
    const content = /\.(go|mod|sum)$/.test(file)
      ? bytes.toString().replaceAll("\r\n", "\n")
      : bytes
    digest.update(
      file + "\0" + createHash("sha256").update(content).digest("hex") + "\n"
    )
  }
  return digest.digest("hex")
}

export function prepareAssets() {
  if (process.platform !== "win32" || process.arch !== "x64")
    throw new Error("请在 Windows x64 上构建媒体库插件。")
  const digest = sourceDigest()
  const expected = readFileSync(
    join(import.meta.dirname, "source.sha256"),
    "ascii"
  ).trim()
  const pinned = readFileSync(
    join(import.meta.dirname, "source.commit"),
    "ascii"
  ).trim()
  const release =
    process.env.GITHUB_ACTIONS === "true" ||
    process.env.GITHUB_REF_NAME?.startsWith("catalog-v")
  let commit = ""
  try {
    commit = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: source,
      windowsHide: true,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
  } catch {}
  if (release && (!/^[a-f0-9]{40}$/.test(pinned) || pinned !== commit))
    throw new Error("媒体库源码提交与锁定提交不一致")
  if (digest !== expected) {
    const message = "媒体库源码与 source.sha256 不符，当前摘要为 " + digest
    if (release) throw new Error(message)
    console.warn(message + "，本地开发使用当前源码。")
  }
  const output = join(root, ".dev/media-library-native", digest)
  mkdirSync(output, { recursive: true })
  const paths = {}
  const version =
    digest === expected
      ? manifest.version
      : manifest.version + "-local." + digest.slice(0, 12)
  const revision = digest === expected ? pinned : "local-" + digest
  for (const name of assets) {
    const desktop = name === "media-desktop.exe"
    const flags =
      (desktop ? "-H=windowsgui " : "") +
      "-X github.com/ANIAN0/media-library/internal/core.AppVersion=" +
      version +
      " -X github.com/ANIAN0/media-library/internal/core.Commit=" +
      revision
    paths[name] = join(output, name)
    execFileSync(
      "go",
      [
        "build",
        "-mod=readonly",
        "-buildvcs=false",
        "-trimpath",
        "-ldflags",
        flags,
        "-o",
        paths[name],
        "./cmd/" + name.slice(0, -4),
      ],
      {
        cwd: source,
        windowsHide: true,
        stdio: "inherit",
        env: {
          ...process.env,
          GOWORK: "off",
          GOOS: "windows",
          GOARCH: "amd64",
        },
      }
    )
  }
  return paths
}
