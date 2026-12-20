import { sessionPath } from "@/sessions/session-path"
import { readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { SessionPolicyGate, isSafeRealPathUnder } from "./gate"
import { SessionIndexer } from "./indexer"
import { getAntigravityHome } from "./providers/antigravity"
import { redactText } from "./redact"
import { SessionIndexStore } from "./store/interface"
import { SessionServiceError, SessionSource } from "./types"
import { MAX_STORED_DETAIL_CHARS, sha256Short } from "./utils"

const MAX_RESPONSE_BYTES = 16384 // 16 KiB hard budget
const CURSOR_PLACEHOLDER = "x".repeat(320)
const CONTENT_ORIGIN = "read_only_local_transcript" as const

function readState(
  source_revision: string,
  stale: boolean | undefined,
  stale_refreshing: boolean
) {
  return {
    source_revision,
    ...(stale ? { stale: true, stale_refreshing, retryable: true } : {}),
  }
}
interface ListCursorPayload {
  v: 1
  kind: "list" | "outline" | "messages" | "tools"
  sessionId?: string
  filtersHash: string
  lastKey: string | number
  snapshotMaxKey: string | number
  snapshotDigest?: string
  fileOffset?: number
  artifactOffset?: number
}

interface BodyCursorPayload {
  v: 1
  sessionId: string
  targetType: "message" | "tool_call" | "artifact" | "thinking"
  targetKey: string | number
  contentDigest: string
  charOffset: number
}

function encodeCursor(payload: object): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")
}

function decodeCursor<T extends { v?: number }>(raw: string): T {
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8")
    ) as T
    if (!parsed || typeof parsed !== "object" || parsed.v !== 1) {
      throw new Error("invalid")
    }
    return parsed
  } catch {
    throw new SessionServiceError(
      "invalid_cursor",
      "分页游标无效或已损坏。",
      400
    )
  }
}

function clipUtf8Safe(
  text: string,
  maxChars: number
): {
  slice: string
  nextOffset: number
  truncated: boolean
} {
  if (text.length <= maxChars) {
    return { slice: text, nextOffset: text.length, truncated: false }
  }
  let end = maxChars
  // Avoid splitting surrogate pair
  const code = text.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) {
    end -= 1
  }
  if (end <= 0) end = Math.min(text.length, 1)
  return {
    slice: text.slice(0, end),
    nextOffset: end,
    truncated: end < text.length,
  }
}

function byteLen(obj: unknown): number {
  return Buffer.byteLength(JSON.stringify(obj), "utf8")
}

export class LayeredSessionReader {
  private readonly store: SessionIndexStore
  private readonly gate: SessionPolicyGate
  private readonly indexer: SessionIndexer
  private readonly port: number

  constructor(options: {
    store: SessionIndexStore
    gate: SessionPolicyGate
    indexer: SessionIndexer
    port: number
  }) {
    this.store = options.store
    this.gate = options.gate
    this.indexer = options.indexer
    this.port = options.port
  }

  private webUrl(sessionId: string): string {
    return `http://127.0.0.1:${this.port}${sessionPath(sessionId)}`
  }

