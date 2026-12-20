import { getSkillsRuntime } from "@/server/skills-runtime"
import { resolve } from "node:path"
import { execFile } from "node:child_process"
import { promisify } from "node:util"

export const dynamic = "force-dynamic"

const run = promisify(execFile)

async function pickOnWindows(
  kind: "folder" | "archive"
): Promise<string | null> {
  const script =
    kind === "folder"
      ? [
          "Add-Type -AssemblyName System.Windows.Forms",
          "$owner = New-Object System.Windows.Forms.Form",
          "$owner.TopMost = $true",
          "$owner.StartPosition = 'CenterScreen'",
          "$owner.Width = 1; $owner.Height = 1; $owner.ShowInTaskbar = $false",
          "$d = New-Object System.Windows.Forms.FolderBrowserDialog",
          "$d.Description = '选择 Skill 本地目录'",
          "$d.ShowNewFolderButton = $false",
          "if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }",
          "$owner.Dispose()",
        ].join("; ")
      : [
          "Add-Type -AssemblyName System.Windows.Forms",
          "$owner = New-Object System.Windows.Forms.Form",
          "$owner.TopMost = $true",
          "$owner.StartPosition = 'CenterScreen'",
          "$owner.Width = 1; $owner.Height = 1; $owner.ShowInTaskbar = $false",
          "$d = New-Object System.Windows.Forms.OpenFileDialog",
          "$d.Title = '选择 Skill 归档文件 (.zip / .skill)'",
          "$d.Filter = 'Skill Archive (*.skill;*.zip)|*.skill;*.zip|All Files (*.*)|*.*'",
          "if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.FileName) }",
          "$owner.Dispose()",
        ].join("; ")

  const { stdout } = await run(
    "powershell.exe",
    [
      "-NoProfile",
      "-STA",
      "-Command",
      "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " + script,
    ],
    { windowsHide: false, timeout: 60000 }
  )
  const picked = stdout.trim()
  return picked || null
}

async function pickOnMac(kind: "folder" | "archive"): Promise<string | null> {
  const expr =
    kind === "folder"
      ? 'POSIX path of (choose folder with prompt "选择 Skill 本地目录")'
      : 'POSIX path of (choose file with prompt "选择 Skill 归档文件" of type {"zip", "skill"})'
  try {
    const { stdout } = await run("osascript", ["-e", expr], { timeout: 60000 })
    const picked = stdout.trim()
    return picked || null
  } catch {
    return null
  }
}

async function pickOnLinux(kind: "folder" | "archive"): Promise<string | null> {
  const args =
    kind === "folder"
      ? ["--file-selection", "--directory", "--title=选择 Skill 本地目录"]
      : [
          "--file-selection",
          "--title=选择 Skill 归档文件",
          "--file-filter=Skill Archive | *.zip *.skill",
        ]
  try {
    const { stdout } = await run("zenity", args, { timeout: 60000 })
    const picked = stdout.trim()
    return picked || null
  } catch {
    return null
  }
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    kind?: unknown
  } | null
  const kind = body?.kind === "archive" ? "archive" : "folder"

  try {
    let picked: string | null = null
    if (process.platform === "win32") picked = await pickOnWindows(kind)
    else if (process.platform === "darwin") picked = await pickOnMac(kind)
    else picked = await pickOnLinux(kind)

    if (picked) {
      const recent = (await getSkillsRuntime()).picked
      for (const [path, until] of recent)
        if (until < Date.now()) recent.delete(path)
      recent.set(resolve(picked), Date.now() + 30 * 60_000)
    }
    return Response.json({ value: { path: picked } })
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "无法打开系统选择对话框。",
      },
      { status: 500 }
    )
  }
}
