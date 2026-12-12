import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { open, stat } from "node:fs/promises"
import { basename } from "node:path"
import type { EditedFileEntry, ToolCategory } from "./types"

export const PARSER_VERSION = 3
export const MAX_FILE_BYTES_FULL = 32 * 1024 * 1024 // 32 MiB
export const HEAD_WINDOW_BYTES = 512 * 1024 // 512 KiB
export const TAIL_WINDOW_BYTES = 16 * 1024 * 1024 // 16 MiB
export const MAX_LINE_BYTES = 2 * 1024 * 1024 // 2 MiB
export const SYNC_REFRESH_MAX_BYTES = 4 * 1024 * 1024 // 4 MiB
export const MAX_STORED_DETAIL_CHARS = 32 * 1024
export const MAX_RELOAD_DETAIL_CHARS = 2 * 1024 * 1024

export function sha256Short(input: string, len = 16): string {
  return createHash("sha256").update(input, "utf8").digest("hex").slice(0, len)
}

export function deriveProjectName(cwd: string): string {
  if (!cwd) return ""
  const clean = cwd.replace(/[\\/]+$/, "")
  return basename(clean) || clean
}

export function classifyToolCategory(toolName: string): ToolCategory {
  const lower = toolName.toLowerCase()
  if (
    lower.includes("read") ||
    lower.includes("view_file") ||
    lower.includes("open_file") ||
    lower === "cat"
  ) {
    return "Read"
  }
  if (
    lower.includes("edit") ||
    lower.includes("replace") ||
    lower.includes("patch")
  ) {
    return "Edit"
  }
  if (lower.includes("write") || lower.includes("create_file")) {
    return "Write"
  }
  if (
    lower.includes("search") ||
    lower.includes("grep") ||
    lower.includes("find") ||
    lower.includes("glob") ||
    lower.includes("list_dir")
  ) {
    return "Search"
  }
  if (
    lower === "bash" ||
    lower === "powershell" ||
    lower.includes("command") ||
    lower.includes("exec") ||
    lower.includes("terminal") ||
    lower.includes("shell")
  ) {
    return "Command"
  }
  if (lower.includes("browser") || lower.includes("web") || lower.includes("url")) {
    return "Browser"
  }
  if (lower.includes("mcp") || lower.includes("__")) {
    return "MCP"
  }
  return "Other"
}

export function extractEditedFileFromTool(
  toolName: string,
  argsObj: Record<string, unknown> | null,
  status: "ok" | "error" | "unknown"
): EditedFileEntry | null {
  const category = classifyToolCategory(toolName)
  if (category !== "Edit" && category !== "Write") return null
  if (!argsObj) return null
  const candidate =
    argsObj.path ??
    argsObj.filePath ??
    argsObj.file_path ??
    argsObj.TargetFile ??
    argsObj.target_file ??
    argsObj.filename
  if (typeof candidate !== "string" || !candidate.trim()) return null
  const mappedStatus =
    status === "ok"
      ? "confirmed"
      : status === "error"
        ? "failed"
        : "attempted"
  return { path: candidate.trim(), status: mappedStatus }
}

export interface StreamedJsonlResult {
  lines: string[]
  partialHistory: boolean
  partialReason: string
  skippedLongLines: number
}

function splitBufferLines(buf: Buffer): string[] {
  const text = buf.toString("utf8")
  return text.split(/\r?\n/)
}

