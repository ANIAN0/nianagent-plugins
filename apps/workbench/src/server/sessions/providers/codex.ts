import { createReadStream } from "node:fs"
import { access, readdir, readFile, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import * as zlib from "node:zlib"
import type { Transform } from "node:stream"
import { isSafeRealPathUnder } from "../gate"
import { extractReplyPreview, redactAndClip, redactText, sanitizeTitle } from "../redact"
import {
  EditedFileEntry,
  MessageRecord,
  SessionBundle,
  SessionRecord,
  ToolCallRecord,
  TurnRecord,
} from "../types"
import {
  classifyToolCategory,
  deriveProjectName,
  extractEditedFileFromTool,
  formatRecentPreview,
  HEAD_WINDOW_BYTES,
  MAX_FILE_BYTES_FULL,
  MAX_LINE_BYTES,
  MAX_RELOAD_DETAIL_CHARS,
  MAX_STORED_DETAIL_CHARS,
  PARSER_VERSION,
  readHeadTailJsonlLines,
  readJsonlDelta,
  readJsonlLinesStreaming,
  sha256Short,
  StreamedJsonlResult,
  TAIL_WINDOW_BYTES,
} from "../utils"

export interface DiscoveredCodexFile {
  id: string
  nativeId: string
  sourcePath: string
  sourceVersion: string
  sizeBytes: number
  isZst: boolean
  titleHint?: string
  updatedHint?: string
}

export function getCodexHome(): string {
  return process.env.CODEX_HOME || join(homedir(), ".codex")
}

function extractUuidFromFilename(name: string): string {
  const match = name.match(
    /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
  )
  if (match) return match[1]
  return name.replace(/\.jsonl(\.zst)?$/i, "")
}

async function readCodexIndex(
  codexHome: string
): Promise<Map<string, { threadName: string; updatedAt: string }>> {
  const map = new Map<string, { threadName: string; updatedAt: string }>()
  const indexPath = join(codexHome, "session_index.jsonl")
  try {
    const raw = await readFile(indexPath, "utf8")
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        const obj = JSON.parse(line) as {
          id?: string
          thread_name?: string
          updated_at?: string
        }
        if (obj.id) {
          map.set(obj.id, {
            threadName: obj.thread_name ?? "",
            updatedAt: obj.updated_at ?? "",
          })
        }
      } catch {
        // ignore bad line
      }
    }
  } catch {
    // session_index.jsonl is optional
  }
  return map
}

async function walkCodexDir(
  dir: string,
  allowedRoots: string[],
  out: Array<{ path: string; size: number; mtimeMs: number; isZst: boolean }>,
  errors: string[],
  optionalRoot = false
): Promise<void> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (optionalRoot && code === "ENOENT") return
    errors.push(
      `无法读取目录 ${dir}: ${err instanceof Error ? err.message : String(err)}`
    )
    return
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      await walkCodexDir(full, allowedRoots, out, errors, false)
    } else if (
      entry.isFile() &&
      (entry.name.endsWith(".jsonl") || entry.name.endsWith(".jsonl.zst"))
    ) {
      const safe = await isSafeRealPathUnder(full, allowedRoots)
      if (!safe) continue
      try {
        const st = await stat(full)
        out.push({
          path: full,
          size: st.size,
          mtimeMs: st.mtimeMs,
          isZst: entry.name.endsWith(".jsonl.zst"),
        })
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code
        if (code !== "ENOENT") {
          errors.push(
            `无法读取文件状态 ${full}: ${err instanceof Error ? err.message : String(err)}`
          )
        }
      }
    }
  }
}

