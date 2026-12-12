import { access, readFile, stat } from "node:fs/promises"
import { join } from "node:path"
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
  MAX_RELOAD_DETAIL_CHARS,
  MAX_STORED_DETAIL_CHARS,
  PARSER_VERSION,
  readHeadTailJsonlLines,
  readJsonlLinesStreaming,
  sha256Short,
} from "../utils"

interface MoonIndexEntry {
  id: string
  cwd?: string
  title?: string
  sessionFile?: string
  createdAt?: string
  updatedAt?: string
  lastMessage?: string
  status?: string
}

function mapMoonStatus(raw?: string): "idle" | "running" | "completed" | "error" {
  if (raw === "running" || raw === "stopping") return "running"
  if (raw === "failed") return "error"
  if (raw === "completed") return "completed"
  return "idle"
}

interface PiEntry {
  type: string
  id?: string
  parentId?: string | null
  timestamp?: string
  modelId?: string
  provider?: string
  customType?: string
  data?: Record<string, unknown>
  message?: {
    role?: string
    content?: unknown
    toolCallId?: string
    toolName?: string
    isError?: boolean
    model?: string
    timestamp?: number | string
  }
}

function extractPiText(content: unknown): {
  text: string
  thinking: string
  toolCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> | null; rawArgs: string }>
} {
  if (typeof content === "string") {
    return { text: content, thinking: "", toolCalls: [] }
  }
  if (!Array.isArray(content)) {
    return { text: "", thinking: "", toolCalls: [] }
  }
  const texts: string[] = []
  const thinkings: string[] = []
  const toolCalls: Array<{
    id: string
    name: string
    arguments: Record<string, unknown> | null
    rawArgs: string
  }> = []

  for (const part of content) {
    if (!part || typeof part !== "object") continue
    const p = part as Record<string, unknown>
    if (p.type === "text" && typeof p.text === "string") {
      texts.push(p.text)
    } else if (p.type === "thinking" && typeof p.thinking === "string") {
      thinkings.push(p.thinking)
    } else if (p.type === "toolCall" && typeof p.name === "string") {
      const args =
        p.arguments && typeof p.arguments === "object" && !Array.isArray(p.arguments)
          ? (p.arguments as Record<string, unknown>)
          : null
      const rawArgs = args ? JSON.stringify(args) : String(p.arguments ?? "")
      toolCalls.push({
        id: typeof p.id === "string" ? p.id : "",
        name: p.name,
        arguments: args,
        rawArgs,
      })
    }
  }
  return {
    text: texts.join("\n").trim(),
    thinking: thinkings.join("\n").trim(),
    toolCalls,
  }
}

function extractToolResultText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) {
    return content ? JSON.stringify(content) : ""
  }
  const parts: string[] = []
  for (const item of content) {
    if (typeof item === "string") {
      parts.push(item)
    } else if (item && typeof item === "object") {
      const p = item as Record<string, unknown>
      if (p.type === "text" && typeof p.text === "string") {
        parts.push(p.text)
      } else {
        parts.push(JSON.stringify(p))
      }
    }
  }
  return parts.join("\n")
}

function resolveActiveBranch(entries: PiEntry[]): PiEntry[] {
  const byId = new Map<string, PiEntry>()
  let lastId: string | undefined
  for (const entry of entries) {
    if (typeof entry.id === "string" && entry.id) {
      byId.set(entry.id, entry)
      lastId = entry.id
    }
  }
  if (!lastId) return entries

  const branch: PiEntry[] = []
  const visited = new Set<string>()
  let cur: string | null | undefined = lastId
  while (cur && !visited.has(cur)) {
    visited.add(cur)
    const node = byId.get(cur)
    if (!node) break
    branch.push(node)
    cur = node.parentId
  }
  branch.reverse()
  return branch
}

export interface DiscoveredSessionFile {
  id: string
  nativeId: string
  sourcePath: string
  sourceVersion: string
  sizeBytes: number
  meta: MoonIndexEntry
}