export async function readJsonlLinesStreaming(
  filePath: string
): Promise<StreamedJsonlResult> {
  const st = await stat(filePath)
  if (st.size <= MAX_FILE_BYTES_FULL) {
    const lines: string[] = []
    let skippedLongLines = 0
    let leftover = ""
    let lineCounter = 0

    const stream = createReadStream(filePath, {
      encoding: "utf8",
      highWaterMark: 64 * 1024,
    })

    for await (const chunk of stream) {
      const combined = leftover + chunk
      const parts = combined.split(/\r?\n/)
      leftover = parts.pop() ?? ""
      for (const line of parts) {
        lineCounter += 1
        if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) {
          skippedLongLines += 1
        } else if (line.trim()) {
          lines.push(line)
        }
        if (lineCounter % 400 === 0) {
          await new Promise((r) => setImmediate(r))
        }
      }
    }
    if (leftover.trim()) {
      if (Buffer.byteLength(leftover, "utf8") > MAX_LINE_BYTES) {
        skippedLongLines += 1
      } else {
        lines.push(leftover)
      }
    }
    return {
      lines,
      partialHistory: skippedLongLines > 0,
      partialReason:
        skippedLongLines > 0 ? `skipped_${skippedLongLines}_oversized_lines` : "",
      skippedLongLines,
    }
  }

  // > 32 MiB: Head + Tail retention
  const fh = await open(filePath, "r")
  try {
    const headBuf = Buffer.allocUnsafe(HEAD_WINDOW_BYTES)
    const headRead = await fh.read(headBuf, 0, HEAD_WINDOW_BYTES, 0)
    const headLines = splitBufferLines(headBuf.subarray(0, headRead.bytesRead))
    if (headLines.length > 1) headLines.pop() // drop potentially split last line

    const tailOffset = Math.max(HEAD_WINDOW_BYTES, st.size - TAIL_WINDOW_BYTES)
    const tailLen = st.size - tailOffset
    const tailBuf = Buffer.allocUnsafe(tailLen)
    const tailRead = await fh.read(tailBuf, 0, tailLen, tailOffset)
    const tailLines = splitBufferLines(tailBuf.subarray(0, tailRead.bytesRead))
    if (tailOffset > 0 && tailLines.length > 0) tailLines.shift() // drop potentially split first line

    const lines: string[] = []
    let skippedLongLines = 0
    for (const line of [...headLines, ...tailLines]) {
      if (!line.trim()) continue
      if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) {
        skippedLongLines += 1
      } else {
        lines.push(line)
      }
    }
    return {
      lines,
      partialHistory: true,
      partialReason: "file_exceeded_32mib_head_tail_retained",
      skippedLongLines,
    }
  } finally {
    await fh.close()
  }
}

// Commit offsets only at LF boundaries. An incomplete UTF-8 sequence stays on disk.
export async function readJsonlDelta(
  filePath: string,
  prevOffset: number,
  previous: string,
  maxDeltaBytes = 512 * 1024
) {
  const fh = await open(filePath, "r")
  try {
    const st = await fh.stat()
    const identity = `${st.dev}:${st.ino}:${st.birthtimeMs}`
    const stamp = `${identity}:${st.mtimeMs}`
    const length = st.size - prevOffset
    if (!previous.startsWith(identity + ":") || length < 0 || length > maxDeltaBytes ||
        (length === 0 && previous !== stamp)) return { reset: true as const }
    const buf = Buffer.allocUnsafe(length)
    const { bytesRead } = await fh.read(buf, 0, length, prevOffset)
    const complete = buf.subarray(0,bytesRead).lastIndexOf(10) + 1
    const lines = buf.subarray(0,complete).toString("utf8").split(/\r?\n/).filter(l => l.trim())
    return { reset: false as const, nextOffset: prevOffset + complete, stamp, lines }
  } finally {
    await fh.close()
  }
}

export async function readHeadTailJsonlLines(
  filePath: string,
  headBytes = 256 * 1024,
  tailBytes = 128 * 1024
) {
  const fh = await open(filePath, "r")
  try {
    const st = await fh.stat()
    const stamp = `${st.dev}:${st.ino}:${st.birthtimeMs}:${st.mtimeMs}`
    const headLen = Math.min(st.size, headBytes)
    const headBuf = Buffer.allocUnsafe(headLen)
    const headRead = headLen > 0 ? await fh.read(headBuf, 0, headLen, 0) : { bytesRead: 0 }
    const headLines = splitBufferLines(headBuf.subarray(0, headRead.bytesRead)).filter((l) => l.trim())
    if (st.size > headLen && headLines.length > 1) headLines.pop()

    if (st.size <= headLen) {
      return { headLines, tailLines: headLines, size: st.size, stamp: headBuf[headRead.bytesRead-1] === 10 ? stamp : "" }
    }

    const tailOffset = Math.max(0, st.size - tailBytes)
    const tailLen = st.size - tailOffset
    const tailBuf = Buffer.allocUnsafe(tailLen)
    const tailRead = await fh.read(tailBuf, 0, tailLen, tailOffset)
    const tailLines = splitBufferLines(tailBuf.subarray(0, tailRead.bytesRead)).filter((l) => l.trim())
    if (tailOffset > 0 && tailLines.length > 1) tailLines.shift()
    return { headLines, tailLines, size: st.size, stamp: tailBuf[tailRead.bytesRead-1] === 10 ? stamp : "" }
  } finally {
    await fh.close()
  }
}

export function formatRecentPreview(
  turns: Array<{ user?: string; assistant?: string }>
): string {
  const latest = turns
    .filter((t) => t.user || t.assistant)
    .slice(-2)
    .map((t) => {
      const parts: string[] = []
      if (t.user) parts.push(t.user.replace(/\s+/g, " ").trim().slice(0, 90))
      if (t.assistant) parts.push(t.assistant.replace(/\s+/g, " ").trim().slice(0, 90))
      return parts.join(" → ")
    })
    .filter(Boolean)
  return latest.join(" / ").slice(0, 260)
}