export async function discoverCodexSessions(
  codexHome = getCodexHome()
): Promise<{
  complete: boolean
  error: string
  items: DiscoveredCodexFile[]
}> {
  try {
    await access(codexHome)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code === "ENOENT") {
      return { complete: true, error: "", items: [] }
    }
    return {
      complete: false,
      error: err instanceof Error ? err.message : String(err),
      items: [],
    }
  }

  try {
    const sessionsDir = join(codexHome, "sessions")
    const archivedDir = join(codexHome, "archived_sessions")
    const allowedRoots = [sessionsDir, archivedDir]
    const indexMap = await readCodexIndex(codexHome)
    const files: Array<{
      path: string
      size: number
      mtimeMs: number
      isZst: boolean
    }> = []
    const walkErrors: string[] = []

    await walkCodexDir(sessionsDir, allowedRoots, files, walkErrors, true)
    await walkCodexDir(archivedDir, allowedRoots, files, walkErrors, true)

    const items: DiscoveredCodexFile[] = files.map((f) => {
      const nativeId = extractUuidFromFilename(basename(f.path))
      const idx = indexMap.get(nativeId)
      return {
        id: `codex:${nativeId}`,
        nativeId,
        sourcePath: f.path,
        sourceVersion: `p${PARSER_VERSION}:${Math.floor(f.mtimeMs)}:${f.size}:${idx?.updatedAt ?? ""}:chat3`,
        sizeBytes: f.size,
        isZst: f.isZst,
        titleHint: idx?.threadName,
        updatedHint: idx?.updatedAt,
      }
    })
    if (walkErrors.length > 0) {
      return {
        complete: false,
        error: walkErrors.slice(0, 3).join("; "),
        items,
      }
    }
    return { complete: true, error: "", items }
  } catch (error) {
    return {
      complete: false,
      error: error instanceof Error ? error.message : String(error),
      items: [],
    }
  }
}

async function readZstJsonlLinesStreaming(
  filePath: string
): Promise<StreamedJsonlResult> {
  return new Promise((resolvePromise, reject) => {
    const rawStream = createReadStream(filePath)
    const createZstd = (
      zlib as unknown as { createZstdDecompress?: () => Transform }
    ).createZstdDecompress
    if (typeof createZstd !== "function") {
      reject(new Error("当前 Node 运行时不支持 createZstdDecompress"))
      return
    }
    const zst = createZstd()
    const headLines: string[] = []
    let headBytes = 0
    const tailChunks: Buffer[] = []
    let tailBytes = 0
    let totalBytes = 0
    let exceeded = false
    let leftover = ""
    let skippedLongLines = 0

    rawStream.on("error", reject)
    zst.on("error", reject)

    zst.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length
      if (!exceeded && totalBytes <= MAX_FILE_BYTES_FULL) {
        const str = leftover + chunk.toString("utf8")
        const parts = str.split(/\r?\n/)
        leftover = parts.pop() ?? ""
        for (const line of parts) {
          if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) {
            skippedLongLines += 1
          } else if (line.trim()) {
            headLines.push(line)
            if (headBytes < HEAD_WINDOW_BYTES) {
              headBytes += Buffer.byteLength(line, "utf8")
            }
          }
        }
      } else {
        if (!exceeded) {
          exceeded = true
          // Keep only head window lines
          let acc = 0
          let keepCount = 0
          for (const l of headLines) {
            acc += Buffer.byteLength(l, "utf8")
            keepCount += 1
            if (acc >= HEAD_WINDOW_BYTES) break
          }
          headLines.splice(keepCount)
          leftover = ""
        }
        tailChunks.push(chunk)
        tailBytes += chunk.length
        while (tailBytes > TAIL_WINDOW_BYTES && tailChunks.length > 1) {
          const dropped = tailChunks.shift()!
          tailBytes -= dropped.length
        }
      }
    })

    zst.on("end", () => {
      if (!exceeded) {
        if (leftover.trim()) {
          if (Buffer.byteLength(leftover, "utf8") > MAX_LINE_BYTES) {
            skippedLongLines += 1
          } else {
            headLines.push(leftover)
          }
        }
        resolvePromise({
          lines: headLines,
          partialHistory: skippedLongLines > 0,
          partialReason:
            skippedLongLines > 0
              ? `skipped_${skippedLongLines}_oversized_lines`
              : "",
          skippedLongLines,
        })
        return
      }
      const tailText = Buffer.concat(tailChunks).toString("utf8")
      const tailParts = tailText.split(/\r?\n/)
      if (tailParts.length > 0) tailParts.shift()
      const validTail: string[] = []
      for (const l of tailParts) {
        if (!l.trim()) continue
        if (Buffer.byteLength(l, "utf8") > MAX_LINE_BYTES) {
          skippedLongLines += 1
        } else {
          validTail.push(l)
        }
      }
      resolvePromise({
        lines: [...headLines, ...validTail],
        partialHistory: true,
        partialReason: "zst_exceeded_32mib_head_tail_retained",
        skippedLongLines,
      })
    })

    rawStream.pipe(zst)
  })
}