  async listSessions(input: {
    source?: SessionSource
    project?: string
    query?: string
    since?: string
    current_session_id?: string
    limit?: number
    cursor?: string
  }) {
    await this.indexer.ensureRecentFresh()
    const policy = this.gate.getSnapshot()
    const limit = Math.max(1, Math.min(50, input.limit ?? 15))
    const filtersHash = sha256Short(
      JSON.stringify({
        source: input.source ?? "",
        project: input.project ?? "",
        query: input.query ?? "",
        since: input.since ?? "",
        current: input.current_session_id ?? "",
      }),
      12
    )

    let internalCursor: string | undefined
    if (input.cursor) {
      const c = decodeCursor<ListCursorPayload>(input.cursor)
      if (c.kind !== "list" || c.filtersHash !== filtersHash) {
        throw new SessionServiceError(
          "invalid_cursor",
          "列表游标与当前筛选条件不匹配。",
          400
        )
      }
      internalCursor = Buffer.from(
        JSON.stringify({ updatedAt: c.lastKey, id: c.snapshotMaxKey }),
        "utf8"
      ).toString("base64url")
    }

    const res = this.store.listSessions(
      {
        source: input.source,
        project: input.project,
        query: input.query,
        since: input.since,
        currentSessionId: input.current_session_id,
        limit,
        cursor: internalCursor,
      },
      policy
    )

    const mapped = res.items.map((item) => ({
      session_id: item.session.id,
      source: item.session.source,
      title: item.session.titleSafe ? item.session.title : "未命名会话",
      project: item.session.projectName,
      cwd: item.session.cwd,
      updated_at: item.session.updatedAt,
      turn_count: item.session.turnCount,
      partial_history: item.session.partialHistory,
      ...(item.snippet ? { snippet: item.snippet } : {}),
      ...(item.matchOrdinal !== undefined
        ? { match_ordinal: item.matchOrdinal }
        : {}),
      web_url: this.webUrl(item.session.id),
    }))

    // Enforce 16 KiB final serialized budget using the actual response object
    const kept = [...mapped]
    let omitted = 0
    const buildListResponse = () => {
      const hasNext = res.hasMore || omitted > 0
      const last = kept[kept.length - 1]
      const nextCursor =
        hasNext && last
          ? encodeCursor({
              v: 1,
              kind: "list",
              filtersHash,
              lastKey: last.updated_at,
              snapshotMaxKey: last.session_id,
            } satisfies ListCursorPayload)
          : undefined
      return {
        content_origin: CONTENT_ORIGIN,
        sessions: kept,
        ...(omitted > 0 ? { omitted } : {}),
        ...(nextCursor ? { next_cursor: nextCursor } : {}),
      }
    }
    while (
      kept.length > 1 &&
      byteLen(buildListResponse()) > MAX_RESPONSE_BYTES
    ) {
      kept.pop()
      omitted += 1
    }

    return buildListResponse()
  }

