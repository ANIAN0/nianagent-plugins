import { existsSync } from "node:fs"
import { access, readdir, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, extname, join, parse as parsePath } from "node:path"
import { isSafeRealPathUnder } from "../gate"
import { extractReplyPreview, redactAndClip, redactText, sanitizeTitle } from "../redact"
import {
  ArtifactRecord,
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
  MAX_RELOAD_DETAIL_CHARS,
  MAX_STORED_DETAIL_CHARS,
  PARSER_VERSION,
  formatRecentPreview,
  readHeadTailJsonlLines,
  readJsonlDelta,
  readJsonlLinesStreaming,
  sha256Short,
} from "../utils"

export interface DiscoveredAntigravitySession {
  id: string
  nativeId: string
  brainDir: string
  sourcePath: string
  sourceVersion: string
  sizeBytes: number
  artifactFiles: Array<{
    name: string
    path: string
    sizeBytes: number
    updatedAt: string
  }>
}

export function getAntigravityHome(): string {
  return process.env.ANTIGRAVITY_HOME || join(homedir(), ".gemini", "antigravity")
}

interface AgyTranscriptStep {
  step_index?: number
  source?: string
  type?: string
  status?: string
  created_at?: string
  content?: string
  thinking?: string
  model?: string
  tool_calls?: Array<{
    name?: string
    args?: Record<string, unknown>
  }>
  truncated_fields?: string[]
}

function parseSteps(lines: string[]): AgyTranscriptStep[] {
  const steps: AgyTranscriptStep[] = []
  for (const line of lines) {
    try {
      const obj = JSON.parse(line) as AgyTranscriptStep
      if (obj && typeof obj === "object") steps.push(obj)
    } catch {
      // ignore trailing incomplete line
    }
  }
  return steps
}

function cleanAgyUserRequest(raw: string): string {
  const m = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i)
  if (m) return m[1].trim()
  return raw
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "")
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, "")
    .trim()
}