function extractCodexContentText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  const parts: string[] = []
  for (const item of content) {
    if (!item || typeof item !== "object") continue
    const obj = item as Record<string, unknown>
    if (typeof obj.text === "string") {
      parts.push(obj.text)
    } else if (typeof obj.content === "string") {
      parts.push(obj.content)
    }
  }
  return parts.join("\n").trim()
}

function cleanUserText(raw: string): string {
  return raw
    .replace(
      /^# AGENTS\.md instructions for [^\n]*\r?\n\s*(?=<INSTRUCTIONS>)/i,
      ""
    )
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, "")
    .replace(
      /<permissions instructions>[\s\S]*?<\/permissions instructions>/gi,
      ""
    )
    .replace(/<INSTRUCTIONS>[\s\S]*?<\/INSTRUCTIONS>/gi, "")
    .trim()
}

export async function parseCodexSession(
  item: DiscoveredCodexFile,
  options?: { fullDetailCallId?: string; fullThinkingOrdinal?: number }
): Promise<SessionBundle> {
  const fullDetailCallId = options?.fullDetailCallId
  const fullThinkingOrdinal = options?.fullThinkingOrdinal
  const detailCapFor = (callId: string) =>
    fullDetailCallId && fullDetailCallId === callId
      ? MAX_RELOAD_DETAIL_CHARS
      : MAX_STORED_DETAIL_CHARS
  const thinkingCapFor = (ord: number) =>
    fullThinkingOrdinal !== undefined && fullThinkingOrdinal === ord
      ? MAX_RELOAD_DETAIL_CHARS
      : MAX_STORED_DETAIL_CHARS
  const streamed = item.isZst
    ? await readZstJsonlLinesStreaming(item.sourcePath)
    : await readJsonlLinesStreaming(item.sourcePath)

  let nativeId = item.nativeId
  let cwd = ""
  let gitBranch = ""
  let parentSessionId = ""
  let startedAt = ""
  let updatedAt = item.updatedHint || ""
  let currentModel = ""

  const turns: TurnRecord[] = []
  const messages: MessageRecord[] = []
  const toolCalls: ToolCallRecord[] = []

  let turnIndex = 0
  let ordinal = 0
  let callIndex = 0
  let currentTurn: TurnRecord | null = null
  let pendingThinking = ""
  // A turn can contain both wire representations of the same chat message.
  // Pair adjacent representations once; repeated messages in one stream are real.
  let previous:
    { role: string; text: string; representation: string } | undefined
  const callByNativeId = new Map<
    string,
    { call: ToolCallRecord; argsObj: Record<string, unknown> | null }
  >()

  const flushTurn = () => {
    if (currentTurn) {
      turns.push(currentTurn)
      currentTurn = null
    }
  }

  const ensureTurn = (ts: string) => {
    if (!currentTurn) {
      turnIndex += 1
      currentTurn = {
        sessionId: item.id,
        turnIndex,
        startOrdinal: ordinal + 1,
        endOrdinal: ordinal + 1,
        userSummary: "",
        assistantSummary: "",
        toolCounts: {},
        hasError: false,
        editedFiles: [],
        startedAt: ts,
        endedAt: ts,
      }
    }
    return currentTurn
  }

  const appendChat = (
    role: "user" | "assistant",
    raw: string,
    representation: string,
    ts: string
  ) => {
    const plain = (role === "user" ? cleanUserText(raw) : raw).trim()
    if (!plain) return
    const thinking = role === "assistant" ? redactText(pendingThinking) : ""
    pendingThinking = ""
    if (
      previous?.role === role &&
      previous.text === plain &&
      previous.representation !== representation
    ) {
      previous = undefined
      const last = messages.at(-1)
      if (thinking && last) {
        last.thinkingRef = `ordinal:${last.ordinal}`
        last.thinkingText = thinking.slice(0, thinkingCapFor(last.ordinal))
      }
      return
    }
    previous = { role, text: plain, representation }
    if (role === "user") flushTurn()
    const turn = ensureTurn(ts)
    const text = redactText(plain)
    ordinal += 1
    turn.endOrdinal = ordinal
    turn.endedAt = ts
    if (role === "user") {
      turn.startOrdinal = ordinal
      turn.userSummary = redactAndClip(text, 240)
    } else turn.assistantSummary = redactAndClip(text, 320)
    messages.push({
      sessionId: item.id,
      ordinal,
      turnIndex: turn.turnIndex,
      role,
      text,
      contentDigest: sha256Short(text),
      thinkingRef: thinking ? `ordinal:${ordinal}` : "",
      thinkingText: thinking.slice(0, thinkingCapFor(ordinal)),
      model: currentModel,
      timestamp: ts,
      hasToolCalls: false,
      charLength: text.length,
    })
  }

  const recordEditedFile = (
    turn: TurnRecord,
    edited: EditedFileEntry | null
  ) => {
    if (!edited) return
    const rank = { confirmed: 3, failed: 2, attempted: 1 }
    const existing = turn.editedFiles.find((f) => f.path === edited.path)
    if (!existing) turn.editedFiles.push(edited)
    else if (rank[edited.status] > rank[existing.status]) {
      existing.status = edited.status
    }
  }

  for (const line of streamed.lines) {
    let entry: Record<string, unknown>
    try {
      entry = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    const ts =
      typeof entry.timestamp === "string"
        ? entry.timestamp
        : updatedAt || new Date().toISOString()
    if (!startedAt) startedAt = ts
    updatedAt = ts

    const payload =
      entry.payload && typeof entry.payload === "object"
        ? (entry.payload as Record<string, unknown>)
        : {}

    if (entry.type === "session_meta") {
      if (typeof payload.id === "string" && payload.id) nativeId = payload.id
      if (typeof payload.cwd === "string" && payload.cwd) cwd = payload.cwd
      if (typeof payload.timestamp === "string") startedAt = payload.timestamp
      const git = payload.git as Record<string, unknown> | undefined
      if (typeof git?.branch === "string") gitBranch = git.branch
      const forked = payload.forked_from_id ?? payload.parent_thread_id
      if (typeof forked === "string" && forked) {
        parentSessionId = `codex:${forked}`
      }
      continue
    }

    if (entry.type === "turn_context") {
      if (typeof payload.model === "string") currentModel = payload.model
      if (typeof payload.cwd === "string" && !cwd) cwd = payload.cwd
      continue
    }

    if (entry.type === "response_item") {
      const pType = payload.type
      if (pType === "message") {
        const role = payload.role
        if (role === "developer" || role === "system") continue
        const rawText = extractCodexContentText(payload.content)
        if (role === "user" || role === "assistant")
          appendChat(role, rawText, "response", ts)
      } else if (pType === "agent_message" && typeof payload.message === "string") {
        appendChat("assistant", payload.message, "response", ts)
      } else if (pType === "reasoning") {
        const summary = extractCodexContentText(payload.summary)
        const content = extractCodexContentText(payload.content)
        const combined = [summary, content].filter(Boolean).join("\n")
        if (combined) {
          pendingThinking = pendingThinking
            ? `${pendingThinking}\n${combined}`
            : combined
        }
      } else if (pType === "function_call" || pType === "custom_tool_call") {
        const toolName = String(payload.name ?? "tool")
        const rawArgs =
          typeof payload.arguments === "string"
            ? payload.arguments
            : typeof payload.input === "string"
              ? payload.input
              : JSON.stringify(payload.arguments ?? payload.input ?? {})
        let argsObj: Record<string, unknown> | null = null
        try {
          const parsed = JSON.parse(rawArgs)
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            argsObj = parsed as Record<string, unknown>
          }
        } catch {
          // ignore
        }
        const turn = ensureTurn(ts)
        callIndex += 1
        const category = classifyToolCategory(toolName)
        const callId = `t${turn.turnIndex}_o${Math.max(1, ordinal)}_i${callIndex}`
        const redactedInput = redactText(rawArgs).slice(0, detailCapFor(callId))
        const nativeCallId = String(payload.call_id ?? "")
        const record: ToolCallRecord = {
          sessionId: item.id,
          callId,
          callIndex,
          nativeCallId,
          turnIndex: turn.turnIndex,
          ordinal: Math.max(1, ordinal),
          toolName,
          category,
          inputSummary: redactAndClip(rawArgs, 200),
          status: "unknown",
          resultBytes: 0,
          detailDigest: sha256Short(redactedInput),
          inputFull: redactedInput,
          resultFull: "",
          sourceLocator: "",
        }
        toolCalls.push(record)
        turn.toolCounts[category] = (turn.toolCounts[category] ?? 0) + 1
        if (nativeCallId) {
          callByNativeId.set(nativeCallId, { call: record, argsObj })
        }
        recordEditedFile(
          turn,
          extractEditedFileFromTool(toolName, argsObj, "unknown")
        )
      } else if (
        pType === "function_call_output" ||
        pType === "custom_tool_call_output"
      ) {
        const nativeCallId = String(payload.call_id ?? "")
        const matched = callByNativeId.get(nativeCallId)
        if (matched) {
          const rawOut =
            typeof payload.output === "string"
              ? payload.output
              : JSON.stringify(payload.output ?? "")
          const redactedOut = redactText(rawOut)
          const isErr =
            payload.is_error === true ||
            /"exit_code":\s*[1-9]/.test(rawOut) ||
            rawOut.startsWith("Error:")
          const status = isErr ? "error" : "ok"
          matched.call.status = status
          matched.call.resultBytes = Buffer.byteLength(redactedOut, "utf8")
          matched.call.resultFull = redactedOut.slice(
            0,
            detailCapFor(matched.call.callId)
          )
          matched.call.detailDigest = sha256Short(
            `${matched.call.inputFull}\n---\n${matched.call.resultFull}`
          )
          if (status === "error") ensureTurn(ts).hasError = true
          recordEditedFile(
            ensureTurn(ts),
            extractEditedFileFromTool(
              matched.call.toolName,
              matched.argsObj,
              status
            )
          )
        }
      }
      continue
    }

    if (entry.type === "event_msg") {
      const pType = payload.type
      if (pType === "task_started" || pType === "task_complete")
        previous = undefined
      if (typeof payload.message === "string") {
        if (pType === "user_message")
          appendChat("user", payload.message, "event", ts)
        if (pType === "agent_message")
          appendChat("assistant", payload.message, "event", ts)
      }
    }
  }

  flushTurn()

  const rawTitle = item.titleHint || turns[0]?.userSummary || ""
  const { title, titleSafe } = sanitizeTitle(rawTitle)
  const revisionAnchor =
    messages
      .slice(0, 2)
      .map((m) => `${m.ordinal}:${m.contentDigest}`)
      .join("|") || "empty"

  return {
    session: {
      id: `codex:${nativeId}`,
      source: "codex",
      nativeId,
      title,
      titleSafe,
      cwd,
      projectName: deriveProjectName(cwd),
      gitBranch,
      parentSessionId,
      startedAt: startedAt || new Date().toISOString(),
      updatedAt: item.updatedHint || updatedAt || new Date().toISOString(),
      turnCount: turns.length,
      messageCount: messages.length,
      toolCallCount: toolCalls.length,
      partialHistory: streamed.partialHistory,
      partialReason: streamed.partialReason,
      contentRevision: sha256Short(revisionAnchor, 12),
      sourcePath: item.sourcePath,
      sourceVersion: item.sourceVersion,
      indexedAt: new Date().toISOString(),
      recentPreview: formatRecentPreview(
        turns.map((t) => ({ user: t.userSummary, assistant: t.assistantSummary }))
      ),
      status: "idle",
      lastAssistantPreview: (() => {
        const last = [...messages]
          .reverse()
          .find((m) => m.role === "assistant" && m.text.trim())
        return last ? extractReplyPreview(last.text, 220) : ""
      })(),
      lastAssistantAt: (() => {
        const last = [...messages]
          .reverse()
          .find((m) => m.role === "assistant" && m.text.trim())
        return last?.timestamp || ""
      })(),
    },
    turns,
    messages,
    toolCalls,
    artifacts: [],
  }
}

