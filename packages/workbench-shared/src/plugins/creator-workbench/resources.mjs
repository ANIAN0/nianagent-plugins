import { createHash } from "node:crypto"
import { lstat, realpath, readFile } from "node:fs/promises"
import { join, extname } from "node:path"
export const mime = {
  ".css": "text/css",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
}
export const hash = (data) => createHash("sha256").update(data).digest("hex")
export const manifest = ".creator-export.json"
export function resourceType(name) {
  return name === "index.html"
    ? "text/html; charset=utf-8"
    : mime[extname(name).toLowerCase()]
}
export async function identity(dir) {
  const info = await lstat(dir, { bigint: true })
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (await realpath(dir)) !== dir
  )
    throw new Error("目录已变化，请重新定位。")
  return [info.dev, info.ino, info.birthtimeNs].join(":")
}
export async function resource(dir, name) {
  let path = dir
  const type = resourceType(name)
  if (!type) throw new Error("不支持的资源：" + name)
  for (const part of name.split("/")) {
    if (
      !part ||
      part.startsWith(".") ||
      /[\\:*?"<>|\x00-\x1f]|[. ]$/.test(part)
    )
      throw new Error("无效资源路径。")
    path = join(path, part)
    if ((await lstat(path)).isSymbolicLink())
      throw new Error("不支持资源链接。")
  }
  const info = await lstat(path)
  if (!info.isFile() || info.nlink !== 1 || (await realpath(path)) !== path)
    throw new Error("资源不是独立文件。")
  if (info.size > 64 * 1024 * 1024) throw new Error("资源超过 64 MiB：" + name)
  return { body: await readFile(path), type }
}
export function validBatch(items) {
  return (
    Array.isArray(items) &&
    items.length > 0 &&
    items.every(
      (it, i) =>
        it?.name === String(i + 1).padStart(2, "0") + ".png" &&
        /^[a-f0-9]{64}$/.test(it.sha256)
    )
  )
}