export async function discoverAntigravitySessions(
  agyHome = getAntigravityHome()
): Promise<{
  complete: boolean
  error: string
  items: DiscoveredAntigravitySession[]
}> {
  const brainRoot = join(agyHome, "brain")
  try {
    await access(brainRoot)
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
    const entries = await readdir(brainRoot, { withFileTypes: true })
    const items: DiscoveredAntigravitySession[] = []

    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const nativeId = entry.name
      if (nativeId.startsWith(".")) continue
      const sessionBrainDir = join(brainRoot, nativeId)
      const transcriptPath = join(
        sessionBrainDir,
        ".system_generated",
        "logs",
        "transcript.jsonl"
      )
      const safe = await isSafeRealPathUnder(transcriptPath, [brainRoot])
      if (!safe) continue

      let st
      try {
        st = await stat(transcriptPath)
        if (!st.isFile()) continue
      } catch {
        continue
      }

      const artifactFiles: DiscoveredAntigravitySession["artifactFiles"] = []
      try {
        const brainFiles = await readdir(sessionBrainDir, { withFileTypes: true })
        for (const bf of brainFiles) {
          if (!bf.isFile() || !bf.name.endsWith(".md")) continue
          const artPath = join(sessionBrainDir, bf.name)
          const artSafe = await isSafeRealPathUnder(artPath, [sessionBrainDir])
          if (!artSafe) continue
          try {
            const ast = await stat(artPath)
            artifactFiles.push({
              name: bf.name,
              path: artPath,
              sizeBytes: ast.size,
              updatedAt: new Date(ast.mtimeMs).toISOString(),
            })
          } catch {
            // ignore
          }
        }
      } catch {
        // ignore
      }

      const artSig = artifactFiles
        .map((a) => `${a.name}:${a.sizeBytes}`)
        .sort()
        .join(",")

      items.push({
        id: `antigravity:${nativeId}`,
        nativeId,
        brainDir: sessionBrainDir,
        sourcePath: transcriptPath,
        sourceVersion: `p${PARSER_VERSION}:${Math.floor(st.mtimeMs)}:${st.size}:${sha256Short(artSig, 8)}:time2`,
        sizeBytes: st.size,
        artifactFiles,
      })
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

export async function parseAntigravitySession(
  item: DiscoveredAntigravitySession,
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
  const steps = parseSteps(streamed.lines)
  if (fullDetailCallId || fullThinkingOrdinal !== undefined) {
    const fullPath = join(item.brainDir, ".system_generated", "logs", "transcript_full.jsonl")
    if (await isSafeRealPathUnder(fullPath, [item.brainDir])) {
      const full = await readJsonlLinesStreaming(fullPath)
      const byIndex = new Map(parseSteps(full.lines).map(step => [step.step_index, step]))
      for (const step of steps) {
        if (step.step_index === undefined || !step.truncated_fields?.length) continue
        const original = byIndex.get(step.step_index)
        if (!original || original.type !== step.type || original.source !== step.source) continue
        step.truncated_fields = step.truncated_fields.filter(field => {
          if (original.truncated_fields?.includes(field)) return true
          if (field === "thinking" || field === "content") {
            if (typeof original[field] !== "string") return true
            step[field] = original[field]
          } else if (field.startsWith("tool_calls") && original.tool_calls) {
            step.tool_calls = original.tool_calls
          } else {
            return true
          }
          return false
        })
      }
    }
  }

  steps.sort((a, b) => (a.step_index ?? 0) - (b.step_index ?? 0))

  const turns: TurnRecord[] = []
  const messages: MessageRecord[] = []
  const toolCalls: ToolCallRecord[] = []

  let turnIndex = 0
  let ordinal = 0
  let callIndex = 0
  let currentTurn: TurnRecord | null = null
  const pendingCalls: Array<{
    call: ToolCallRecord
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
    if (!existing) turn.editedFiles.push(edited)
    else if (rank[edited.status] > rank[existing.status]) {
      existing.status = edited.status
    }
  }

  const fileTime = new Date(Number(item.sourceVersion.split(":")[1])).toISOString()
  let firstTimestamp = ""
  let lastTimestamp = ""
  let cwdHint = ""

  for (const step of steps) {
    if (step.created_at) {
      firstTimestamp ||= step.created_at
      lastTimestamp = step.created_at
    }
    const ts = lastTimestamp || fileTime

    if (step.source === "USER_EXPLICIT" || step.type === "USER_INPUT") {
      flushTurn()
      pendingCalls.length = 0
      const cleaned = cleanAgyUserRequest(step.content || "")
      if (!cleaned) continue
      const redacted = redactText(cleaned)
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
        model: "",
        timestamp: ts,
        hasToolCalls: false,
        charLength: redacted.length,
      })
      continue
    }

    if (step.source === "MODEL" && step.type === "PLANNER_RESPONSE") {
      const turn = ensureTurn(ts)
      const redactedText = redactText(step.content || "")
      const redactedThinking = redactText(step.thinking || "")
      const hasCalls = Array.isArray(step.tool_calls) && step.tool_calls.length > 0

      const thinkingTruncated = step.truncated_fields?.includes("thinking")
      if (redactedText || redactedThinking || thinkingTruncated || hasCalls) {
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
          text: redactedText || "",
          contentDigest: sha256Short(redactedText || "tool_step"),
          thinkingRef: redactedThinking || thinkingTruncated ? `ordinal:${ordinal}` : "",
          thinkingTruncated,
          thinkingText: redactedThinking.slice(0, thinkingCapFor(ordinal)),
          model: step.model || "",
          timestamp: ts,
          hasToolCalls: hasCalls,
          charLength: redactedText.length,
        })
      }

      if (hasCalls) {
        for (const [idx, tc] of step.tool_calls!.entries()) {
          const toolName = tc.name || "tool"
          const argsObj =
            tc.args && typeof tc.args === "object" && !Array.isArray(tc.args)
              ? tc.args
              : null
          if (!cwdHint && argsObj) {
            const p =
              argsObj.Path ??
              argsObj.TargetFile ??
              argsObj.DirectoryPath ??
              argsObj.SearchDirectory
            if (typeof p === "string" && /^[a-zA-Z]:[\\/]|^\//.test(p)) {
              const inferred = inferAgyProjectRoot(p)
              if (inferred) cwdHint = inferred
            }
          }
          const rawArgs = argsObj ? JSON.stringify(argsObj) : "{}"
          callIndex += 1
          const category = classifyToolCategory(toolName)
          const callId = `t${turn.turnIndex}_o${Math.max(1, ordinal)}_i${idx}`
          const redactedInput = redactText(rawArgs).slice(0, detailCapFor(callId))
          const record: ToolCallRecord = {
            sessionId: item.id,
            callId,
            callIndex,
            nativeCallId: `${step.step_index ?? 0}:${idx}`,
            turnIndex: turn.turnIndex,
            ordinal: Math.max(1, ordinal),
            toolName,
            category,
            inputSummary: redactAndClip(rawArgs, 200),
            status: "unknown",
            resultBytes: 0,
            detailDigest: sha256Short(redactedInput),
            detailTruncated: step.truncated_fields?.some(field => field.startsWith("tool_calls")),
            inputFull: redactedInput,
            resultFull: "",
            sourceLocator: String(step.step_index ?? ""),
          }
          toolCalls.push(record)
          turn.toolCounts[category] = (turn.toolCounts[category] ?? 0) + 1
          pendingCalls.push({ call: record, argsObj })
          recordEditedFile(
            turn,
            extractEditedFileFromTool(toolName, argsObj, "unknown")
          )
        }
      }
      continue
    }

    if (step.source === "MODEL" && step.type === "GENERIC") {
      const next = pendingCalls.shift()
      if (next) {
        const rawOut = step.content || ""
        const redactedOut = redactText(rawOut)
        const isErr =
          step.status === "ERROR" ||
          /Command exited with code [1-9]/.test(rawOut) ||
          rawOut.startsWith("Error:")
        const status = isErr ? "error" : "ok"
        next.call.status = status
        if (step.truncated_fields?.includes("content")) next.call.detailTruncated = true
        next.call.resultBytes = Buffer.byteLength(redactedOut, "utf8")
        next.call.resultFull = redactedOut.slice(0, detailCapFor(next.call.callId))
        next.call.detailDigest = sha256Short(
          `${next.call.inputFull}\n---\n${next.call.resultFull}`
        )
        if (isErr) ensureTurn(ts).hasError = true
        recordEditedFile(
          ensureTurn(ts),
          extractEditedFileFromTool(next.call.toolName, next.argsObj, status)
        )
      }
    }
  }

  flushTurn()

  const artifacts: ArtifactRecord[] = item.artifactFiles.map((af) => ({
    sessionId: item.id,
    artifactId: `art_${sha256Short(af.name, 12)}`,
    name: af.name,
    relPath: af.name,
    kind: "markdown",
    sizeBytes: af.sizeBytes,
    updatedAt: af.updatedAt,
    sourcePath: af.path,
  }))

  const rawTitle = turns[0]?.userSummary || item.artifactFiles[0]?.name || ""
  const { title, titleSafe } = sanitizeTitle(rawTitle)
  const revisionAnchor =
    messages
      .slice(0, 2)
      .map((m) => `${m.ordinal}:${m.contentDigest}`)
      .join("|") || "empty"

  return {
    session: {
      id: item.id,
      source: "antigravity",
      nativeId: item.nativeId,
      title,
      titleSafe,
      cwd: cwdHint,
      projectName: deriveProjectName(cwdHint),
      gitBranch: "",
      parentSessionId: "",
      startedAt: firstTimestamp || fileTime,
      updatedAt: lastTimestamp || fileTime,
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
    artifacts,
  }
}