interface CodexTailState {
  byteOffset: number
  stamp: string
  rawTitle: string
  cwd: string
  gitBranch: string
  startedAt: string
  updatedAt: string
  recentTurns: Array<{ user?: string; assistant?: string }>
  cur: { user?: string; assistant?: string } | null
  lastAssistantPreview: string
  lastAssistantAt: string
  taskOpen: boolean
  hasTaskComplete: boolean
  openToolCalls: number
  lastRole: "user" | "assistant" | ""
  lastLifecycle: "task_started" | "task_complete" | "tool_call" | "tool_output" | ""
  lastAssistantPhase: string
}

const CODEX_TAIL_CACHE_MAX = 200
const codexTailCache = new Map<string, CodexTailState>()

function parseCodexMsg(line: string): {
  ts?: string
  cwd?: string
  branch?: string
  role?: "user" | "assistant"
  phase?: string
  text?: string
  lifecycle?: "task_started" | "task_complete" | "tool_call" | "tool_output"
} {
  try {
    const obj = JSON.parse(line) as {
      timestamp?: string
      type?: string
      payload?: Record<string, unknown>
    }
    const p = obj.payload ?? {}
    if (obj.type === "session_meta") {
      const git = p.git as Record<string, unknown> | undefined
      return {
        ts: obj.timestamp,
        cwd: typeof p.cwd === "string" ? p.cwd : undefined,
        branch: typeof git?.branch === "string" ? git.branch : undefined,
      }
    }
    if (obj.type === "event_msg") {
      if (p.type === "task_started") {
        return { ts: obj.timestamp, lifecycle: "task_started" }
      }
      if (p.type === "task_complete" || p.type === "turn_aborted") {
        return {
          ts: obj.timestamp,
          lifecycle: "task_complete",
          text:
            typeof p.last_agent_message === "string" && p.last_agent_message.trim()
              ? p.last_agent_message
              : undefined,
        }
      }
      if (p.type === "user_message" && typeof p.message === "string") {
        return { ts: obj.timestamp, role: "user", text: p.message }
      }
      if (p.type === "agent_message" && typeof p.message === "string") {
        return {
          ts: obj.timestamp,
          role: "assistant",
          phase: typeof p.phase === "string" ? p.phase : undefined,
          text: p.message,
        }
      }
    }
    if (obj.type === "response_item") {
      if (p.type === "function_call" || p.type === "custom_tool_call") {
        return { ts: obj.timestamp, lifecycle: "tool_call" }
      }
      if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
        return { ts: obj.timestamp, lifecycle: "tool_output" }
      }
      if (p.type === "agent_message" && typeof p.message === "string") {
        return {
          ts: obj.timestamp,
          role: "assistant",
          phase: typeof p.phase === "string" ? p.phase : undefined,
          text: p.message,
        }
      }
      if (p.type === "message") {
        const role = p.role === "user" || p.role === "assistant" ? p.role : undefined
        if (role && Array.isArray(p.content)) {
          const texts = p.content
            .map((c) =>
              c && typeof c === "object" && typeof (c as Record<string, unknown>).text === "string"
                ? String((c as Record<string, unknown>).text)
                : ""
            )
            .filter(Boolean)
          if (texts.length) {
            return {
              ts: obj.timestamp,
              role,
              phase: typeof p.phase === "string" ? p.phase : undefined,
              text: texts.join("\n"),
            }
          }
        }
      }
    }
    return { ts: obj.timestamp }
  } catch {
    return {}
  }
}

