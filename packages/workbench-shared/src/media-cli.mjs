import { execFile } from "node:child_process"
import { isAbsolute, join } from "node:path"

export class MediaCliError extends Error {
  constructor(message, status = 502) {
    super(message)
    this.status = status
  }
}

// Shared with host-managed processes. Never accept argv or a binary from a client.
export function mediaCommand(args, input) {
  const count = args[0] === "library" ? 2 : 1
  const command = args.slice(0, count).join(" ")
  const stdinText = input === undefined ? undefined : JSON.stringify(input)
  return {
    command,
    args: [
      ...args.slice(0, count),
      "--json",
      ...args.slice(count),
      ...(stdinText ? ["--stdin"] : []),
    ],
    stdinText,
    timeoutMs:
      command === "version"
        ? 5000
        : ["pick", "resolve", "locate", "thumbnail"].includes(command)
          ? 600000
          : 120000,
    maxStdoutBytes: 16 * 1024 * 1024,
  }
}

export function parseMediaReply(command, stdout, code) {
  let reply
  try {
    reply = JSON.parse(stdout)
  } catch {
    throw new MediaCliError("媒体库没有返回有效 JSON。")
  }
  if (
    reply?.schemaVersion !== 1 ||
    reply.command !== command ||
    typeof reply.ok !== "boolean"
  )
    throw new MediaCliError("媒体库响应协议或命令不匹配。")
  if (code !== 0 || !reply.ok || !reply.data || typeof reply.data !== "object")
    throw new MediaCliError(
      reply.error?.message || "媒体库执行失败。",
      reply.error?.retryable ? 503 : 502
    )
  return reply.data
}

/**
 * @param {{executable:string, capabilities:readonly string[]}} app
 * @param {string[]} args
 * @param {unknown} [input]
 * @param {AbortSignal} [signal]
 * @returns {Promise<any>}
 */
export async function runMediaCli(app, args, input, signal) {
  signal?.throwIfAborted()
  if (!app?.executable || !isAbsolute(app.executable))
    throw new MediaCliError("未配置本地媒体库。", 424)
  if (
    !["version", "library"].includes(args[0]) &&
    !app.capabilities.includes(args[0])
  )
    throw new MediaCliError(
      "当前媒体库不支持 " + args[0] + "，请更新应用。",
      424
    )
  const spec = mediaCommand(args, input)
  const nativePick = spec.command === "pick" && process.platform === "win32"
  return new Promise((resolve, reject) => {
    const child = execFile(
      app.executable,
      spec.args,
      {
        windowsHide: true,
        maxBuffer: spec.maxStdoutBytes,
        encoding: "utf8",
      },
      (err, stdout) => {
        clearTimeout(timer)
        signal?.removeEventListener("abort", cancel)
        if (signal?.aborted) return reject(signal.reason)
        if (expired) return reject(new MediaCliError("媒体库请求超时。", 504))
        if (err && ["ENOENT", "EACCES", "EPERM"].includes(err.code))
          return reject(new MediaCliError("无法启动媒体库程序。", 424))
        try {
          resolve(
            parseMediaReply(spec.command, stdout, err ? (err.code ?? 1) : 0)
          )
        } catch (error) {
          reject(error)
        }
      }
    )
    function cancel() {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null)
        return
      if (!nativePick) return child.kill()
      // Only the dedicated picker tree, never a shared desktop process.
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
    let expired = false
    const timer = setTimeout(() => {
      expired = true
      cancel()
    }, spec.timeoutMs)
    signal?.addEventListener("abort", cancel, { once: true })
    child.stdin?.on("error", () => {})
    child.stdin?.end(spec.stdinText)
  })
}

/**
 * @param {{executable:string, capabilities:readonly string[]}} app
 * @param {"resolve"|"thumbnail"|"locate"} command
 * @param {object[]} refs
 * @param {{ maxEdge?: number, signal?: AbortSignal }} [options]
 */
export async function mediaBatch(
  app,
  command,
  refs,
  { maxEdge = 480, signal = undefined } = {}
) {
  const rows = []
  for (let i = 0; i < refs.length; i += 128) {
    const items = refs.slice(i, i + 128)
    const data = await runMediaCli(
      app,
      [command],
      {
        items,
        ...(command === "thumbnail" ? { maxEdge } : {}),
      },
      signal
    )
    if (
      !Array.isArray(data.items) ||
      data.items.length !== items.length ||
      data.items.some(
        (row, j) =>
          !row ||
          typeof row.status !== "string" ||
          (row.libraryId && row.libraryId !== items[j].libraryId)
      )
    )
      throw new MediaCliError("媒体库批量响应与请求不匹配。")
    rows.push(...data.items)
  }
  return rows
}