const agyProjectRootCache = new Map<string, string>()

function inferAgyProjectRoot(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, "/").replace(/\/+$/, "")
  const cached = agyProjectRootCache.get(normalized)
  if (cached !== undefined) return cached
  const markers = [".git", "package.json", "Cargo.toml", "go.mod", "pyproject.toml"]
  let current = extname(normalized) ? dirname(normalized) : normalized
  const root = parsePath(current).root.replace(/\\/g, "/").replace(/\/+$/, "")
  for (let depth = 0; depth < 8 && current && current !== root; depth += 1) {
    for (const marker of markers) {
      try {
        if (existsSync(join(current, marker))) {
          const found = current.replace(/\\/g, "/")
          agyProjectRootCache.set(normalized, found)
          return found
        }
      } catch {
        // ignore fs permission errors
      }
    }
    const parent = dirname(current).replace(/\\/g, "/").replace(/\/+$/, "")
    if (parent === current) break
    current = parent
  }
  const fallback = normalized.split("/").slice(0, 4).join("/")
  agyProjectRootCache.set(normalized, fallback)
  return fallback
}

function isAgyUserStep(step: { type?: string; source?: string }): boolean {
  return (
    step.source === "USER_EXPLICIT" ||
    step.type === "USER_INPUT" ||
    step.type === "CORTEX_STEP_TYPE_USER_INPUT" ||
    step.source === "USER"
  )
}

