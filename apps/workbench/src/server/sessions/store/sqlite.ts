import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { isSubPath } from "../gate"
import { sha256Short } from "../utils"
import {
  ArtifactRecord,
  EditedFileEntry,
  MessageRecord,
  ResolvedSessionResult,
  SessionActivityStatus,
  SessionBundle,
  SessionListFilter,
  SessionPolicySnapshot,
  SessionRecord,
  SessionServiceError,
  SessionSource,
  SyncLevel,
  ToolCallRecord,
  TurnRecord,
} from "../types"
import {
  MessagesPage,
  OutlinePage,
  SessionIndexStore,
  SessionListItem,
  SessionListResult,
  SyncMetaRecord,
  ToolCallsPage,
} from "./interface"

const SCHEMA_VERSION = 4
const SESSION_ID_RE = /^[a-zA-Z0-9:_-]{8,160}$/

function parseCursorPair(cursor?: string): { updatedAt: string; id: string } | null {
  if (!cursor) return null
  try {
    const raw = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))
    if (
      raw &&
      typeof raw === "object" &&
      typeof raw.updatedAt === "string" &&
      typeof raw.id === "string"
    ) {
      return { updatedAt: raw.updatedAt, id: raw.id }
    }
  } catch {
    // ignore
  }
  return null
}

function makeSnippet(text: string, query: string): string {
  const idx = text.toLowerCase().indexOf(query.toLowerCase())
  if (idx < 0) return text.slice(0, 140)
  const start = Math.max(0, idx - 40)
  const end = Math.min(text.length, idx + query.length + 80)
  const prefix = start > 0 ? "…" : ""
  const suffix = end < text.length ? "…" : ""
  return `${prefix}${text.slice(start, end)}${suffix}`
}

