import { spawn } from "node:child_process"
import { lstat, stat } from "node:fs/promises"
import { dirname, isAbsolute, resolve } from "node:path"

export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    path?: unknown
  } | null
  const raw = typeof body?.path === "string" ? body.path.trim() : ""
  if (!raw || !isAbsolute(raw)) {
    return Response.json(
      { error: "请提供有效的本地绝对路径。" },
      { status: 400 }
    )
  }

  const target = resolve(raw)
  let dir = target
  try {
    const info = await stat(target).catch(() => lstat(target))
    if (!info.isDirectory()) {
      dir = dirname(target)
    }
  } catch {
    const parent = dirname(target)
    try {
      const parentInfo = await stat(parent)
      if (!parentInfo.isDirectory()) {
        return Response.json(
          { error: "目标路径不存在或无法访问。" },
          { status: 404 }
        )
      }
      dir = parent
    } catch {
      return Response.json(
        { error: "目标路径不存在或无法访问。" },
        { status: 404 }
      )
    }
  }

  try {
    const command = process.platform === "win32"
      ? "explorer.exe"
      : process.platform === "darwin" ? "open" : "xdg-open"
    const child = spawn(command, [dir], { detached: true, stdio: "ignore" })
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject)
      child.once("spawn", resolve)
    })
    child.unref()
    return Response.json({ value: { opened: dir } })
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "无法打开系统文件管理器。",
      },
      { status: 500 }
    )
  }
}