function isCodexBoilerplatePrompt(text: string): boolean {
  const t = text.trim()
  return (
    !t ||
    t.startsWith("# AGENTS.md instructions") ||
    t.startsWith("<environment_context>") ||
    t.startsWith("<permissions instructions>") ||
    t.startsWith("<INSTRUCTIONS>") ||
    t.startsWith("<user_instructions>") ||
    t.startsWith("<turn_aborted>")
  )
}

function applyCodexTailLine(state: CodexTailState, line: string, hasUpdatedHint: boolean): void {
  const info = parseCodexMsg(line)
  if (!state.startedAt && info.ts) state.startedAt = info.ts
  if (!state.cwd && info.cwd) state.cwd = info.cwd
  if (!state.gitBranch && info.branch) state.gitBranch = info.branch
  if (!state.rawTitle && info.role === "user" && info.text && !isCodexBoilerplatePrompt(info.text)) {
    state.rawTitle = info.text
  }
  if (info.ts && !hasUpdatedHint) state.updatedAt = info.ts
  if (info.lifecycle === "task_started") {
    state.taskOpen = true
    state.hasTaskComplete = false
    state.lastLifecycle = "task_started"
  } else if (info.lifecycle === "task_complete") {
    state.taskOpen = false
    state.hasTaskComplete = true
    state.openToolCalls = 0
    state.lastLifecycle = "task_complete"
    state.lastAssistantPhase = "final_answer"
    if (info.text) {
      if (!state.cur) state.cur = {}
      state.cur.assistant = extractReplyPreview(info.text, 120)
      state.lastAssistantPreview = extractReplyPreview(info.text, 220)
      state.lastAssistantAt = info.ts || state.updatedAt || ""
      state.lastRole = "assistant"
    }
  } else if (info.lifecycle === "tool_call") {
    state.openToolCalls += 1
    state.hasTaskComplete = false
    state.lastLifecycle = "tool_call"
  } else if (info.lifecycle === "tool_output") {
    state.openToolCalls = Math.max(0, state.openToolCalls - 1)
    state.hasTaskComplete = false
    state.lastLifecycle = "tool_output"
  }
  if (info.role === "user" && info.text && !isCodexBoilerplatePrompt(info.text)) {
    if (state.cur) {
      state.recentTurns.push(state.cur)
      if (state.recentTurns.length > 8) state.recentTurns.shift()
    }
    state.cur = { user: redactAndClip(info.text, 120) }
    state.lastRole = "user"
    state.hasTaskComplete = false
    state.lastAssistantPhase = ""
  } else if (info.role === "assistant" && info.text) {
    if (!state.cur) state.cur = {}
    const phase = info.phase || ""
    state.lastAssistantPhase = phase
    state.lastRole = "assistant"
    if (phase !== "commentary") {
      state.cur.assistant = extractReplyPreview(info.text, 120)
      state.lastAssistantPreview = extractReplyPreview(info.text, 220)
      state.lastAssistantAt = info.ts || state.updatedAt || ""
    }
  }
}

