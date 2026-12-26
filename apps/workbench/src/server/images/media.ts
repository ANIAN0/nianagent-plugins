import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { readFile, mkdir, realpath } from "node:fs/promises"
import { join, resolve, relative, isAbsolute, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { resolveApplication } from "../applications"
import { businessSettings } from "../workbench-modules"

export class Problem extends Error {
  constructor(
    message: string,
    public status = 400
  ) {
    super(message)
  }
}
type MediaVersion = { protocolVersion: number; capabilities: readonly string[] }
export type Settings = {
  directory: string
  exe: string
  version?: Promise<MediaVersion>
  unavailable?: boolean
  library: string
  created?: Set<string>
  managedScope: string
}
export type Ref = {
  size?: number
  libraryId: string
  relPath: string
  version?: string
  fileRef?: string
  sha256?: string
}
export type Asset = Ref & {
  mediaId?: string
  path: string
  status: string
  mime: string
  name: string
  kind: string
  width?: number
  height?: number
  error?: { message: string }
  candidates?: string[]
}
export type Stored = Asset & { id: string; mode: "external" | "managed" }
export const digest = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex")
export async function settings(): Promise<Settings> {
  const app = await businessSettings("image-workbench")
  const directory = resolve(
    app.managed
      ? app.directory
      : process.env.MOON_IMAGES_DATA_DIR || app.directory
  )
  await mkdir(directory, { recursive: true })
  const local = await readFile(join(directory, "media.json"), "utf8")
    .then((text): Record<string, string> => JSON.parse(text))
    .catch((e) => {
      if (e.code === "ENOENT") return {} as Record<string, string>
      throw e
    })
  // Pin the selected binary for this HTTP operation, including all of its batches.
  const override = process.env.MOON_MEDIA_EXE || app.configuration?.mediaExePath
  let unavailable = false
  const discovered = override
    ? null
    : await resolveApplication("media-library").catch(() => {
        unavailable = true
        return null
      })
  return {
    directory,
    exe: override || discovered?.executable || local.exe || "",
    version: discovered ? Promise.resolve(discovered) : undefined,
    unavailable,
    library:
      app.configuration?.mediaLibraryId ||
      local.library ||
      app.configuration?.managedLibraryId ||
      local.managed ||
      "",
    managedScope: app.configuration?.mediaScope || local.managedScope || "",
  }
}
export async function mediaVersion(s: Settings, signal?: AbortSignal) {
  const v = await (s.version ??= cli<MediaVersion>(
    s,
    ["version"],
    undefined,
    signal
  ))
  if (v.protocolVersion !== 1 || !Array.isArray(v.capabilities))
    throw new Problem("媒体库协议不兼容，请更新应用", 424)
  return v
}
export async function cli<T>(
  s: Settings,
  args: string[],
  input?: unknown,
  signal?: AbortSignal
): Promise<T> {
  if (!s.exe || !isAbsolute(s.exe))
    throw new Problem(
      s.unavailable
        ? "无法连接已登记的媒体库，请检查安装或版本"
        : s.library
          ? "已指定托管库，请配置媒体库程序后重试"
          : "未配置本地媒体库，可使用本地上传",
      424
    )
  signal?.throwIfAborted()
  if (args[0] !== "version") {
    const v = await mediaVersion(s, signal)
    if (args[0] !== "library" && !v.capabilities.includes(args[0]))
      throw new Problem("当前媒体库不支持 " + args[0] + "，请更新应用", 424)
  }
  const nativePick = args[0] === "pick" && process.platform === "win32"
  signal?.throwIfAborted()
  return new Promise<T>((ok, fail) => {
    const child = execFile(
      s.exe,
      [
        args[0],
        ...(args[0] === "library"
          ? [args[1], "--json", ...args.slice(2)]
          : ["--json", ...args.slice(1)]),
        ...(input ? ["--stdin"] : []),
      ],
      {
        windowsHide: true,
        signal: nativePick ? undefined : signal,
        timeout:
          args[0] === "version"
            ? 5000
            : args[0] === "pick"
              ? 0
              : args[0] === "locate" || args[0] === "resolve"
                ? 600000
                : 120000,
        maxBuffer: 16 * 1024 * 1024,
        encoding: "utf8",
      },
      (err, out) => {
        try {
          const result = JSON.parse(out)
          if (
            !err &&
            result.schemaVersion === 1 &&
            result.command ===
              (args[0] === "library" ? "library " + args[1] : args[0]) &&
            result.ok
          )
            return ok(result.data)
          fail(
            new Problem(
              result.error?.message || "媒体库协议不兼容",
              result.error?.retryable ? 503 : 502
            )
          )
        } catch {
          fail(new Problem("无法访问媒体库，请检查程序版本和连接", 424))
        }
      }
    )
    // Each pick launches a dedicated --pick desktop child. Never target the shared browser by image name.
    if (nativePick && signal) {
      const cancel = () => {
        if (!child.pid || child.exitCode !== null || child.signalCode !== null)
          return
        execFile(
          join(
            process.env.SystemRoot || "C:\\Windows",
            "System32",
            "taskkill.exe"
          ),
          ["/PID", String(child.pid), "/T", "/F"],
          { windowsHide: true },
          (err) => {
            if (err && child.exitCode === null) child.kill()
          }
        )
      }
      signal.addEventListener("abort", cancel, { once: true })
      child.once("exit", () => signal.removeEventListener("abort", cancel))
      if (signal.aborted) cancel()
    }
    child.stdin?.on("error", () => {})
    child.stdin?.end(input ? JSON.stringify(input) : undefined)
  })
}
export function usable(a: Asset) {
  return a.status === "available" || a.status === "moved"
}
export const states: Record<string, string> = {
  missing: "原件缺失",
  ambiguous: "有多个候选或文件身份已变化",
  modified: "原件已修改",
  offline: "媒体库离线",
  error: "读取失败",
}
export function check(a: Asset, kind = "image") {
  if (!a || !usable(a))
    throw new Problem(states[a?.status] || "无法读取原件", 409)
  if (a.kind !== kind || !a.sha256 || !a.fileRef || !a.path)
    throw new Problem(kind === "video" ? "请选择视频" : "请选择静态图片")
  return a
}
export async function batch(
  s: Settings,
  cmd: "resolve" | "thumbnail" | "locate",
  refs: Ref[]
) {
  const rows: Asset[] = []
  for (let i = 0; i < refs.length; i += 128) {
    const items = refs.slice(i, i + 128)
    const res = await cli<{ items: Asset[] }>(s, [cmd], {
      items,
      ...(cmd === "thumbnail" ? { maxEdge: 480 } : {}),
    })
    if (res.items.length !== items.length)
      throw new Problem("媒体库返回数量不符", 502)
    rows.push(...res.items)
  }
  return rows
}
export function asset(db: DatabaseSync, id: string): Stored {
  const r = db.prepare("SELECT data FROM media_assets WHERE id=?").get(id)
  if (!r) throw new Problem("素材不存在", 404)
  return JSON.parse(String(r.data))
}
export function register(
  db: DatabaseSync,
  a: Asset,
  mode: Stored["mode"] = "external",
  id?: string
): Stored {
  const found = db
    .prepare(
      "SELECT id FROM media_assets WHERE library=? AND token=? AND checksum=?"
    )
    .get(a.libraryId, a.fileRef || a.path, a.sha256!)
  const token = a.fileRef || a.path
  const previous = db
    .prepare("SELECT library FROM media_assets WHERE id=?")
    .get(a.sha256!)
  const key =
    id ||
    String(
      found?.id ||
        (a.libraryId || previous
          ? digest(Buffer.from(JSON.stringify([a.libraryId, token, a.sha256])))
          : a.sha256)
    )
  if (id) {
    const existing = db
      .prepare("SELECT checksum,library FROM media_assets WHERE id=?")
      .get(id)
    if (
      existing &&
      (existing.checksum !== a.sha256 ||
        (existing.library && existing.library !== a.libraryId))
    )
      throw new Problem("原件身份发生变化，请重新选择", 409)
  }
  if (found && id && found.id !== id)
    throw new Problem("该文件已有关联，请重新选择原件", 409)
  const row = { ...a, id: key, mode: found ? asset(db, key).mode : mode }
  db.prepare(
    "INSERT INTO media_assets(id,library,token,checksum,data) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET library=excluded.library,token=excluded.token,checksum=excluded.checksum,data=excluded.data"
  ).run(key, a.libraryId, a.fileRef || a.path, a.sha256!, JSON.stringify(row))
  return row
}
export function ref(a: Stored): Ref {
  return {
    libraryId: a.libraryId,
    fileRef: a.fileRef,
    relPath: a.relPath,
    sha256: a.sha256,
  }
}
export async function original(a: Stored) {
  const bytes = await readFile(a.path).catch(() => {
    throw new Problem("文件离线或已移动，请重新定位", 409)
  })
  if (digest(bytes) !== a.sha256)
    throw new Problem("原件内容已变化，请检查素材", 409)
  return bytes
}
export function publicRef(a: Ref) {
  return {
    libraryId: a.libraryId,
    relPath: a.relPath,
    version: a.version,
    fileRef: a.fileRef,
    sha256: a.sha256,
  }
}
export async function libraries(s: Settings) {
  return (
    (
      await cli<{
        libraries: { id: string; name: string; rootPath: string }[]
      }>(s, ["library", "list"])
    ).libraries || []
  )
}
export async function openMedia(s: Settings, a: Asset) {
  const lib = (await libraries(s)).find((l) => l.id === a.libraryId)
  if (!lib) throw new Problem("媒体库未登记", 404)
  const path = relative(await realpath(lib.rootPath), await realpath(a.path))
  if (path.startsWith(".." + sep) || isAbsolute(path))
    throw new Problem("文件已移出媒体库")
  return cli(s, ["open", lib.rootPath, "--select", a.relPath])
}

export async function resolvedOriginal(
  db: DatabaseSync,
  s: Settings,
  a: Stored
) {
  try {
    return await original(a)
  } catch (e) {
    if (!a.libraryId || !s.exe) throw e
    const current = check((await batch(s, "resolve", [ref(a)]))[0], a.kind)
    if (current.sha256 !== a.sha256 || current.libraryId !== a.libraryId)
      throw new Problem("素材发生变化，请重新核对", 409)
    return original(register(db, current, a.mode, a.id))
  }
}
export { cleanLocal, rollbackFiles, upload, uploadMany } from "./media-staging"
