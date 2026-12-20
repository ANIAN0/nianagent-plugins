import { management } from "@/server/skill-management/management.mjs"
import { openSystemPath } from "@/server/open-system-path"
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
  try {
    if (!(await management.canOpen(target, request.signal)))
      return Response.json(
        { error: "目录已不在技能库或项目安装清单中，请刷新后重试。" },
        { status: 409 }
      )
  } catch {
    return Response.json(
      { error: "无法核对目录，请刷新后重试。" },
      { status: 503 }
    )
  }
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
    await openSystemPath(dir)
    return Response.json({ value: { opened: dir, fallback: dir !== target } })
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