export async function parseCodexL0(item: DiscoveredCodexFile): Promise<SessionRecord | null> {
  let state: CodexTailState | undefined
  if (!item.isZst) {
    const cached = codexTailCache.get(item.sourcePath)
    if (cached) {
      const delta = await readJsonlDelta(item.sourcePath, cached.byteOffset, cached.stamp)
      if (!delta.reset) {
        cached.byteOffset = delta.nextOffset
        cached.stamp = delta.stamp
        for (const line of delta.lines) {
          applyCodexTailLine(cached, line, Boolean(item.updatedHint))
        }
        state = cached
      } else {
        codexTailCache.delete(item.sourcePath)
      }
    }
  }

  if (!state) {
    let headLines: string[] = []
    let tailLines: string[] = []
    let fileSize = 0
    let stamp = ""
    if (item.isZst) {
      if (item.sizeBytes <= 512 * 1024) {
        try {
          const streamed = await readZstJsonlLinesStreaming(item.sourcePath)
          headLines = streamed.lines.slice(0, 120)
          tailLines = streamed.lines.slice(-120)
        } catch {
          // fallback below
        }
      }
      if (!headLines.length) {
        if (!item.titleHint) return null
        const { title, titleSafe } = sanitizeTitle(item.titleHint)
        const ts = item.updatedHint || new Date().toISOString()
        return {
          id: item.id,
          source: "codex",
          nativeId: item.nativeId,
          title,
          titleSafe,
          cwd: "",
          projectName: "",
          gitBranch: "",
          parentSessionId: "",
          startedAt: ts,
          updatedAt: ts,
          turnCount: 0,
          messageCount: 0,
          toolCallCount: 0,
          partialHistory: false,
          partialReason: "",
          contentRevision: sha256Short(item.sourceVersion, 12),
          sourcePath: item.sourcePath,
          sourceVersion: item.sourceVersion,
          indexedAt: new Date().toISOString(),
          syncedLevel: 0,
          recentPreview: "",
        }
      }
    } else {
      const res = await readHeadTailJsonlLines(item.sourcePath)
      headLines = res.headLines
      tailLines = res.tailLines
      fileSize = res.size
      stamp = res.stamp
    }

    state = {
      byteOffset: fileSize,
      stamp,
      rawTitle: item.titleHint || "",
      cwd: "",
      gitBranch: "",
      startedAt: "",
      updatedAt: item.updatedHint || "",
      recentTurns: [],
      cur: null,
      lastAssistantPreview: "",
      lastAssistantAt: "",
      taskOpen: false,
      hasTaskComplete: false,
      openToolCalls: 0,
      lastRole: "",
      lastLifecycle: "",
      lastAssistantPhase: "",
    }
    for (const line of headLines) {
      const info = parseCodexMsg(line)
      if (!state.startedAt && info.ts) state.startedAt = info.ts
      if (!state.cwd && info.cwd) state.cwd = info.cwd
      if (!state.gitBranch && info.branch) state.gitBranch = info.branch
      if (
        !state.rawTitle &&
        info.role === "user" &&
        info.text &&
        !isCodexBoilerplatePrompt(info.text)
      ) {
        state.rawTitle = info.text
      }
    }
    for (const line of tailLines) {
      applyCodexTailLine(state, line, Boolean(item.updatedHint))
    }
    if (!item.isZst) {
      if (codexTailCache.size >= CODEX_TAIL_CACHE_MAX) {
        const oldestKey = codexTailCache.keys().next().value
        if (oldestKey !== undefined) codexTailCache.delete(oldestKey)
      }
      codexTailCache.set(item.sourcePath, state)
    }
  }

  const recentTurnsSnapshot = state.cur ? [...state.recentTurns, state.cur] : state.recentTurns
  const mtimeMs = Number(item.sourceVersion.split(":")[1] || 0)
  const recentlyModified = mtimeMs > 0 && Date.now() - mtimeMs < 120_000
  const turnStillInProgress =
    state.taskOpen ||
    state.openToolCalls > 0 ||
    state.lastRole === "user" ||
    state.lastAssistantPhase === "commentary" ||
    ((state.lastLifecycle === "tool_call" || state.lastLifecycle === "tool_output") &&
      !state.hasTaskComplete)
  const status: "idle" | "running" | "completed" =
    recentlyModified && turnStillInProgress
      ? "running"
      : state.lastAssistantPreview
        ? "completed"
        : "idle"

  const effectiveRawTitle = state.rawTitle || recentTurnsSnapshot[0]?.user || ""
  const { title, titleSafe } = sanitizeTitle(effectiveRawTitle)
  const preview = formatRecentPreview(recentTurnsSnapshot)
  if (!titleSafe && !preview && recentTurnsSnapshot.length === 0) {
    return null
  }
  return {
    id: item.id,
    source: "codex",
    nativeId: item.nativeId,
    title,
    titleSafe,
    cwd: state.cwd,
    projectName: deriveProjectName(state.cwd),
    gitBranch: state.gitBranch,
    parentSessionId: "",
    startedAt: state.startedAt || new Date().toISOString(),
    updatedAt: state.updatedAt || state.startedAt || new Date().toISOString(),
    turnCount: recentTurnsSnapshot.length,
    messageCount: 0,
    toolCallCount: 0,
    partialHistory: false,
    partialReason: "",
    contentRevision: sha256Short(item.sourceVersion, 12),
    sourcePath: item.sourcePath,
    sourceVersion: item.sourceVersion,
    indexedAt: new Date().toISOString(),
    syncedLevel: 0,
    recentPreview: preview,
    status,
    lastAssistantPreview: state.lastAssistantPreview,
    lastAssistantAt: state.lastAssistantAt,
  }
}