  async getSessionOutline(input: {
    session_id: string
    turn_from?: number
    limit?: number
    cursor?: string
  }) {
    const { session, stale, staleRefreshing } =
      await this.indexer.resolveAndRefreshSession(input.session_id, {
        minLevel: 2,
      })
    const limit = Math.max(1, Math.min(100, input.limit ?? 40))
    let turnFrom = Math.max(1, input.turn_from ?? 1)
    let fileOffset = 0
    let artifactOffset = 0
    let snapshotMaxTurn: number
    let snapshotDigest: string

    if (input.cursor) {
      const c = decodeCursor<ListCursorPayload>(input.cursor)
      if (c.kind !== "outline" || c.sessionId !== session.id) {
        throw new SessionServiceError("invalid_cursor", "大纲游标无效。", 400)
      }
      snapshotMaxTurn = Number(c.snapshotMaxKey)
      const currentDigest = this.store.computePrefixDigest(
        session.id,
        "outline",
        snapshotMaxTurn
      )
      if (c.snapshotDigest !== currentDigest) {
        throw new SessionServiceError(
          "source_changed",
          "原会话历史分支或内容已变更，请从头重新读取大纲。",
          409
        )
      }
      turnFrom = Number(c.lastKey)
      fileOffset = Math.max(0, Number(c.fileOffset ?? 0))
      artifactOffset = Math.max(0, Number(c.artifactOffset ?? 0))
      snapshotDigest = currentDigest
    } else {
      snapshotMaxTurn = session.turnCount
      snapshotDigest = this.store.computePrefixDigest(
        session.id,
        "outline",
        snapshotMaxTurn
      )
    }

    const outline = this.store.getOutline(
      session.id,
      turnFrom,
      limit,
      snapshotMaxTurn
    )
    if (!outline) {
      throw new SessionServiceError(
        "session_not_found",
        "未找到会话大纲。",
        404
      )
    }

    const allTurns = outline.turns.map((t) => ({
      turn_index: t.turnIndex,
      start_ordinal: t.startOrdinal,
      end_ordinal: t.endOrdinal,
      user_summary: t.userSummary,
      assistant_summary: t.assistantSummary,
      tool_counts: t.toolCounts,
      has_error: t.hasError,
    }))
    const allArtifacts = outline.artifacts.map((a) => ({
      artifact_id: a.artifactId,
      name: a.name,
      kind: a.kind,
      size_bytes: a.sizeBytes,
    }))
    const allEditedFiles = outline.editedFiles

    const keptFiles = allEditedFiles.slice(fileOffset)
    const keptArtifacts = allArtifacts.slice(artifactOffset)
    const keptTurns = [...allTurns]

    const baseMeta = {
      content_origin: CONTENT_ORIGIN,
      session_id: session.id,
      ...readState(session.sourceVersion, stale, staleRefreshing),
      source: session.source,
      title: session.titleSafe ? session.title : "未命名会话",
      project: session.projectName,
      cwd: session.cwd,
      started_at: session.startedAt,
      updated_at: session.updatedAt,
      total_turns: outline.totalTurns,
      total_artifacts: allArtifacts.length,
      total_edited_files: allEditedFiles.length,
      partial_history: session.partialHistory,
      ...(session.partialReason
        ? { partial_reason: session.partialReason }
        : {}),

      web_url: this.webUrl(session.id),
    }

    let omittedTurns = 0
    let omittedArtifacts = 0
    let omittedFiles = 0

    const buildProbe = (withCursor: boolean) => ({
      ...baseMeta,
      edited_files: keptFiles,
      artifacts: keptArtifacts,
      turns: keptTurns,
      ...(omittedTurns + omittedArtifacts + omittedFiles > 0
        ? {
            omitted: omittedTurns + omittedArtifacts + omittedFiles,
            ...(omittedTurns > 0 ? { omitted_turns: omittedTurns } : {}),
            ...(omittedArtifacts > 0
              ? { omitted_artifacts: omittedArtifacts }
              : {}),
            ...(omittedFiles > 0 ? { omitted_files: omittedFiles } : {}),
          }
        : {}),
      ...(withCursor ? { next_cursor: CURSOR_PLACEHOLDER } : {}),
    })

    // Strictly fit within 16 KiB: trim turns -> artifacts -> edited_files while keeping >= 1 item overall
    while (byteLen(buildProbe(true)) > MAX_RESPONSE_BYTES) {
      const totalKept =
        keptTurns.length + keptArtifacts.length + keptFiles.length
      if (totalKept <= 1) break
      if (keptTurns.length > 0) {
        keptTurns.pop()
        omittedTurns += 1
      } else if (keptArtifacts.length > 0) {
        keptArtifacts.pop()
        omittedArtifacts += 1
      } else if (keptFiles.length > 0) {
        keptFiles.pop()
        omittedFiles += 1
      }
    }

    const nextFileOffset = fileOffset + keptFiles.length
    const nextArtifactOffset = artifactOffset + keptArtifacts.length
    const nextTurnFrom =
      keptTurns.length > 0
        ? keptTurns[keptTurns.length - 1].turn_index + 1
        : turnFrom

    const hasMoreFiles = nextFileOffset < allEditedFiles.length
    const hasMoreArtifacts = nextArtifactOffset < allArtifacts.length
    const hasMoreTurns =
      outline.hasMore ||
      omittedTurns > 0 ||
      (keptTurns.length === 0 && allTurns.length > 0)
    const hasNext = hasMoreFiles || hasMoreArtifacts || hasMoreTurns

    const nextCursor = hasNext
      ? encodeCursor({
          v: 1,
          kind: "outline",
          sessionId: session.id,
          filtersHash: "outline",
          lastKey: nextTurnFrom,
          snapshotMaxKey: snapshotMaxTurn,
          snapshotDigest,
          fileOffset: nextFileOffset,
          artifactOffset: nextArtifactOffset,
        } satisfies ListCursorPayload)
      : undefined

    const omitted = omittedTurns + omittedArtifacts + omittedFiles
    return {
      ...baseMeta,
      edited_files: keptFiles,
      artifacts: keptArtifacts,
      turns: keptTurns,
      ...(omitted > 0
        ? {
            omitted,
            ...(omittedTurns > 0 ? { omitted_turns: omittedTurns } : {}),
            ...(omittedArtifacts > 0
              ? { omitted_artifacts: omittedArtifacts }
              : {}),
            ...(omittedFiles > 0 ? { omitted_files: omittedFiles } : {}),
          }
        : {}),
      ...(nextCursor ? { next_cursor: nextCursor } : {}),
    }
  }