export async function discoverMoonSessions(
  moonConversationsDir: string
): Promise<{
  complete: boolean
  error: string
  items: DiscoveredSessionFile[]
}> {
  const indexFile = join(moonConversationsDir, "index.json")
  try {
    await access(indexFile)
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
    const raw = JSON.parse(await readFile(indexFile, "utf8")) as {
      conversations?: MoonIndexEntry[]
    }
    const list = Array.isArray(raw?.conversations) ? raw.conversations : []
    const items: DiscoveredSessionFile[] = []

    for (const entry of list) {
      if (!entry?.id || !entry?.sessionFile) continue
      const safe = await isSafeRealPathUnder(entry.sessionFile, [
        moonConversationsDir,
      ])
      if (!safe) continue
      try {
        const st = await stat(entry.sessionFile)
        if (!st.isFile()) continue
        items.push({
          id: `moon:${entry.id}`,
          nativeId: entry.id,
          sourcePath: entry.sessionFile,
          sourceVersion: `p${PARSER_VERSION}:${Math.floor(st.mtimeMs)}:${st.size}`,
          sizeBytes: st.size,
          meta: entry,
        })
      } catch {
        // File might have been deleted concurrently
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

export async function parseMoonSession(
  item: DiscoveredSessionFile,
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
  const streamed = await readJsonlLinesStreaming(item.sourcePath)
  const entries: PiEntry[] = []
  for (const line of streamed.lines) {
    try {
      const parsed = JSON.parse(line) as PiEntry
      if (parsed && typeof parsed.type === "string") {
        entries.push(parsed)
      }
    } catch {
      // Ignore incomplete trailing JSON line
    }
  }

  const branch = resolveActiveBranch(entries)
  const messages: MessageRecord[] = []
  const toolCalls: ToolCallRecord[] = []
  const turns: TurnRecord[] = []

  let currentModel = ""
  let turnIndex = 0
  let ordinal = 0
  let callIndex = 0
  let currentTurn: TurnRecord | null = null
  let currentBatch: Array<{
    call: ToolCallRecord
    entryId: string
    index: number
    argsObj: Record<string, unknown> | null
  }> = []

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

  const recordEditedFile = (turn: TurnRecord, edited: EditedFileEntry | null) => {
    if (!edited) return
    const rank = { confirmed: 3, failed: 2, attempted: 1 }
    const existing = turn.editedFiles.find((f) => f.path === edited.path)
    if (!existing) {
      turn.editedFiles.push(edited)
    } else if (rank[edited.status] > rank[existing.status]) {
      existing.status = edited.status
    }
  }

  for (const entry of branch) {
    const ts =
      typeof entry.timestamp === "string"
        ? entry.timestamp
        : item.meta.updatedAt || new Date().toISOString()

    if (entry.type === "model_change" && typeof entry.modelId === "string") {
      currentModel = entry.modelId
      continue
    }

    if (entry.type === "custom" && entry.customType === "moon-request") {
      currentBatch = []
      continue
    }

    if (entry.type === "message" && entry.message) {
      const role = entry.message.role
      if (role === "user") {
        flushTurn()
        const extracted = extractPiText(entry.message.content)
        const redacted = redactText(extracted.text)
        ordinal += 1
        const turn = ensureTurn(ts)
        turn.startOrdinal = ordinal
        turn.endOrdinal = ordinal
        turn.userSummary = redactAndClip(redacted, 240)
        messages.push({
          sessionId: item.id,
          ordinal,
          turnIndex: turn.turnIndex,
          role: "user",
          text: redacted,
          contentDigest: sha256Short(redacted),
          thinkingRef: "",
          thinkingText: "",
          model: currentModel,
          timestamp: ts,
          hasToolCalls: false,
          charLength: redacted.length,
        })
      } else if (role === "assistant") {
        const extracted = extractPiText(entry.message.content)
        const redactedText = redactText(extracted.text)
        const redactedThinking = redactText(extracted.thinking)
        const turn = ensureTurn(ts)
        ordinal += 1
        turn.endOrdinal = ordinal
        turn.endedAt = ts
        if (redactedText) {
          turn.assistantSummary = redactAndClip(redactedText, 320)
        }
        messages.push({
          sessionId: item.id,
          ordinal,
          turnIndex: turn.turnIndex,
          role: "assistant",
          text: redactedText,
          contentDigest: sha256Short(redactedText),
          thinkingRef: redactedThinking ? `ordinal:${ordinal}` : "",
          thinkingText: redactedThinking.slice(0, thinkingCapFor(ordinal)),
          model:
            typeof entry.message.model === "string"
              ? entry.message.model
              : currentModel,
          timestamp: ts,
          hasToolCalls: extracted.toolCalls.length > 0,
          charLength: redactedText.length,
        })

        currentBatch = []
        for (const [idx, tc] of extracted.toolCalls.entries()) {
          callIndex += 1
          const category = classifyToolCategory(tc.name)
          const callId = `t${turn.turnIndex}_o${ordinal}_i${idx}`
          const redactedInput = redactText(tc.rawArgs).slice(
            0,
            detailCapFor(callId)
          )
          const record: ToolCallRecord = {
            sessionId: item.id,
            callId,
            callIndex,
            nativeCallId: tc.id,
            turnIndex: turn.turnIndex,
            ordinal,
            toolName: tc.name,
            category,
            inputSummary: redactAndClip(tc.rawArgs, 200),
            status: "unknown",
            resultBytes: 0,
            detailDigest: sha256Short(redactedInput),
            inputFull: redactedInput,
            resultFull: "",
            sourceLocator: entry.id ?? "",
          }
          toolCalls.push(record)
          turn.toolCounts[category] = (turn.toolCounts[category] ?? 0) + 1
          currentBatch.push({
            call: record,
            entryId: entry.id ?? "",
            index: idx,
            argsObj: tc.arguments,
          })
          recordEditedFile(
            turn,
            extractEditedFileFromTool(tc.name, tc.arguments, "unknown")
          )
        }
      } else if (role === "toolResult") {
        const nativeId = entry.message.toolCallId ?? ""
        const toolName = entry.message.toolName ?? ""
        const matched = currentBatch.find(
          (b) =>
            b.call.nativeCallId === nativeId &&
            b.call.toolName === toolName &&
            b.call.status === "unknown"
        )
        if (matched) {
          const rawResult = extractToolResultText(entry.message.content)
          const redactedResult = redactText(rawResult)
          const status = entry.message.isError ? "error" : "ok"
          matched.call.status = status
          matched.call.resultBytes = Buffer.byteLength(redactedResult, "utf8")
          matched.call.resultFull = redactedResult.slice(
            0,
            detailCapFor(matched.call.callId)
          )
          matched.call.detailDigest = sha256Short(
            `${matched.call.inputFull}\n---\n${matched.call.resultFull}`
          )
          if (status === "error") {
            const t = ensureTurn(ts)
            t.hasError = true
          }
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

    if (
      entry.type === "custom" &&
      entry.customType === "moon-shell-result" &&
      entry.data
    ) {
      const data = entry.data
      const matched =
        typeof data.callEntryId === "string" && Number.isInteger(data.callIndex)
          ? currentBatch.find(
              (b) =>
                b.entryId === data.callEntryId && b.index === data.callIndex
            )
          : currentBatch.find(
              (b) =>
                b.call.nativeCallId === data.toolCallId &&
                b.call.toolName === data.toolName
            )
      if (matched) {
        const output =
          typeof data.output === "string"
            ? data.output
            : JSON.stringify(data)
        const redactedResult = redactText(output)
        const isErr = data.exitCode !== 0 && data.exitCode !== undefined
        matched.call.status = isErr ? "error" : "ok"
        matched.call.resultBytes = Buffer.byteLength(redactedResult, "utf8")
        matched.call.resultFull = redactedResult.slice(
          0,
          detailCapFor(matched.call.callId)
        )
        matched.call.detailDigest = sha256Short(
          `${matched.call.inputFull}\n---\n${matched.call.resultFull}`
        )
        if (isErr) {
          ensureTurn(ts).hasError = true
        }
      }
    }
  }

  flushTurn()

  const rawTitle =
    item.meta.title ||
    turns[0]?.userSummary ||
    item.meta.lastMessage ||
    ""
  const { title, titleSafe } = sanitizeTitle(rawTitle)
  const cwd = item.meta.cwd || ""
  const startedAt =
    item.meta.createdAt || turns[0]?.startedAt || new Date().toISOString()
  const updatedAt =
    item.meta.updatedAt ||
    turns[turns.length - 1]?.endedAt ||
    startedAt

  // Pure tail append must not change contentRevision of existing prefix
  const revisionAnchor =
    messages
      .slice(0, 2)
      .map((m) => `${m.ordinal}:${m.contentDigest}`)
      .join("|") || "empty"

  const lastAssistantMsg = [...messages]
    .reverse()
    .find((m) => m.role === "assistant" && m.text.trim())
  const lastAssistantPreview = lastAssistantMsg
    ? redactAndClip(lastAssistantMsg.text, 220)
    : ""
  const lastAssistantAt = lastAssistantMsg?.timestamp || ""

  return {
    session: {
      id: item.id,
      source: "moon",
      nativeId: item.nativeId,
      title,
      titleSafe,
      cwd,
      projectName: deriveProjectName(cwd),
      gitBranch: "",
      parentSessionId: "",
      startedAt,
      updatedAt,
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
      status: mapMoonStatus(item.meta.status),
      lastAssistantPreview,
      lastAssistantAt,
    },
    turns,
    messages,
    toolCalls,
    artifacts: [],
  }
}

export async function parseMoonL0(item: DiscoveredSessionFile): Promise<SessionRecord> {
  const { headLines, tailLines } = await readHeadTailJsonlLines(item.sourcePath)
  let rawTitle = item.meta.title || ""
  let startedAt = item.meta.createdAt || ""
  let updatedAt = item.meta.updatedAt || ""

  const scanText = (entry: PiEntry): { role: string; text: string } | null => {
    if (entry.type !== "message" || !entry.message) return null
    const role = entry.message.role || ""
    if (role !== "user" && role !== "assistant") return null
    const extracted = extractPiText(entry.message.content)
    return extracted.text ? { role, text: extracted.text } : null
  }

  for (const line of headLines) {
    try {
      const entry = JSON.parse(line) as PiEntry
      if (!startedAt && entry.timestamp) startedAt = entry.timestamp
      const msg = scanText(entry)
      if (!rawTitle && msg?.role === "user") rawTitle = msg.text
    } catch {
      // ignore
    }
  }

  const recentTurns: Array<{ user?: string; assistant?: string }> = []
  let cur: { user?: string; assistant?: string } | null = null
  let lastAssistantPreview = ""
  let lastAssistantAt = ""
  for (const line of tailLines) {
    try {
      const entry = JSON.parse(line) as PiEntry
      if (entry.timestamp) updatedAt = entry.timestamp
      const msg = scanText(entry)
      if (!msg) continue
      if (msg.role === "user") {
        if (cur) recentTurns.push(cur)
        cur = { user: redactAndClip(msg.text, 120) }
      } else {
        if (!cur) cur = {}
        cur.assistant = extractReplyPreview(msg.text, 120)
        lastAssistantPreview = extractReplyPreview(msg.text, 220)
        lastAssistantAt = entry.timestamp || updatedAt || ""
      }
    } catch {
      // ignore
    }
  }
  if (cur) recentTurns.push(cur)

  if (!rawTitle) rawTitle = recentTurns[0]?.user || item.meta.lastMessage || ""
  const { title, titleSafe } = sanitizeTitle(rawTitle)
  const cwd = item.meta.cwd || ""
  const fallbackPreview = item.meta.lastMessage
    ? redactAndClip(item.meta.lastMessage, 180)
    : ""

  return {
    id: item.id,
    source: "moon",
    nativeId: item.nativeId,
    title,
    titleSafe,
    cwd,
    projectName: deriveProjectName(cwd),
    gitBranch: "",
    parentSessionId: "",
    startedAt: startedAt || new Date().toISOString(),
    updatedAt: updatedAt || startedAt || new Date().toISOString(),
    turnCount: recentTurns.length,
    messageCount: 0,
    toolCallCount: 0,
    partialHistory: false,
    partialReason: "",
    contentRevision: sha256Short(item.sourceVersion, 12),
    sourcePath: item.sourcePath,
    sourceVersion: item.sourceVersion,
    indexedAt: new Date().toISOString(),
    syncedLevel: 0,
    recentPreview: formatRecentPreview(recentTurns) || fallbackPreview,
    status: mapMoonStatus(item.meta.status),
    lastAssistantPreview,
    lastAssistantAt,
  }
}