export class SqliteSessionStore implements SessionIndexStore {
  private readonly db: DatabaseSync

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true })
    this.db = new DatabaseSync(dbPath)
    this.db.exec("PRAGMA busy_timeout = 3000;")
    this.db.exec("PRAGMA journal_mode = WAL;")
    this.db.exec("PRAGMA synchronous = NORMAL;")
    this.db.exec("PRAGMA foreign_keys = ON;")
    this.ensureSchema()
  }

  private ensureSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_info (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)
    const row = this.db
      .prepare("SELECT value FROM schema_info WHERE key = 'version'")
      .get() as { value?: string } | undefined
    if (Number(row?.value) !== SCHEMA_VERSION) {
      this.db.exec(`
        DROP TABLE IF EXISTS messages_fts;
        DROP TABLE IF EXISTS artifacts;
        DROP TABLE IF EXISTS tool_calls;
        DROP TABLE IF EXISTS messages;
        DROP TABLE IF EXISTS turns;
        DROP TABLE IF EXISTS sessions;
        DROP TABLE IF EXISTS sync_meta;
      `)
      this.createTables()
      this.db
        .prepare(
          "INSERT OR REPLACE INTO schema_info (key, value) VALUES ('version', ?)"
        )
        .run(String(SCHEMA_VERSION))
    } else {
      this.createTables()
    }
  }

  private createTables(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        native_id TEXT NOT NULL,
        title TEXT NOT NULL,
        title_safe INTEGER NOT NULL,
        cwd TEXT NOT NULL,
        project_name TEXT NOT NULL,
        git_branch TEXT NOT NULL,
        parent_session_id TEXT NOT NULL,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        turn_count INTEGER NOT NULL,
        message_count INTEGER NOT NULL,
        tool_call_count INTEGER NOT NULL,
        partial_history INTEGER NOT NULL,
        partial_reason TEXT NOT NULL,
        content_revision TEXT NOT NULL,
        source_path TEXT NOT NULL,
        source_version TEXT NOT NULL,
        indexed_at TEXT NOT NULL,
        synced_level INTEGER NOT NULL DEFAULT 0,
        recent_preview TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'idle',
        last_assistant_preview TEXT NOT NULL DEFAULT '',
        last_assistant_at TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions(updated_at DESC, id ASC);
      CREATE INDEX IF NOT EXISTS idx_sessions_native ON sessions(native_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_source ON sessions(source, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_sessions_source_path ON sessions(source_path);
      CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status, updated_at DESC);

      CREATE TABLE IF NOT EXISTS turns (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        turn_index INTEGER NOT NULL,
        start_ordinal INTEGER NOT NULL,
        end_ordinal INTEGER NOT NULL,
        user_summary TEXT NOT NULL,
        assistant_summary TEXT NOT NULL,
        tool_counts_json TEXT NOT NULL,
        has_error INTEGER NOT NULL,
        edited_files_json TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT NOT NULL,
        PRIMARY KEY (session_id, turn_index)
      );

      CREATE TABLE IF NOT EXISTS messages (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        ordinal INTEGER NOT NULL,
        turn_index INTEGER NOT NULL,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        content_digest TEXT NOT NULL,
        thinking_ref TEXT NOT NULL,
        thinking_text TEXT NOT NULL,
        thinking_truncated INTEGER NOT NULL,
        model TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        has_tool_calls INTEGER NOT NULL,
        char_length INTEGER NOT NULL,
        PRIMARY KEY (session_id, ordinal)
      );
      CREATE INDEX IF NOT EXISTS idx_messages_turn ON messages(session_id, turn_index, ordinal);

      CREATE TABLE IF NOT EXISTS tool_calls (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        call_id TEXT NOT NULL,
        call_index INTEGER NOT NULL,
        native_call_id TEXT NOT NULL,
        turn_index INTEGER NOT NULL,
        ordinal INTEGER NOT NULL,
        tool_name TEXT NOT NULL,
        category TEXT NOT NULL,
        input_summary TEXT NOT NULL,
        status TEXT NOT NULL,
        result_bytes INTEGER NOT NULL,
        detail_digest TEXT NOT NULL,
        input_full TEXT NOT NULL,
        result_full TEXT NOT NULL,
        detail_truncated INTEGER NOT NULL,
        source_locator TEXT NOT NULL,
        detail_loaded INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (session_id, call_id)
      );
      CREATE INDEX IF NOT EXISTS idx_tool_calls_order ON tool_calls(session_id, call_index);

      CREATE TABLE IF NOT EXISTS artifacts (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        artifact_id TEXT NOT NULL,
        name TEXT NOT NULL,
        rel_path TEXT NOT NULL,
        kind TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        source_path TEXT NOT NULL,
        PRIMARY KEY (session_id, artifact_id)
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        session_id UNINDEXED,
        ordinal UNINDEXED,
        title,
        content,
        tokenize='trigram'
      );

      CREATE TABLE IF NOT EXISTS sync_meta (
        source TEXT PRIMARY KEY,
        last_scan_at TEXT NOT NULL,
        last_error TEXT NOT NULL,
        session_count INTEGER NOT NULL,
        policy_version INTEGER NOT NULL
      );
    `)
  }

  close(): void {
    this.db.close()
  }

  private mapSessionRow(row: Record<string, unknown>): SessionRecord {
    return {
      id: String(row.id),
      source: row.source as SessionSource,
      nativeId: String(row.native_id),
      title: String(row.title),
      titleSafe: Boolean(row.title_safe),
      cwd: String(row.cwd),
      projectName: String(row.project_name),
      gitBranch: String(row.git_branch),
      parentSessionId: String(row.parent_session_id),
      startedAt: String(row.started_at),
      updatedAt: String(row.updated_at),
      turnCount: Number(row.turn_count),
      messageCount: Number(row.message_count),
      toolCallCount: Number(row.tool_call_count),
      partialHistory: Boolean(row.partial_history),
      partialReason: String(row.partial_reason),
      contentRevision: String(row.content_revision),
      sourcePath: String(row.source_path),
      sourceVersion: String(row.source_version),
      indexedAt: String(row.indexed_at),
      syncedLevel: (Number(row.synced_level ?? 0) as SyncLevel),
      recentPreview: String(row.recent_preview ?? ""),
      status: (String(row.status || "idle") as SessionActivityStatus),
      lastAssistantPreview: String(row.last_assistant_preview ?? ""),
      lastAssistantAt: String(row.last_assistant_at ?? ""),
    }
  }

  private isRowAllowedByPolicy(
    session: Pick<SessionRecord, "source" | "cwd" | "sourcePath">,
    policy: SessionPolicySnapshot
  ): boolean {
    if (!policy.moduleEnabled) return false
    if (!policy.config.sources[session.source]) return false
    for (const excluded of policy.config.excludePaths) {
      if (
        (session.cwd && isSubPath(session.cwd, excluded)) ||
        (session.sourcePath && isSubPath(session.sourcePath, excluded))
      ) {
        return false
      }
    }
    return true
  }

  getSessionById(id: string): SessionRecord | null {
    const row = this.db
      .prepare("SELECT * FROM sessions WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined
    return row ? this.mapSessionRow(row) : null
  }

  getSessionBySourcePath(sourcePath: string): SessionRecord | null {
    const row = this.db
      .prepare("SELECT * FROM sessions WHERE source_path = ? ORDER BY updated_at DESC LIMIT 1")
      .get(sourcePath) as Record<string, unknown> | undefined
    return row ? this.mapSessionRow(row) : null
  }

  getRunningSessions(policy: SessionPolicySnapshot): SessionRecord[] {
    if (!policy.moduleEnabled) return []
    const rows = this.db
      .prepare("SELECT * FROM sessions WHERE status = 'running' ORDER BY updated_at DESC LIMIT 32")
      .all() as Array<Record<string, unknown>>
    const results: SessionRecord[] = []
    for (const row of rows) {
      const s = this.mapSessionRow(row)
      if (!this.isRowAllowedByPolicy(s, policy)) continue
      results.push(s)
    }
    return results
  }

  resolveSession(
    idOrPrefix: string,
    policy: SessionPolicySnapshot
  ): ResolvedSessionResult {
    const trimmed = idOrPrefix.trim()
    if (
      !SESSION_ID_RE.test(trimmed) ||
      trimmed.includes("..") ||
      trimmed.includes("/") ||
      trimmed.includes("\\")
    ) {
      throw new SessionServiceError(
        "invalid_session_id",
        "会话 ID 格式无效（仅允许 8~160 位字母、数字、冒号、下划线或连字符）。",
        400
      )
    }

    // 1. Exact canonical ID
    const exactRow = this.db
      .prepare("SELECT * FROM sessions WHERE id = ?")
      .get(trimmed) as Record<string, unknown> | undefined
    if (exactRow) {
      return { kind: "found", session: this.mapSessionRow(exactRow) }
    }

    // 2. Exact native ID
    const nativeRows = this.db
      .prepare("SELECT * FROM sessions WHERE native_id = ? ORDER BY updated_at DESC")
      .all(trimmed) as Array<Record<string, unknown>>
    if (nativeRows.length === 1) {
      return { kind: "found", session: this.mapSessionRow(nativeRows[0]) }
    }
    if (nativeRows.length > 1) {
      const accessible = nativeRows
        .map((r) => this.mapSessionRow(r))
        .filter((s) => this.isRowAllowedByPolicy(s, policy))
      if (accessible.length === 1) {
        return { kind: "found", session: accessible[0] }
      }
      if (accessible.length > 1) {
        return {
          kind: "ambiguous",
          candidates: accessible.slice(0, 5).map((s) => ({
            session_id: s.id,
            source: s.source,
            project: s.projectName,
            title: s.titleSafe ? s.title : "未命名会话",
            updated_at: s.updatedAt,
          })),
        }
      }
      return { kind: "found", session: this.mapSessionRow(nativeRows[0]) }
    }

    // 3. Prefix match (>= 8 chars already enforced)
    const escaped = trimmed.replace(/[%_\\]/g, "\\$&")
    const prefixRows = this.db
      .prepare(
        "SELECT * FROM sessions WHERE (id LIKE ? ESCAPE '\\' OR native_id LIKE ? ESCAPE '\\') ORDER BY updated_at DESC LIMIT 20"
      )
      .all(`${escaped}%`, `${escaped}%`) as Array<Record<string, unknown>>
    if (prefixRows.length === 0) return { kind: "not_found" }
    if (prefixRows.length === 1) {
      return { kind: "found", session: this.mapSessionRow(prefixRows[0]) }
    }
    const accessible = prefixRows
      .map((r) => this.mapSessionRow(r))
      .filter((s) => this.isRowAllowedByPolicy(s, policy))
    if (accessible.length === 1) {
      return { kind: "found", session: accessible[0] }
    }
    if (accessible.length > 1) {
      return {
        kind: "ambiguous",
        candidates: accessible.slice(0, 5).map((s) => ({
          session_id: s.id,
          source: s.source,
          project: s.projectName,
          title: s.titleSafe ? s.title : "未命名会话",
          updated_at: s.updatedAt,
        })),
      }
    }
    return { kind: "found", session: this.mapSessionRow(prefixRows[0]) }
  }

  upsertSessionL0(session: SessionRecord): boolean {
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const existing = this.db
        .prepare("SELECT source_version, synced_level FROM sessions WHERE id = ?")
        .get(session.id) as
        | { source_version: string; synced_level: number }
        | undefined
      if (existing && existing.source_version === session.sourceVersion) {
        // Lifecycle changes do not invalidate the parsed transcript or its FTS index.
        const result = this.db.prepare(`UPDATE sessions SET status=?, updated_at=?, indexed_at=?,
          last_assistant_preview=COALESCE(NULLIF(?, ''),last_assistant_preview),
          last_assistant_at=COALESCE(NULLIF(?, ''),last_assistant_at)
          WHERE id=? AND (status IS NOT ? OR updated_at IS NOT ? OR
            (? != '' AND last_assistant_preview IS NOT ?) OR (? != '' AND last_assistant_at IS NOT ?))`)
          .run(session.status ?? "idle", session.updatedAt, session.indexedAt,
            session.lastAssistantPreview ?? "",session.lastAssistantAt ?? "",session.id,
            session.status ?? "idle", session.updatedAt,session.lastAssistantPreview ?? "",
            session.lastAssistantPreview ?? "",session.lastAssistantAt ?? "",session.lastAssistantAt ?? "")
        this.db.exec("COMMIT")
        return Number(result.changes) > 0
      }
      this.db
        .prepare(
          `INSERT INTO sessions (
            id, source, native_id, title, title_safe, cwd, project_name, git_branch,
            parent_session_id, started_at, updated_at, turn_count, message_count,
            tool_call_count, partial_history, partial_reason, content_revision,
            source_path, source_version, indexed_at, synced_level, recent_preview,
            status, last_assistant_preview, last_assistant_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            source = excluded.source,
            native_id = excluded.native_id,
            title = excluded.title,
            title_safe = excluded.title_safe,
            cwd = excluded.cwd,
            project_name = excluded.project_name,
            git_branch = excluded.git_branch,
            parent_session_id = excluded.parent_session_id,
            started_at = excluded.started_at,
            updated_at = excluded.updated_at,
            turn_count = MAX(sessions.turn_count, excluded.turn_count),
            partial_history = excluded.partial_history,
            partial_reason = excluded.partial_reason,
            content_revision = excluded.content_revision,
            source_path = excluded.source_path,
            source_version = excluded.source_version,
            indexed_at = excluded.indexed_at,
            synced_level = 0,
            recent_preview = CASE WHEN excluded.recent_preview != '' THEN excluded.recent_preview ELSE sessions.recent_preview END,
            status = excluded.status,
            last_assistant_preview = CASE WHEN excluded.last_assistant_preview != '' THEN excluded.last_assistant_preview ELSE sessions.last_assistant_preview END,
            last_assistant_at = CASE WHEN excluded.last_assistant_at != '' THEN excluded.last_assistant_at ELSE sessions.last_assistant_at END`
        )
        .run(
          session.id,
          session.source,
          session.nativeId,
          session.title,
          session.titleSafe ? 1 : 0,
          session.cwd,
          session.projectName,
          session.gitBranch,
          session.parentSessionId,
          session.startedAt,
          session.updatedAt,
          session.turnCount,
          session.messageCount,
          session.toolCallCount,
          session.partialHistory ? 1 : 0,
          session.partialReason,
          session.contentRevision,
          session.sourcePath,
          session.sourceVersion,
          session.indexedAt,
          0,
          session.recentPreview ?? "",
          session.status ?? "idle",
          session.lastAssistantPreview ?? "",
          session.lastAssistantAt ?? ""
        )
      // Preserve cached turns/messages/FTS until detail open re-syncs cleanly (avoids ON DELETE CASCADE wipe).
      this.db.exec("COMMIT")
      return true
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
  }

  upsertSessionBundle(bundle: SessionBundle, level: SyncLevel = 2): boolean {
    const { session, turns, messages, toolCalls, artifacts } = bundle
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const existing = this.db
        .prepare("SELECT source_version, indexed_at, synced_level FROM sessions WHERE id = ?")
        .get(session.id) as
        | { source_version: string; indexed_at: string; synced_level: number }
        | undefined
      if (
        existing &&
        existing.source_version === session.sourceVersion &&
        existing.synced_level >= level &&
        existing.indexed_at > session.indexedAt
      ) {
        this.db.exec("ROLLBACK")
        return false
      }

      this.db
        .prepare(
          `INSERT OR REPLACE INTO sessions (
            id, source, native_id, title, title_safe, cwd, project_name, git_branch,
            parent_session_id, started_at, updated_at, turn_count, message_count,
            tool_call_count, partial_history, partial_reason, content_revision,
            source_path, source_version, indexed_at, synced_level, recent_preview,
            status, last_assistant_preview, last_assistant_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          session.id,
          session.source,
          session.nativeId,
          session.title,
          session.titleSafe ? 1 : 0,
          session.cwd,
          session.projectName,
          session.gitBranch,
          session.parentSessionId,
          session.startedAt,
          session.updatedAt,
          session.turnCount,
          session.messageCount,
          session.toolCallCount,
          session.partialHistory ? 1 : 0,
          session.partialReason,
          session.contentRevision,
          session.sourcePath,
          session.sourceVersion,
          session.indexedAt,
          level,
          session.recentPreview ?? "",
          session.status ?? "idle",
          session.lastAssistantPreview ?? "",
          session.lastAssistantAt ?? ""
        )

      this.db.prepare("DELETE FROM turns WHERE session_id = ?").run(session.id)
      this.db.prepare("DELETE FROM messages WHERE session_id = ?").run(session.id)
      this.db.prepare("DELETE FROM tool_calls WHERE session_id = ?").run(session.id)
      this.db.prepare("DELETE FROM artifacts WHERE session_id = ?").run(session.id)
      this.db
        .prepare("DELETE FROM messages_fts WHERE session_id = ?")
        .run(session.id)

      const insertTurn = this.db.prepare(
        `INSERT INTO turns (
          session_id, turn_index, start_ordinal, end_ordinal, user_summary,
          assistant_summary, tool_counts_json, has_error, edited_files_json,
          started_at, ended_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      for (const turn of turns) {
        insertTurn.run(
          session.id,
          turn.turnIndex,
          turn.startOrdinal,
          turn.endOrdinal,
          turn.userSummary,
          turn.assistantSummary,
          JSON.stringify(turn.toolCounts),
          turn.hasError ? 1 : 0,
          JSON.stringify(turn.editedFiles),
          turn.startedAt,
          turn.endedAt
        )
      }

      const insertMsg = this.db.prepare(
        `INSERT INTO messages (
          session_id, ordinal, turn_index, role, text, content_digest,
          thinking_ref, thinking_text, thinking_truncated, model, timestamp, has_tool_calls, char_length
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      const insertFts = this.db.prepare(
        `INSERT INTO messages_fts (session_id, ordinal, title, content) VALUES (?, ?, ?, ?)`
      )
      for (const msg of messages) {
        insertMsg.run(
          session.id,
          msg.ordinal,
          msg.turnIndex,
          msg.role,
          msg.text,
          msg.contentDigest,
          msg.thinkingRef,
          msg.thinkingText ?? "",
          msg.thinkingTruncated ? 1 : 0,
          msg.model,
          msg.timestamp,
          msg.hasToolCalls ? 1 : 0,
          msg.charLength
        )
        if (msg.role === "user" || msg.role === "assistant") {
          insertFts.run(
            session.id,
            msg.ordinal,
            msg.ordinal === 1 ? session.title : "",
            msg.text
          )
        }
      }

      if (level >= 2) {
        const insertCall = this.db.prepare(
          `INSERT INTO tool_calls (
            session_id, call_id, call_index, native_call_id, turn_index, ordinal,
            tool_name, category, input_summary, status, result_bytes, detail_digest,
            input_full, result_full, detail_truncated, source_locator, detail_loaded
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        for (const call of toolCalls) {
          insertCall.run(
            session.id,
            call.callId,
            call.callIndex,
            call.nativeCallId,
            call.turnIndex,
            call.ordinal,
            call.toolName,
            call.category,
            call.inputSummary,
            call.status,
            call.resultBytes,
            call.detailDigest,
            call.inputFull,
            call.resultFull,
            call.detailTruncated ? 1 : 0,
            call.sourceLocator ?? "",
            level >= 3 && !call.detailTruncated ? 1 : 0
          )
        }

        const insertArtifact = this.db.prepare(
          `INSERT INTO artifacts (
            session_id, artifact_id, name, rel_path, kind, size_bytes, updated_at, source_path
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        for (const art of artifacts) {
          insertArtifact.run(
            session.id,
            art.artifactId,
            art.name,
            art.relPath,
            art.kind,
            art.sizeBytes,
            art.updatedAt,
            art.sourcePath
          )
        }
      }

      this.db.exec("COMMIT")
      return true
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
  }

  deleteMissingSessions(source: SessionSource, existingIds: Set<string>): number {
    const rows = this.db
      .prepare("SELECT id FROM sessions WHERE source = ?")
      .all(source) as Array<{ id: string }>
    const toDelete = rows.map((r) => r.id).filter((id) => !existingIds.has(id))
    if (toDelete.length === 0) return 0
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const delSession = this.db.prepare("DELETE FROM sessions WHERE id = ?")
      const delFts = this.db.prepare("DELETE FROM messages_fts WHERE session_id = ?")
      for (const id of toDelete) {
        delSession.run(id)
        delFts.run(id)
      }
      this.db.exec("COMMIT")
      return toDelete.length
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
  }

  purgeByPolicy(policy: SessionPolicySnapshot): number {
    const rows = this.db
      .prepare("SELECT id, source, cwd, source_path FROM sessions")
      .all() as Array<{
      id: string
      source: SessionSource
      cwd: string
      source_path: string
    }>
    const toDelete: string[] = []
    for (const row of rows) {
      const allowed =
        policy.config.sources[row.source] === true &&
        !policy.config.excludePaths.some(
          (excluded) =>
            (row.cwd && isSubPath(row.cwd, excluded)) ||
            (row.source_path && isSubPath(row.source_path, excluded))
        )
      if (!allowed) toDelete.push(row.id)
    }
    if (toDelete.length === 0) return 0
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const delSession = this.db.prepare("DELETE FROM sessions WHERE id = ?")
      const delFts = this.db.prepare("DELETE FROM messages_fts WHERE session_id = ?")
      for (const id of toDelete) {
        delSession.run(id)
        delFts.run(id)
      }
      this.db.exec("COMMIT")
      return toDelete.length
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
  }

  getSessionVersionMap(source: SessionSource): Map<string, string> {
    const rows = this.db
      .prepare("SELECT id, source_version FROM sessions WHERE source = ?")
      .all(source) as Array<{ id: string; source_version: string }>
    const map = new Map<string, string>()
    for (const r of rows) map.set(r.id, r.source_version)
    return map
  }

  getRecentSessions(
    limit: number,
    source: SessionSource | undefined,
    policy: SessionPolicySnapshot
  ): SessionRecord[] {
    if (!policy.moduleEnabled) return []
    const emptyFilter =
      "NOT (synced_level >= 1 AND message_count = 0) AND NOT (synced_level = 0 AND turn_count = 0 AND recent_preview = '' AND title_safe = 0)"
    const rows = (
      source
        ? this.db
            .prepare(
              `SELECT * FROM sessions WHERE source = ? AND ${emptyFilter} ORDER BY updated_at DESC, id ASC LIMIT ?`
            )
            .all(source, Math.min(200, limit * 4))
        : this.db
            .prepare(
              `SELECT * FROM sessions WHERE ${emptyFilter} ORDER BY updated_at DESC, id ASC LIMIT ?`
            )
            .all(Math.min(200, limit * 4))
    ) as Array<Record<string, unknown>>

    const result: SessionRecord[] = []
    for (const row of rows) {
      const session = this.mapSessionRow(row)
      if (this.isRowAllowedByPolicy(session, policy)) {
        result.push(session)
        if (result.length >= limit) break
      }
    }
    return result
  }

  listSessions(
    filter: SessionListFilter,
    policy: SessionPolicySnapshot
  ): SessionListResult {
    if (!policy.moduleEnabled) {
      return { items: [], hasMore: false, snapshotUpdatedAt: "" }
    }
    const query = filter.query?.trim() ?? ""
    const cursorPair = parseCursorPair(filter.cursor)
    const snapshotUpdatedAt = cursorPair?.updatedAt ?? new Date(8640000000000000).toISOString()
    const limit = Math.max(1, Math.min(50, filter.limit))

    const matchesFilter = (s: SessionRecord): boolean => {
      if (!this.isRowAllowedByPolicy(s, policy)) return false
      if (filter.source && s.source !== filter.source) return false
      if (filter.project) {
        const needle = filter.project.toLowerCase()
        if (
          !s.projectName.toLowerCase().includes(needle) &&
          !s.cwd.toLowerCase().includes(needle)
        ) {
          return false
        }
      }
      if (filter.since && s.updatedAt < filter.since) return false
      if (
        filter.currentSessionId &&
        (s.id === filter.currentSessionId || s.nativeId === filter.currentSessionId)
      ) {
        return false
      }
      return true
    }

    const enabledSources = (["moon", "codex", "antigravity"] as SessionSource[]).filter(
      (src) => policy.config.sources[src] === true
    )
    if (enabledSources.length === 0) {
      return { items: [], hasMore: false, snapshotUpdatedAt }
    }

    const escapeLike = (raw: string) =>
      raw.toLowerCase().replace(/[\\%_]/g, "\\$&")

    const buildBaseWhere = (
      alias: string,
      pair: { updatedAt: string; id: string } | null
    ): { sql: string; params: Array<string | number> } => {
      const clauses: string[] = []
      const params: Array<string | number> = []
      clauses.push(
        `${alias}.source IN (${enabledSources.map(() => "?").join(", ")})`
      )
      params.push(...enabledSources)
      if (filter.source) {
        clauses.push(`${alias}.source = ?`)
        params.push(filter.source)
      }
      if (filter.project) {
        const pattern = `%${escapeLike(filter.project)}%`
        clauses.push(
          `(lower(${alias}.project_name) LIKE ? ESCAPE '\\' OR lower(${alias}.cwd) LIKE ? ESCAPE '\\')`
        )
        params.push(pattern, pattern)
      }
      if (filter.since) {
        clauses.push(`${alias}.updated_at >= ?`)
        params.push(filter.since)
      }
      if (filter.currentSessionId) {
        clauses.push(`(${alias}.id != ? AND ${alias}.native_id != ?)`)
        params.push(filter.currentSessionId, filter.currentSessionId)
      }
      if (pair) {
        clauses.push(
          `(${alias}.updated_at < ? OR (${alias}.updated_at = ? AND ${alias}.id > ?))`
        )
        params.push(pair.updatedAt, pair.updatedAt, pair.id)
      }
      return { sql: clauses.join(" AND "), params }
    }

    const items: SessionListItem[] = []

    if (!query) {
      let scanCursor = cursorPair
      const batchSize = Math.max(limit + 1, 64)
      while (items.length <= limit) {
        const where = buildBaseWhere("s", scanCursor)
        const rows = this.db
          .prepare(
            `SELECT s.* FROM sessions s WHERE ${where.sql} ORDER BY s.updated_at DESC, s.id ASC LIMIT ?`
          )
          .all(...where.params, batchSize) as Array<Record<string, unknown>>
        if (rows.length === 0) break
        for (const row of rows) {
          const s = this.mapSessionRow(row)
          scanCursor = { updatedAt: s.updatedAt, id: s.id }
          if (!matchesFilter(s)) continue
          items.push({ session: s })
          if (items.length > limit) break
        }
        if (rows.length < batchSize) break
      }
      const hasMore = items.length > limit
      const pageItems = hasMore ? items.slice(0, limit) : items
      return {
        items: pageItems,
        hasMore,
        snapshotUpdatedAt:
          pageItems[0]?.session.updatedAt ?? snapshotUpdatedAt,
      }
    }

    // Search path (>= 3 chars: FTS5 trigram with SQL-level filtering & cursor pagination)
    if (query.length >= 3) {
      const ftsQuery = `"${query.replace(/"/g, '""')}"`
      const seen = new Set<string>()
      let scanCursor = cursorPair
      const batchSize = 200
      for (let round = 0; round < 50 && items.length <= limit; round++) {
        const where = buildBaseWhere("s", scanCursor)
        const rows = this.db
          .prepare(
            `SELECT s.*, f.ordinal AS match_ordinal, snippet(messages_fts, 3, '', '', '…', 24) AS snippet_text
             FROM messages_fts f
             JOIN sessions s ON s.id = f.session_id
             WHERE messages_fts MATCH ? AND ${where.sql}
             ORDER BY s.updated_at DESC, s.id ASC, f.ordinal ASC
             LIMIT ?`
          )
          .all(ftsQuery, ...where.params, batchSize) as Array<
          Record<string, unknown>
        >
        if (rows.length === 0) break
        let lastSessionKey: { updatedAt: string; id: string } | null = null
        for (const row of rows) {
          const s = this.mapSessionRow(row)
          lastSessionKey = { updatedAt: s.updatedAt, id: s.id }
          if (seen.has(s.id)) continue
          seen.add(s.id)
          if (!matchesFilter(s)) continue
          items.push({
            session: s,
            snippet: String(row.snippet_text ?? ""),
            matchOrdinal: Number(row.match_ordinal ?? 1),
          })
          if (items.length > limit) break
        }
        if (rows.length < batchSize || !lastSessionKey) break
        scanCursor = lastSessionKey
      }
      const hasMore = items.length > limit
      const pageItems = hasMore ? items.slice(0, limit) : items
      return {
        items: pageItems,
        hasMore,
        snapshotUpdatedAt: pageItems[0]?.session.updatedAt ?? snapshotUpdatedAt,
      }
    }

    // Short-word fallback (1-2 chars): SQL-filtered bounded scan via instr()
    const lowerQ = query.toLowerCase()
    const findTurnStmt = this.db.prepare(
      "SELECT turn_index, start_ordinal, user_summary, assistant_summary FROM turns WHERE session_id = ? AND (instr(lower(user_summary), ?) > 0 OR instr(lower(assistant_summary), ?) > 0) ORDER BY turn_index DESC LIMIT 1"
    )
    const findMsgStmt = this.db.prepare(
      "SELECT ordinal, text FROM messages WHERE session_id = ? AND role IN ('user', 'assistant') AND instr(lower(text), ?) > 0 ORDER BY ordinal DESC LIMIT 1"
    )

    let scanCursor = cursorPair
    let scannedSessions = 0
    const batchSize = 100
    while (items.length <= limit && scannedSessions < 1000) {
      const where = buildBaseWhere("s", scanCursor)
      const candidateRows = this.db
        .prepare(
          `SELECT s.* FROM sessions s WHERE ${where.sql} ORDER BY s.updated_at DESC, s.id ASC LIMIT ?`
        )
        .all(...where.params, batchSize) as Array<Record<string, unknown>>
      if (candidateRows.length === 0) break
      for (const row of candidateRows) {
        const s = this.mapSessionRow(row)
        scanCursor = { updatedAt: s.updatedAt, id: s.id }
        scannedSessions += 1
        if (!matchesFilter(s)) continue

        if (s.title.toLowerCase().includes(lowerQ)) {
          items.push({ session: s, snippet: s.title, matchOrdinal: 1 })
        } else {
          const turnHit = findTurnStmt.get(s.id, lowerQ, lowerQ) as
            | {
                start_ordinal: number
                user_summary: string
                assistant_summary: string
              }
            | undefined
          if (turnHit) {
            const text = turnHit.user_summary.toLowerCase().includes(lowerQ)
              ? turnHit.user_summary
              : turnHit.assistant_summary
            items.push({
              session: s,
              snippet: makeSnippet(text, query),
              matchOrdinal: turnHit.start_ordinal,
            })
          } else {
            const msgHit = findMsgStmt.get(s.id, lowerQ) as
              | { ordinal: number; text: string }
              | undefined
            if (msgHit) {
              items.push({
                session: s,
                snippet: makeSnippet(msgHit.text, query),
                matchOrdinal: msgHit.ordinal,
              })
            }
          }
        }
        if (items.length > limit) break
      }
      if (candidateRows.length < batchSize) break
    }

    const hasMore = items.length > limit
    const pageItems = hasMore ? items.slice(0, limit) : items
    return {
      items: pageItems,
      hasMore,
      snapshotUpdatedAt: pageItems[0]?.session.updatedAt ?? snapshotUpdatedAt,
    }
  }

  getOutline(
    sessionId: string,
    turnFrom: number,
    limit: number,
    snapshotMaxTurn?: number
  ): OutlinePage | null {
    const session = this.getSessionById(sessionId)
    if (!session) return null
    const maxTurn = snapshotMaxTurn ?? Number.MAX_SAFE_INTEGER
    const turnRows = this.db
      .prepare(
        "SELECT * FROM turns WHERE session_id = ? AND turn_index >= ? AND turn_index <= ? ORDER BY turn_index ASC LIMIT ?"
      )
      .all(sessionId, turnFrom, maxTurn, limit + 1) as Array<
      Record<string, unknown>
    >
    const hasMore = turnRows.length > limit
    const slice = hasMore ? turnRows.slice(0, limit) : turnRows
    const turns: TurnRecord[] = slice.map((r) => ({
      sessionId: String(r.session_id),
      turnIndex: Number(r.turn_index),
      startOrdinal: Number(r.start_ordinal),
      endOrdinal: Number(r.end_ordinal),
      userSummary: String(r.user_summary),
      assistantSummary: String(r.assistant_summary),
      toolCounts: JSON.parse(String(r.tool_counts_json)) as Record<
        string,
        number
      >,
      hasError: Boolean(r.has_error),
      editedFiles: JSON.parse(String(r.edited_files_json)) as EditedFileEntry[],
      startedAt: String(r.started_at),
      endedAt: String(r.ended_at),
    }))

    const allTurnFiles = this.db
      .prepare("SELECT edited_files_json FROM turns WHERE session_id = ? AND turn_index <= ? ORDER BY turn_index ASC")
      .all(sessionId, maxTurn) as Array<{ edited_files_json: string }>
    const fileMap = new Map<string, EditedFileEntry["status"]>()
    const rank = { confirmed: 3, failed: 2, attempted: 1 }
    for (const row of allTurnFiles) {
      const list = JSON.parse(row.edited_files_json) as EditedFileEntry[]
      for (const f of list) {
        const prev = fileMap.get(f.path)
        if (!prev || rank[f.status] > rank[prev]) {
          fileMap.set(f.path, f.status)
        }
      }
    }
    const editedFiles = Array.from(fileMap.entries()).map(([path, status]) => ({
      path,
      status,
    }))
    const artifacts = this.getArtifacts(sessionId)
    const countRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM turns WHERE session_id = ? AND turn_index <= ?")
      .get(sessionId, maxTurn) as { cnt: number }
    return {
      session,
      turns,
      artifacts,
      editedFiles,
      totalTurns: Number(countRow.cnt),
      hasMore,
    }
  }

  getMessages(
    sessionId: string,
    options: {
      fromOrdinal?: number
      turnFrom?: number
      turnTo?: number
      direction: "asc" | "desc"
      limit: number
      snapshotMaxOrdinal?: number
    }
  ): MessagesPage | null {
    const session = this.getSessionById(sessionId)
    if (!session) return null

    const clauses: string[] = [
      "session_id = ?",
      "role IN ('user', 'assistant')",
    ]
    const params: Array<string | number> = [sessionId]
    if (options.snapshotMaxOrdinal !== undefined) {
      clauses.push("ordinal <= ?")
      params.push(options.snapshotMaxOrdinal)
    }
    if (options.turnFrom !== undefined) {
      clauses.push("turn_index >= ?")
      params.push(options.turnFrom)
    }
    if (options.turnTo !== undefined) {
      clauses.push("turn_index <= ?")
      params.push(options.turnTo)
    }
    if (options.fromOrdinal !== undefined) {
      clauses.push(options.direction === "asc" ? "ordinal >= ?" : "ordinal <= ?")
      params.push(options.fromOrdinal)
    }

    const order = options.direction === "desc" ? "DESC" : "ASC"
    params.push(options.limit + 1)
    const rows = this.db
      .prepare(
        `SELECT * FROM messages WHERE ${clauses.join(" AND ")} ORDER BY ordinal ${order} LIMIT ?`
      )
      .all(...params) as Array<Record<string, unknown>>

    const hasMore = rows.length > options.limit
    const slice = hasMore ? rows.slice(0, options.limit) : rows
    const messages: MessageRecord[] = slice.map((r) => ({
      sessionId: String(r.session_id),
      ordinal: Number(r.ordinal),
      turnIndex: Number(r.turn_index),
      role: r.role as "user" | "assistant" | "system",
      text: String(r.text),
      contentDigest: String(r.content_digest),
      thinkingRef: String(r.thinking_ref),
      thinkingText: String(r.thinking_text),
      thinkingTruncated: Boolean(r.thinking_truncated),
      model: String(r.model),
      timestamp: String(r.timestamp),
      hasToolCalls: Boolean(r.has_tool_calls),
      charLength: Number(r.char_length),
    }))
    return { session, messages, hasMore }
  }

  getToolCalls(
    sessionId: string,
    options: {
      turnIndex?: number
      turnFrom?: number
      turnTo?: number
      category?: string
      onlyErrors?: boolean
      afterCallIndex?: number
      limit: number
      snapshotMaxCallIndex?: number
    }
  ): ToolCallsPage | null {
    const session = this.getSessionById(sessionId)
    if (!session) return null
    const clauses: string[] = ["session_id = ?"]
    const params: Array<string | number> = [sessionId]

    if (options.turnIndex !== undefined) {
      clauses.push("turn_index = ?")
      params.push(options.turnIndex)
    } else {
      if (options.turnFrom !== undefined) {
        clauses.push("turn_index >= ?")
        params.push(options.turnFrom)
      }
      if (options.turnTo !== undefined) {
        clauses.push("turn_index <= ?")
        params.push(options.turnTo)
      }
    }
    if (options.category) {
      clauses.push("category = ?")
      params.push(options.category)
    }
    if (options.onlyErrors) {
      clauses.push("status = 'error'")
    }
    if (options.snapshotMaxCallIndex !== undefined) {
      clauses.push("call_index <= ?")
      params.push(options.snapshotMaxCallIndex)
    }
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM tool_calls WHERE ${clauses.join(" AND ")}`)
      .get(...params) as { cnt: number }

    if (options.afterCallIndex !== undefined) {
      clauses.push("call_index > ?")
      params.push(options.afterCallIndex)
    }
    params.push(options.limit + 1)
    const rows = this.db
      .prepare(
        `SELECT * FROM tool_calls WHERE ${clauses.join(" AND ")} ORDER BY call_index ASC LIMIT ?`
      )
      .all(...params) as Array<Record<string, unknown>>

    const hasMore = rows.length > options.limit
    const slice = hasMore ? rows.slice(0, options.limit) : rows
    const toolCalls: ToolCallRecord[] = slice.map((r) => ({
      sessionId: String(r.session_id),
      callId: String(r.call_id),
      callIndex: Number(r.call_index),
      nativeCallId: String(r.native_call_id),
      turnIndex: Number(r.turn_index),
      ordinal: Number(r.ordinal),
      toolName: String(r.tool_name),
      category: r.category as ToolCallRecord["category"],
      inputSummary: String(r.input_summary),
      status: r.status as ToolCallRecord["status"],
      resultBytes: Number(r.result_bytes),
      detailDigest: String(r.detail_digest),
      inputFull: String(r.input_full),
      resultFull: String(r.result_full),
      detailTruncated: Boolean(r.detail_truncated),
      sourceLocator: String(r.source_locator),
      detailLoaded: Boolean(r.detail_loaded),
    }))
    return {
      session,
      toolCalls,
      total: Number(countRow.cnt),
      hasMore,
    }
  }

  getToolCallDetail(sessionId: string, callId: string): ToolCallRecord | null {
    const r = this.db
      .prepare("SELECT * FROM tool_calls WHERE session_id = ? AND call_id = ?")
      .get(sessionId, callId) as Record<string, unknown> | undefined
    if (!r) return null
    return {
      sessionId: String(r.session_id),
      callId: String(r.call_id),
      callIndex: Number(r.call_index),
      nativeCallId: String(r.native_call_id),
      turnIndex: Number(r.turn_index),
      ordinal: Number(r.ordinal),
      toolName: String(r.tool_name),
      category: r.category as ToolCallRecord["category"],
      inputSummary: String(r.input_summary),
      status: r.status as ToolCallRecord["status"],
      resultBytes: Number(r.result_bytes),
      detailDigest: String(r.detail_digest),
      inputFull: String(r.input_full),
      resultFull: String(r.result_full),
      detailTruncated: Boolean(r.detail_truncated),
      sourceLocator: String(r.source_locator),
      detailLoaded: Boolean(r.detail_loaded),
    }
  }

  markToolCallDetailLoaded(
    sessionId: string,
    callId: string,
    inputFull: string,
    resultFull: string,
    detailTruncated: boolean
  ): void {
    this.db.exec("BEGIN IMMEDIATE")
    try {
      this.db
        .prepare(
          `UPDATE tool_calls
           SET input_full = ?, result_full = ?, detail_truncated = ?, detail_loaded = 1
           WHERE session_id = ? AND call_id = ?`
        )
        .run(inputFull, resultFull, detailTruncated ? 1 : 0, sessionId, callId)
      const pending = this.db
        .prepare(
          "SELECT 1 FROM tool_calls WHERE session_id = ? AND detail_loaded = 0 LIMIT 1"
        )
        .get(sessionId)
      if (!pending) {
        this.db
          .prepare("UPDATE sessions SET synced_level = MAX(synced_level, 3) WHERE id = ?")
          .run(sessionId)
      }
      this.db.exec("COMMIT")
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
  }

  markSessionLevel(sessionId: string, level: SyncLevel): void {
    this.db
      .prepare("UPDATE sessions SET synced_level = MAX(synced_level, ?) WHERE id = ?")
      .run(level, sessionId)
  }

  getMessageByOrdinal(sessionId: string, ordinal: number): MessageRecord | null {
    const r = this.db
      .prepare("SELECT * FROM messages WHERE session_id = ? AND ordinal = ?")
      .get(sessionId, ordinal) as Record<string, unknown> | undefined
    if (!r) return null
    return {
      sessionId: String(r.session_id),
      ordinal: Number(r.ordinal),
      turnIndex: Number(r.turn_index),
      role: r.role as "user" | "assistant" | "system",
      text: String(r.text),
      contentDigest: String(r.content_digest),
      thinkingRef: String(r.thinking_ref),
      thinkingText: String(r.thinking_text),
      thinkingTruncated: Boolean(r.thinking_truncated),
      model: String(r.model),
      timestamp: String(r.timestamp),
      hasToolCalls: Boolean(r.has_tool_calls),
      charLength: Number(r.char_length),
    }
  }

  getArtifactById(sessionId: string, artifactId: string): ArtifactRecord | null {
    const r = this.db
      .prepare("SELECT * FROM artifacts WHERE session_id = ? AND artifact_id = ?")
      .get(sessionId, artifactId) as Record<string, unknown> | undefined
    if (!r) return null
    return {
      sessionId: String(r.session_id),
      artifactId: String(r.artifact_id),
      name: String(r.name),
      relPath: String(r.rel_path),
      kind: r.kind as "markdown" | "text",
      sizeBytes: Number(r.size_bytes),
      updatedAt: String(r.updated_at),
      sourcePath: String(r.source_path),
    }
  }

  getArtifacts(sessionId: string): ArtifactRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM artifacts WHERE session_id = ? ORDER BY name ASC")
      .all(sessionId) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      sessionId: String(r.session_id),
      artifactId: String(r.artifact_id),
      name: String(r.name),
      relPath: String(r.rel_path),
      kind: r.kind as "markdown" | "text",
      sizeBytes: Number(r.size_bytes),
      updatedAt: String(r.updated_at),
      sourcePath: String(r.source_path),
    }))
  }

  getSyncMeta(): SyncMetaRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM sync_meta ORDER BY source ASC")
      .all() as Array<Record<string, unknown>>
    return rows.map((r) => ({
      source: r.source as SessionSource,
      lastScanAt: String(r.last_scan_at),
      lastError: String(r.last_error),
      sessionCount: Number(r.session_count),
      policyVersion: Number(r.policy_version),
    }))
  }

  setSyncMeta(meta: SyncMetaRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO sync_meta (
          source, last_scan_at, last_error, session_count, policy_version
        ) VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        meta.source,
        meta.lastScanAt,
        meta.lastError,
        meta.sessionCount,
        meta.policyVersion
      )
  }

  computePrefixDigest(
    sessionId: string,
    kind: "outline" | "messages" | "tools",
    maxKey: number
  ): string {
    if (kind === "messages") {
      const rows = this.db
        .prepare(
          "SELECT ordinal, role, content_digest FROM messages WHERE session_id = ? AND role IN ('user', 'assistant') AND ordinal <= ? ORDER BY ordinal ASC"
        )
        .all(sessionId, maxKey) as Array<{
        ordinal: number
        role: string
        content_digest: string
      }>
      const sig = rows
        .map((r) => `${r.ordinal}:${r.role}:${r.content_digest}`)
        .join("|")
      return sha256Short(`msg:${maxKey}:${sig}`, 16)
    }
    if (kind === "tools") {
      const rows = this.db
        .prepare(
          "SELECT call_index, call_id, status, detail_digest FROM tool_calls WHERE session_id = ? AND call_index <= ? ORDER BY call_index ASC"
        )
        .all(sessionId, maxKey) as Array<{
        call_index: number
        call_id: string
        status: string
        detail_digest: string
      }>
      const sig = rows
        .map((r) => `${r.call_index}:${r.call_id}:${r.status}:${r.detail_digest}`)
        .join("|")
      return sha256Short(`tool:${maxKey}:${sig}`, 16)
    }
    const turnRows = this.db
      .prepare(
        "SELECT turn_index, start_ordinal, end_ordinal, user_summary, assistant_summary, has_error, edited_files_json FROM turns WHERE session_id = ? AND turn_index <= ? ORDER BY turn_index ASC"
      )
      .all(sessionId, maxKey) as Array<{
      turn_index: number
      start_ordinal: number
      end_ordinal: number
      user_summary: string
      assistant_summary: string
      has_error: number
      edited_files_json: string
    }>
    const artRows = this.db
      .prepare(
        "SELECT artifact_id, name, size_bytes FROM artifacts WHERE session_id = ? ORDER BY name ASC"
      )
      .all(sessionId) as Array<{
      artifact_id: string
      name: string
      size_bytes: number
    }>
    const sig =
      turnRows
        .map(
          (r) =>
            `${r.turn_index}:${r.start_ordinal}:${r.end_ordinal}:${r.has_error}:${sha256Short(r.user_summary + r.assistant_summary + r.edited_files_json, 8)}`
        )
        .join("|") +
      "##" +
      artRows.map((a) => `${a.artifact_id}:${a.size_bytes}`).join(",")
    return sha256Short(`outline:${maxKey}:${sig}`, 16)
  }
}
