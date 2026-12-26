import { mediaAssetToResourceRef } from "@moon/workbench-shared/media-ref.mjs"
import { createHash } from "node:crypto"
import { readFile, mkdir, realpath } from "node:fs/promises"
import { join, resolve, relative, isAbsolute, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { NativeApplication } from "../applications"
import { discoverMediaProvider, type MediaCliAsset } from "../ecosystem-media"
import { mediaBatch, runMediaCli } from "@moon/workbench-shared/media-cli.mjs"
import { isResourceUsableStatus } from "@moon/workbench-shared/resource-ref.mjs"
import { businessSettings } from "../workbench-modules"

export class Problem extends Error {
  constructor(
    message: string,
    public status = 400
  ) {
    super(message)
  }
}
export type Settings = {
  directory: string
  media: NativeApplication | null
  discoveryError?: string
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
export type Asset = MediaCliAsset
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
  let media: NativeApplication | null = null
  let discoveryError: string | undefined
  try {
    media = await discoverMediaProvider(app.configuration?.mediaExePath || undefined, local.exe)
  } catch (error) {
    // Keep local-only edits available. Surface configuration errors on media access.
    if (!(error instanceof Error) || !("code" in error) || error.code !== "application_unavailable")
      throw error
    discoveryError = error.message
  }
  return {
    directory,
    media,
    discoveryError,
    library:
      app.configuration?.mediaLibraryId ||
      local.library ||
      app.configuration?.managedLibraryId ||
      local.managed ||
      "",
    managedScope: app.configuration?.mediaScope || local.managedScope || "",
  }
}
export function mediaApplication(s: Settings) {
  if (!s.media)
    throw new Problem(s.discoveryError || (s.library
      ? "已指定托管库，请配置媒体库程序后重试"
      : "未配置本地媒体库，可使用本地上传"), 424)
  return s.media
}
export async function mediaVersion(s: Settings, signal?: AbortSignal) {
  signal?.throwIfAborted()
  return mediaApplication(s)
}
export async function cli<T>(
  s: Settings,
  args: string[],
  input?: unknown,
  signal?: AbortSignal
): Promise<T> {
  return runMediaCli(mediaApplication(s), args, input, signal)
}
export function usable(a: Asset) {
  return isResourceUsableStatus(a.status)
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
  refs: Ref[],
  signal?: AbortSignal
): Promise<Asset[]> {
  if (!refs.length) return []
  return mediaBatch(mediaApplication(s), cmd, refs, { signal })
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
  const row = { ...a, ...(a.libraryId ? { resourceRef: mediaAssetToResourceRef(a) } : {}), id: key, mode: found ? asset(db, key).mode : mode }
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
    if (!a.libraryId || !s.media) throw e
    const current = check((await batch(s, "resolve", [ref(a)]))[0], a.kind)
    if (current.sha256 !== a.sha256 || current.libraryId !== a.libraryId)
      throw new Problem("素材发生变化，请重新核对", 409)
    return original(register(db, current, a.mode, a.id))
  }
}
export { cleanLocal, rollbackFiles, upload, uploadMany } from "./media-staging"