  async getSessionMessages(input: {
    session_id: string
    from_ordinal?: number
    turn_from?: number
    turn_to?: number
    direction?: "asc" | "desc"
    limit?: number
    max_chars_per_message?: number
    cursor?: string
    body_cursor?: string
  }) {
    const { session, stale, staleRefreshing } =
      await this.indexer.resolveAndRefreshSession(input.session_id, {
        minLevel: 1,
      })

    // Mode A: single oversized message continuation via body_cursor
    if (input.body_cursor) {
      const bc = decodeCursor<BodyCursorPayload>(input.body_cursor)
      if (bc.targetType !== "message" || bc.sessionId !== session.id) {
        throw new SessionServiceError(
          "invalid_cursor",
          "正文续读游标无效。",
          400
        )
      }
      const msg = this.store.getMessageByOrdinal(
        session.id,
        Number(bc.targetKey)
      )
      if (!msg || msg.contentDigest !== bc.contentDigest) {
        throw new SessionServiceError(
          "source_changed",
          "目标消息内容已变化，请重新获取。",
          409
        )
      }
      const maxChars = Math.max(
        200,
        Math.min(12000, input.max_chars_per_message ?? 4000)
      )
      const remaining = msg.text.slice(bc.charOffset)
      let stepChars = Math.min(maxChars, remaining.length)
      let clipped = clipUtf8Safe(remaining, stepChars)
      const buildBodyResponse = () => {
        const nextBodyCursor = clipped.truncated
          ? encodeCursor({
              v: 1,
              sessionId: session.id,
              targetType: "message",
              targetKey: msg.ordinal,
              contentDigest: msg.contentDigest,
              charOffset: bc.charOffset + clipped.nextOffset,
            } satisfies BodyCursorPayload)
          : undefined
        return {
          content_origin: CONTENT_ORIGIN,
          session_id: session.id,
          ...readState(session.sourceVersion, stale, staleRefreshing),
          content_revision: session.contentRevision,
          messages: [
            {
              ordinal: msg.ordinal,
              turn_index: msg.turnIndex,
              role: msg.role,
              content: clipped.slice,
              char_length: msg.charLength,
              truncated: clipped.truncated,
              ...(nextBodyCursor ? { body_cursor: nextBodyCursor } : {}),
            },
          ],
        }
      }
      while (
        stepChars > 64 &&
        byteLen(buildBodyResponse()) > MAX_RESPONSE_BYTES
      ) {
        stepChars = Math.max(64, Math.floor(stepChars * 0.85))
        clipped = clipUtf8Safe(remaining, stepChars)
      }

      return buildBodyResponse()
    }

    // Mode B: paginated message list
    const direction = input.direction === "desc" ? "desc" : "asc"
    const limit = Math.max(1, Math.min(50, input.limit ?? 12))
    const maxCharsPerMsg = Math.max(
      200,
      Math.min(12000, input.max_chars_per_message ?? 2000)
    )
    let fromOrdinal = input.from_ordinal
    const turnFrom = input.turn_from
    const turnTo = input.turn_to
    let snapshotMaxOrdinal: number
    let snapshotDigest: string

    const filtersHash = sha256Short(
      JSON.stringify({
        direction,
        turnFrom: turnFrom ?? null,
        turnTo: turnTo ?? null,
      }),
      12
    )

    if (input.cursor) {
      const c = decodeCursor<ListCursorPayload>(input.cursor)
      if (
        c.kind !== "messages" ||
        c.sessionId !== session.id ||
        c.filtersHash !== filtersHash
      ) {
        throw new SessionServiceError(
          "invalid_cursor",
          "消息分页游标无效。",
          400
        )
      }
      snapshotMaxOrdinal = Number(c.snapshotMaxKey)
      const currentDigest = this.store.computePrefixDigest(
        session.id,
        "messages",
        snapshotMaxOrdinal
      )
      if (c.snapshotDigest !== currentDigest) {
        throw new SessionServiceError(
          "source_changed",
          "原会话历史分支或内容已变更，请重新读取。",
          409
        )
      }
      const lastOrdinal = Number(c.lastKey)
      fromOrdinal = direction === "asc" ? lastOrdinal + 1 : lastOrdinal - 1
      snapshotDigest = currentDigest
    } else {
      snapshotMaxOrdinal = session.messageCount
      snapshotDigest = this.store.computePrefixDigest(
        session.id,
        "messages",
        snapshotMaxOrdinal
      )
    }

    const page = this.store.getMessages(session.id, {
      fromOrdinal,
      turnFrom,
      turnTo,
      direction,
      limit,
      snapshotMaxOrdinal,
    })
    if (!page) {
      throw new SessionServiceError("session_not_found", "未找到会话。", 404)
    }

    const formatted = page.messages.map((m) => {
      const clipped = clipUtf8Safe(m.text, maxCharsPerMsg)
      const bodyCursor = clipped.truncated
        ? encodeCursor({
            v: 1,
            sessionId: session.id,
            targetType: "message",
            targetKey: m.ordinal,
            contentDigest: m.contentDigest,
            charOffset: clipped.nextOffset,
          } satisfies BodyCursorPayload)
        : undefined
      return {
        ordinal: m.ordinal,
        turn_index: m.turnIndex,
        role: m.role,
        content: clipped.slice,
        char_length: m.charLength,
        truncated: clipped.truncated,
        ...(bodyCursor ? { body_cursor: bodyCursor } : {}),
      }
    })

    // Enforce 16 KiB budget; always keep at least 1 message
    const kept = [...formatted]
    let omitted = 0
    while (kept.length > 1) {
      const probe = {
        content_origin: CONTENT_ORIGIN,
        session_id: session.id,
        ...readState(session.sourceVersion, stale, staleRefreshing),
        content_revision: session.contentRevision,
        messages: kept,
        omitted,
        next_cursor: CURSOR_PLACEHOLDER,
      }
      if (byteLen(probe) <= MAX_RESPONSE_BYTES) break
      kept.pop()
      omitted += 1
    }

    // If single message still exceeds 16 KiB, shrink its content
    if (kept.length === 1) {
      const firstMsg = page.messages[0]
      let budgetChars = kept[0].content.length
      while (budgetChars > 200) {
        const probe = {
          content_origin: CONTENT_ORIGIN,
          session_id: session.id,
          ...readState(session.sourceVersion, stale, staleRefreshing),
          content_revision: session.contentRevision,
          messages: kept,
          next_cursor: CURSOR_PLACEHOLDER,
        }
        if (byteLen(probe) <= MAX_RESPONSE_BYTES) break
        budgetChars = Math.floor(budgetChars * 0.7)
        const clipped = clipUtf8Safe(firstMsg.text, budgetChars)
        kept[0] = {
          ...kept[0],
          content: clipped.slice,
          truncated: clipped.truncated,
          ...(clipped.truncated
            ? {
                body_cursor: encodeCursor({
                  v: 1,
                  sessionId: session.id,
                  targetType: "message",
                  targetKey: firstMsg.ordinal,
                  contentDigest: firstMsg.contentDigest,
                  charOffset: clipped.nextOffset,
                } satisfies BodyCursorPayload),
              }
            : {}),
        }
      }
    }

    const hasNext = page.hasMore || omitted > 0
    const last = kept[kept.length - 1]
    const nextCursor =
      hasNext && last
        ? encodeCursor({
            v: 1,
            kind: "messages",
            sessionId: session.id,
            filtersHash,
            lastKey: last.ordinal,
            snapshotMaxKey: snapshotMaxOrdinal,
            snapshotDigest,
          } satisfies ListCursorPayload)
        : undefined

    return {
      content_origin: CONTENT_ORIGIN,
      session_id: session.id,
      ...readState(session.sourceVersion, stale, staleRefreshing),
      content_revision: session.contentRevision,
      messages: kept,
      ...(omitted > 0 ? { omitted } : {}),
      ...(nextCursor ? { next_cursor: nextCursor } : {}),
    }
  }

