import { realpath, stat } from "node:fs/promises"
import { extname, resolve } from "node:path"
import { openSystemPath } from "@/server/open-system-path"

const allowedFiles = new Set(
  (
    "pdf txt md csv tsv json log doc docx xls xlsx ppt pptx odt ods odp rtf " +
    "png jpg jpeg webp gif bmp tif tiff heic mp3 wav flac m4a ogg mp4 mov avi mkv webm " +
    "dwg dxf dgn dwf rvt ifc step stp stl"
  ).split(" ")
)

function localAbsolute(path: string) {
  if (/[\x00-\x1f\x7f]/.test(path) || /^[\\/]{2}/.test(path)) return false
  if (process.platform !== "win32") return path.startsWith("/")
  return /^[a-z]:[\\/]/i.test(path) && !/[:*?"<>|]/.test(path.slice(2))
}

export async function POST(request: Request) {
  const fail = (status: number, error: string) =>
    Response.json({ error }, { status })
  if (
    request.headers.get("origin") !== "http://" + request.headers.get("host") ||
    request.headers.get("x-workbench-action") !== "open-path"
  ) {
    return fail(403, "仅允许从本机工作台打开。")
  }
  const body = await request.json().catch(() => null)
  if (
    typeof body?.path !== "string" ||
    body.path.length > 32767 ||
    !localAbsolute(body.path)
  ) {
    return fail(400, "请提供本机文件或目录的绝对路径。")
  }

  let target: string
  try {
    target = await realpath(resolve(body.path))
    if (!localAbsolute(target)) return fail(403, "不支持网络或设备路径。")
    const info = await stat(target)
    if (
      !info.isDirectory() &&
      (!info.isFile() ||
        !allowedFiles.has(extname(target).slice(1).toLowerCase()) ||
        (process.platform !== "win32" && (info.mode & 0o111) !== 0))
    ) {
      return fail(403, "不支持直接打开此类型的文件。")
    }
  } catch {
    return fail(404, "文件或目录不存在，或无权访问。")
  }
  try {
    await openSystemPath(target)
    return Response.json({ value: { opened: target } })
  } catch {
    return fail(500, "无法启动系统打开程序。")
  }
}