interface AgyTailState {
  byteOffset: number
  stamp: string
  rawTitle: string
  cwdHint: string
  firstTimestamp: string
  lastTimestamp: string
  recentTurns: Array<{ user?: string; assistant?: string }>
  cur: { user?: string; assistant?: string } | null
  lastAssistantPreview: string
  lastAssistantAt: string
  lastStepRunning: boolean
  lastStepIsUser: boolean
}

const AGY_TAIL_CACHE_MAX = 200
const agyTailCache = new Map<string, AgyTailState>()

function applyAgyTailSteps(state: AgyTailState, steps: ReturnType<typeof parseSteps>): void {
  for (const step of steps) {
    if (!state.firstTimestamp && step.created_at) state.firstTimestamp = step.created_at
    if (step.created_at) state.lastTimestamp = step.created_at
    if (!state.cwdHint && Array.isArray(step.tool_calls)) {
      for (const tc of step.tool_calls) {
        const p =
          tc.args?.Path ?? tc.args?.TargetFile ?? tc.args?.DirectoryPath ?? tc.args?.SearchDirectory
        if (typeof p === "string" && /^[a-zA-Z]:[\\/]|^\//.test(p)) {
          state.cwdHint = inferAgyProjectRoot(p)
          break
        }
      }
    }
    const statusStr = String(step.status ?? "").toUpperCase()
    const hasToolCalls = Array.isArray(step.tool_calls) && step.tool_calls.length > 0
    const stepActive =
      statusStr.includes("RUNNING") ||
      statusStr.includes("PENDING") ||
      statusStr.includes("GENERATING") ||
      statusStr.includes("WAITING")
    const isUser = isAgyUserStep(step)
    if (isUser) {
      const cleaned = cleanAgyUserRequest(step.content ?? "")
      if (cleaned) {
        if (!state.rawTitle) state.rawTitle = cleaned
        if (state.cur) {
          state.recentTurns.push(state.cur)
          if (state.recentTurns.length > 8) state.recentTurns.shift()
        }
        state.cur = { user: redactAndClip(cleaned, 120) }
        state.lastStepIsUser = true
        state.lastStepRunning = false
      }
    } else if (hasToolCalls || stepActive) {
      // A step with tool_calls (even if it also has narration content) is an
      // intermediate action step, not the final turn reply.
      state.lastStepRunning = true
      state.lastStepIsUser = false
    } else if (step.content?.trim()) {
      const text = extractReplyPreview(step.content, 220)
      if (!state.cur) state.cur = {}
      state.cur.assistant = extractReplyPreview(step.content, 120)
      if (text) {
        state.lastAssistantPreview = text
        state.lastAssistantAt = step.created_at || state.lastTimestamp || ""
      }
      state.lastStepRunning = false
      state.lastStepIsUser = false
    }
  }
}