  async getSessionTools(input: {
    session_id: string
    turn_index?: number
    turn_from?: number
    turn_to?: number
    category?: string
    only_errors?: boolean
    limit?: number
    cursor?: string
  }) {
    const { session, stale, staleRefreshing } =
      await this.indexer.resolveAndRefreshSession(input.session_id, {
        minLevel: 2,
      })
    const limit = Math.max(1, Math.min(100, input.limit ?? 30))
    let afterCallIndex: number | undefined
    let snapshotMaxCallIndex: number
    let snapshotDigest: string

    const filtersHash = sha256Short(
      JSON.stringify({
        turnIndex: input.turn_index ?? null,
        turnFrom: input.turn_from ?? null,
        turnTo: input.turn_to ?? null,
        category: input.category ?? "",
        onlyErrors: Boolean(input.only_errors),
      }),
      12
    )

    if (input.cursor) {
      const c = decodeCursor<ListCursorPayload>(input.cursor)
      if (
        c.kind !== "tools" ||
        c.sessionId !== session.id ||
        c.filtersHash !== filtersHash
      ) {
        throw new SessionServiceError(
          "invalid_cursor",
          "工具列表游标无效。",
          400
        )
      }
      snapshotMaxCallIndex = Number(c.snapshotMaxKey)
      const currentDigest = this.store.computePrefixDigest(
        session.id,
        "tools",
        snapshotMaxCallIndex
      )
      if (c.snapshotDigest !== currentDigest) {
        throw new SessionServiceError(
          "source_changed",
          "原会话历史已变更，请重新读取工具列表。",
          409
        )
      }
      afterCallIndex = Number(c.lastKey)
      snapshotDigest = currentDigest
    } else {
      snapshotMaxCallIndex = session.toolCallCount
      snapshotDigest = this.store.computePrefixDigest(
        session.id,
        "tools",
        snapshotMaxCallIndex
      )
    }

    const page = this.store.getToolCalls(session.id, {
      turnIndex: input.turn_index,
      turnFrom: input.turn_from,
      turnTo: input.turn_to,
      category: input.category,
      onlyErrors: input.only_errors,
      afterCallIndex,
      limit,
      snapshotMaxCallIndex,
    })
    if (!page) {
      throw new SessionServiceError("session_not_found", "未找到会话。", 404)
    }

    const mapped = page.toolCalls.map((tc) => ({
      call_id: tc.callId,
      call_index: tc.callIndex,
      turn_index: tc.turnIndex,
      ordinal: tc.ordinal,
      tool_name: tc.toolName,
      category: tc.category,
      input_summary: tc.inputSummary,
      status: tc.status,
      result_bytes: tc.resultBytes,
    }))

    const kept = [...mapped]
    let omitted = 0
    while (kept.length > 1) {
      const probe = {
        content_origin: CONTENT_ORIGIN,
        session_id: session.id,
        ...readState(session.sourceVersion, stale, staleRefreshing),
        total: page.total,
        tool_calls: kept,
        omitted,
        next_cursor: CURSOR_PLACEHOLDER,
      }
      if (byteLen(probe) <= MAX_RESPONSE_BYTES) break
      kept.pop()
      omitted += 1
    }

    const hasNext = page.hasMore || omitted > 0
    const last = kept[kept.length - 1]
    const nextCursor =
      hasNext && last
        ? encodeCursor({
            v: 1,
            kind: "tools",
            sessionId: session.id,
            filtersHash,
            lastKey: last.call_index,
            snapshotMaxKey: snapshotMaxCallIndex,
            snapshotDigest,
          } satisfies ListCursorPayload)
        : undefined

    return {
      content_origin: CONTENT_ORIGIN,
      session_id: session.id,
      ...readState(session.sourceVersion, stale, staleRefreshing),
      total: page.total,
      tool_calls: kept,
      ...(omitted > 0 ? { omitted } : {}),
      ...(nextCursor ? { next_cursor: nextCursor } : {}),
    }
  }

