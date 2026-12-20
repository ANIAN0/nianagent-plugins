import { createHash } from "node:crypto"
import { constants } from "node:fs"
import { access, readFile, realpath, stat } from "node:fs/promises"
import { delimiter, dirname, extname, isAbsolute, join } from "node:path"

const win = process.platform === "win32"
const programs = new Map([
  [".py", [win ? "python.exe" : "python3"]],
  ...[".js", ".mjs", ".cjs"].map(ext => [ext, [win ? "node.exe" : "node"]]),
  [".ps1", [win ? "powershell.exe" : "pwsh", "-NoProfile", "-NonInteractive", "-File"]],
  [".sh", ["sh"]],
])
const digest = data => createHash("sha256").update(data).digest("hex")

function failure(summary, code = "task_rejected") {
  return Object.assign(new Error(summary), {
    name: "MoonOperationError", issue: { code, summary, recovery: "none" },
  })
}

async function resolveProgram(name, signal) {
  const paths = isAbsolute(name) ? [name] : (process.env.PATH ?? "").split(delimiter)
    .map(dir => dir.replace(/^"|"$/g, "")).filter(isAbsolute)
    .map(dir => join(dir, win && !extname(name) ? name + ".exe" : name))
  for (const path of paths) {
    signal.throwIfAborted()
    try {
      await access(path, constants.X_OK)
      if ((await stat(path)).isFile()) return path
    } catch { /* Continue searching the configured PATH. */ }
  }
  throw failure("找不到可用的 " + name + "，请检查运行环境。")
}

async function inspect({ file, cwd, args = [] }, context, signal) {
  const pin = context.task?.filePin
  if (!pin || !isAbsolute(file) || (cwd && !isAbsolute(cwd)) ||
      [file, cwd ?? "", ...args].some(value => value.includes("\0")))
    throw failure("请使用绝对路径和有效的参数。")
  const ext = extname(file).toLowerCase()
  const batch = win && [".cmd", ".bat"].includes(ext)
  if (batch && (args.length || /[%"!&|<>^\r\n]/.test(file + pin.path)))
    throw failure("批处理仅支持固定安全路径且不能附带参数。")
  const command = batch
    ? [join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe"), "/d", "/s", "/c"]
    : programs.get(ext)
  if (!command) throw failure("不支持此脚本类型，请选择 Python、Node.js、PowerShell、Shell 或 Windows 批处理脚本。")
  const [name, ...prefix] = command
  const binary = await resolveProgram(name, signal)
  const directory = await realpath(cwd || dirname(file)).catch(() => null)
  if (!directory || !(await stat(directory).catch(() => null))?.isDirectory())
    throw failure("工作目录不存在或无法读取。")
  if (await realpath(file).catch(() => null) !== pin.path)
    throw failure("脚本实际路径已变化，请重新核对。")
  const info = await stat(binary)
  const fingerprint = digest(JSON.stringify([binary, await realpath(binary), info.size, info.mtimeMs, directory, prefix]))
  return { fingerprint, binary, directory, prefix, pin }
}

export function activate(host) {
  return {
    operations: {
      runFile: {
        async preflight(input, context, signal) {
          if (win && (!process.env.MOON_DESKTOP_EXECUTABLE || !process.env.MOON_DESKTOP_PID))
            throw failure("当前没有可用的 Windows 进程保护，请在 Moon 桌面端检查。")
          const { fingerprint, binary } = await inspect(input, context, signal)
          return { fingerprint, summary: "解释器 " + binary }
        },
        async execute(input, context, signal) {
          const { fingerprint, binary, directory, prefix, pin } = await inspect(input, context, signal)
          if (fingerprint !== context.task.fingerprint)
            throw failure("解释器或工作目录已变化，请重新确认。")
          const info = await stat(pin.path).catch(() => null)
          if (!info?.isFile() || info.size > 8 * 1024 * 1024)
            throw failure("脚本已变化或超过 8 MiB，请重新确认。")
          const file = await readFile(pin.path, { signal }).catch(() => null)
          if (!file || digest(file) !== pin.sha256)
            throw failure("脚本已变化或无法读取，请重新确认。")
          signal.throwIfAborted()
          let result
          try {
            result = await host.processes.exec({
              binary, args: [...prefix, pin.path, ...(input.args ?? [])], cwd: directory,
              managed: true, requireManaged: win, ...(win && { filePin: pin }), signal,
              timeoutMs: 300000, maxStdoutBytes: 1048576, maxStderrBytes: 32768,
              label: "运行任务脚本",
            })
          } catch (error) {
            const text = String(error.message)
            if (error.processState === "not_started")
              throw failure("未启动脚本，请检查解释器、文件占用和 Moon 进程保护。", "task_not_started")
            const cause = text.includes("超时") ? "运行超过 5 分钟" :
              text.includes("错误输出超过") ? "错误输出超过 32 KiB" :
              text.includes("输出超过") ? "标准输出超过 1 MiB" : "运行中断"
            const stopped = error.processState === "stopped" ? "，进程已结束" : "，进程退出未确认"
            throw failure(cause + stopped + "，请核对已产生的结果后再运行。", "task_uncertain")
          }
          if (result.code !== 0)
            throw failure("脚本退出码为 " + result.code + "，请核对脚本。", "task_script_exit")
          return { exitCode: result.code, stdout: result.stdout }
        },
      },
    },
    close() {},
  }
}