export async function parseAntigravityL0(
  item: DiscoveredAntigravitySession
): Promise<SessionRecord> {
  let state: AgyTailState | undefined
  const cached = agyTailCache.get(item.sourcePath)
  if (cached) {
    const delta = await readJsonlDelta(item.sourcePath, cached.byteOffset, cached.stamp)
    if (!delta.reset) {
      cached.byteOffset = delta.nextOffset
      cached.stamp = delta.stamp
      if (delta.lines.length > 0) {
        applyAgyTailSteps(cached, parseSteps(delta.lines))
      }
      state = cached
    } else {
      agyTailCache.delete(item.sourcePath)
    }
  }

  if (!state) {
    const { headLines, tailLines, size, stamp } = await readHeadTailJsonlLines(item.sourcePath)
    const headSteps = parseSteps(headLines)
    const tailSteps = tailLines === headLines ? headSteps : parseSteps(tailLines)

    state = {
      byteOffset: size,
      stamp,
      rawTitle: "",
      cwdHint: "",
      firstTimestamp: "",
      lastTimestamp: "",
      recentTurns: [],
      cur: null,
      lastAssistantPreview: "",
      lastAssistantAt: "",
      lastStepRunning: false,
      lastStepIsUser: false,
    }
    for (const step of headSteps) {
      if (!state.firstTimestamp && step.created_at) state.firstTimestamp = step.created_at
      if (!state.rawTitle && isAgyUserStep(step)) {
        const cleaned = cleanAgyUserRequest(step.content ?? "")
        if (cleaned) state.rawTitle = cleaned
      }
      if (!state.cwdHint && Array.isArray(step.tool_calls)) {
        for (const tc of step.tool_calls) {
          const p =
            tc.args?.Path ?? tc.args?.TargetFile ?? tc.args?.DirectoryPath ?? tc.args?.SearchDirectory
          if (typeof p === "string" && /^[a-zA-Z]:[\\/]|^\//.test(p)) {
            state.cwdHint = inferAgyProjectRoot(p)
            break
          }
        }
      }
    }
    applyAgyTailSteps(state, tailSteps)
    if (agyTailCache.size >= AGY_TAIL_CACHE_MAX) {
      const oldestKey = agyTailCache.keys().next().value
      if (oldestKey !== undefined) agyTailCache.delete(oldestKey)
    }
    agyTailCache.set(item.sourcePath, state)
  }

  const recentTurnsSnapshot = state.cur ? [...state.recentTurns, state.cur] : state.recentTurns
  const mtimeMs = Number(item.sourceVersion.split(":")[1] || 0)
  const fileTime = new Date(mtimeMs).toISOString()
  const recentlyModified = mtimeMs > 0 && Date.now() - mtimeMs < 120_000
  const status: "idle" | "running" | "completed" =
    recentlyModified && (state.lastStepRunning || state.lastStepIsUser)
      ? "running"
      : state.lastAssistantPreview
        ? "completed"
        : "idle"

  const effectiveRawTitle =
    state.rawTitle || recentTurnsSnapshot[0]?.user || item.artifactFiles[0]?.name || ""
  const { title, titleSafe } = sanitizeTitle(effectiveRawTitle)
  return {
    id: item.id,
    source: "antigravity",
    nativeId: item.nativeId,
    title,
    titleSafe,
    cwd: state.cwdHint,
    projectName: deriveProjectName(state.cwdHint),
    gitBranch: "",
    parentSessionId: "",
    startedAt: state.firstTimestamp || fileTime,
    updatedAt: state.lastTimestamp || fileTime,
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
    recentPreview: formatRecentPreview(recentTurnsSnapshot),
    status,
    lastAssistantPreview: state.lastAssistantPreview,
    lastAssistantAt: state.lastAssistantAt,
  }
}
