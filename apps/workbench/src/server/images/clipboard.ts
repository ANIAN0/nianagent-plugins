import { execFile } from "node:child_process"
import { copyFile, mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises"
import { basename, extname, join } from "node:path"
import { Problem } from "./media"

export type StageItem = {
  path: string
  name: string
}

function safeName(raw: string, fallbackExt: string, index: number) {
  const prefix = String(index + 1).padStart(2, "0")
  const cleaned = basename(raw || "")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .trim()
  const base = cleaned || `image${fallbackExt || ".jpg"}`
  return `${prefix}_${base}`
}

async function stageOrderedFiles(stageDir: string, items: StageItem[]) {
  await mkdir(stageDir, { recursive: true })
  // Keep earlier clipboard batches usable for delayed pastes.
  const cutoff = Date.now() - 24 * 60 * 60 * 1000
  for (const entry of await readdir(stageDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^batch-[a-zA-Z0-9]{6}$/.test(entry.name)) continue
    const path = join(stageDir, entry.name)
    const info = await stat(path).catch(() => null)
    if (info && info.mtimeMs < cutoff)
      await rm(path, { recursive: true, force: true }).catch(() => {})
  }
  const batch = await mkdtemp(join(stageDir, "batch-"))
  const staged: string[] = []
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const target = join(batch, safeName(item.name, extname(item.path), i))
    await copyFile(item.path, target)
    staged.push(target)
  }
  return staged
}

function runClipboard(files: string[], signal?: AbortSignal) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Windows.Forms",
    "$raw = [Console]::In.ReadToEnd()",
    "$list = ConvertFrom-Json $raw",
    "$col = New-Object System.Collections.Specialized.StringCollection",
    "foreach ($p in $list) { [void]$col.Add([string]$p) }",
    "[System.Windows.Forms.Clipboard]::SetFileDropList($col)",
  ].join("\n")
  return new Promise<void>((resolve, reject) => {
    const child = execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-STA", "-Command", script],
      { windowsHide: true, timeout: 15000, signal },
      (err) => {
        if (err) reject(err)
        else resolve()
      }
    )
    child.stdin?.on("error", reject)
    // ASCII JSON avoids the console code page and command-line size limits.
    child.stdin?.end(JSON.stringify(files).replace(/[^\x20-\x7e]/g, (ch) =>
      "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0")
    ))
  })
}

export async function copyFilesToClipboard(
  baseDir: string,
  items: StageItem[],
  signal?: AbortSignal
) {
  if (!items.length) throw new Problem("没有可复制的参考图", 400)
  if (process.platform !== "win32") throw new Problem("当前系统请使用 ZIP 导出", 501)
  const staged = await stageOrderedFiles(join(baseDir, "clipboard-stage"), items)
  try {
    await runClipboard(staged, signal)
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Problem("写入系统剪贴板失败，请重试或使用 ZIP 导出", 500)
  }
  return {
    count: staged.length,
    files: staged.map((p) => basename(p)),
  }
}