  async getSessionDetail(input: {
    session_id: string
    target_type: "tool_call" | "artifact" | "thinking"
    call_id?: string
    artifact_id?: string
    ordinal?: number
    detail_cursor?: string
    max_chars?: number
  }) {
    const { session, stale, staleRefreshing } =
      await this.indexer.resolveAndRefreshSession(input.session_id, {
        minLevel: 2,
      })
    if (!["tool_call", "thinking", "artifact"].includes(input.target_type))
      throw new SessionServiceError("invalid_argument", "无效的详情类型。")
    this.gate.assertL3TargetAllowed(input.target_type)

    let charOffset = 0
    const targetType = input.target_type
    let targetKey: string | number =
      targetType === "tool_call"
        ? (input.call_id ?? "")
        : targetType === "artifact"
          ? (input.artifact_id ?? "")
          : (input.ordinal ?? 0)
    let expectedDigest: string | undefined

    if (input.detail_cursor) {
      const dc = decodeCursor<BodyCursorPayload>(input.detail_cursor)
      if (dc.sessionId !== session.id || dc.targetType !== targetType) {
        throw new SessionServiceError(
          "invalid_cursor",
          "详情续读游标无效。",
          400
        )
      }
      targetKey = dc.targetKey
      charOffset = dc.charOffset
      expectedDigest = dc.contentDigest
    }

    let fullText = ""
    let digest = ""
    let incomplete = false
    let incompleteReason = ""
    let meta: Record<string, unknown> = {}

    if (targetType === "tool_call") {
      if (!targetKey || typeof targetKey !== "string") {
        throw new SessionServiceError("invalid_argument", "缺少 call_id。", 400)
      }
      const tc = this.store.getToolCallDetail(session.id, targetKey)
      if (!tc) {
        throw new SessionServiceError(
          "session_not_found",
          `未找到工具调用：${targetKey}`,
          404
        )
      }
      let inputFull = tc.inputFull
      let resultFull = tc.resultFull
      const cachedResultBytes = Buffer.byteLength(resultFull, "utf8")
      const cachePossiblyTruncated =
        tc.detailTruncated ||
        tc.resultBytes > cachedResultBytes ||
        inputFull.length >= MAX_STORED_DETAIL_CHARS ||
        resultFull.length >= MAX_STORED_DETAIL_CHARS

      if (cachePossiblyTruncated) {
        const reloaded = await this.indexer.loadFullToolCallDetail(
          session,
          targetKey
        )
        if (reloaded.inputFull || reloaded.resultFull) {
          inputFull = reloaded.inputFull
          resultFull = reloaded.resultFull
          if (reloaded.incomplete) {
            incomplete = true
            incompleteReason =
              reloaded.incompleteReason || "source_detail_incomplete"
          }
        } else {
          incomplete = true
          incompleteReason =
            reloaded.incompleteReason ||
            "cached_detail_truncated_source_unavailable"
        }
      }
      fullText = `[INPUT]\n${inputFull}\n\n[RESULT]\n${resultFull}`
      digest = sha256Short(fullText)
      meta = {
        call_id: tc.callId,
        tool_name: tc.toolName,
        category: tc.category,
        status: tc.status,
        ...(incomplete
          ? { incomplete: true, incomplete_reason: incompleteReason }
          : {}),
      }
    } else if (targetType === "thinking") {
      const ord = Number(targetKey)
      if (!Number.isInteger(ord) || ord < 1) {
        throw new SessionServiceError(
          "invalid_argument",
          "缺少有效的 ordinal。",
          400
        )
      }
      const msg = this.store.getMessageByOrdinal(session.id, ord)
      if (!msg) {
        throw new SessionServiceError(
          "session_not_found",
          `未找到消息 ordinal=${ord}`,
          404
        )
      }
      if (!msg.thinkingText && !msg.thinkingTruncated) {
        return {
          content_origin: CONTENT_ORIGIN,
          session_id: session.id,
          ...readState(session.sourceVersion, stale, staleRefreshing),
          target_type: "thinking",
          availability: "unavailable_for_source",
          content: "",
          total_chars: 0,
          truncated: false,
        }
      }
      fullText = msg.thinkingText ?? ""
      if (msg.thinkingTruncated || fullText.length >= MAX_STORED_DETAIL_CHARS) {
        const reloaded = await this.indexer.loadFullThinkingDetail(session, ord)
        if (reloaded.thinkingText) {
          fullText = reloaded.thinkingText
          if (reloaded.incomplete) {
            incomplete = true
            incompleteReason =
              reloaded.incompleteReason || "source_thinking_incomplete"
          }
        } else {
          incomplete = true
          incompleteReason =
            reloaded.incompleteReason ||
            "cached_thinking_truncated_source_unavailable"
        }
      }
      digest = sha256Short(fullText)
      meta = {
        ordinal: ord,
        ...(incomplete
          ? { incomplete: true, incomplete_reason: incompleteReason }
          : {}),
      }
    } else {
      if (!targetKey || typeof targetKey !== "string") {
        throw new SessionServiceError(
          "invalid_argument",
          "缺少 artifact_id。",
          400
        )
      }
      const art = this.store.getArtifactById(session.id, targetKey)
      if (!art) {
        return {
          content_origin: CONTENT_ORIGIN,
          session_id: session.id,
          ...readState(session.sourceVersion, stale, staleRefreshing),
          target_type: "artifact",
          availability: "unavailable_for_source",
          content: "",
          total_chars: 0,
          truncated: false,
        }
      }
      // Verify realpath stays inside session's directory before reading
      const allowedRoot =
        session.source === "antigravity"
          ? join(getAntigravityHome(), "brain", session.nativeId)
          : dirname(session.sourcePath)
      const safe = await isSafeRealPathUnder(art.sourcePath, [allowedRoot])
      if (!safe) {
        throw new SessionServiceError(
          "path_excluded",
          "产物路径超出白名单。",
          403
        )
      }
      const rawContent = await readFile(art.sourcePath, "utf8")
      fullText = redactText(rawContent)
      digest = sha256Short(fullText)
      meta = {
        artifact_id: art.artifactId,
        name: art.name,
        kind: art.kind,
      }
    }

    if (expectedDigest && expectedDigest !== digest) {
      throw new SessionServiceError(
        "source_changed",
        "目标详情内容已变化，请从头重新读取。",
        409
      )
    }

    this.gate.assertSessionAccessible(session)
    this.gate.assertL3TargetAllowed(input.target_type)
    if (
      this.store.getSessionById(session.id)?.sourceVersion !==
      session.sourceVersion
    )
      throw new SessionServiceError(
        "source_changed",
        "会话已变化，请刷新后重试。",
        409
      )
    const maxChars = Math.max(200, Math.min(12000, input.max_chars ?? 4000))
    const remaining = fullText.slice(charOffset)
    let stepChars = Math.min(maxChars, remaining.length)
    let clipped = clipUtf8Safe(remaining, stepChars)
    const buildDetailResponse = () => {
      const nextDetailCursor = clipped.truncated
        ? encodeCursor({
            v: 1,
            sessionId: session.id,
            targetType,
            targetKey,
            contentDigest: digest,
            charOffset: charOffset + clipped.nextOffset,
          } satisfies BodyCursorPayload)
        : undefined
      return {
        content_origin: CONTENT_ORIGIN,
        session_id: session.id,
        ...readState(session.sourceVersion, stale, staleRefreshing),
        target_type: targetType,
        availability: "ok",
        ...meta,
        content: clipped.slice,
        total_chars: fullText.length,
        truncated: clipped.truncated,
        ...(nextDetailCursor ? { detail_cursor: nextDetailCursor } : {}),
      }
    }
    while (
      stepChars > 64 &&
      byteLen(buildDetailResponse()) > MAX_RESPONSE_BYTES
    ) {
      stepChars = Math.max(64, Math.floor(stepChars * 0.85))
      clipped = clipUtf8Safe(remaining, stepChars)
    }

    return buildDetailResponse()
  }
}
