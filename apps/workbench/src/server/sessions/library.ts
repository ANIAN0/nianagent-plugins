import { messageSearch, metadataMatch } from "./search"
import { join } from "node:path"
import { getSharedCore } from "../core"
import { DatabaseSync } from "node:sqlite"
import type {
  LibraryEdit,
  LibraryItem,
  TranscriptMessage,
  TranscriptPage,
} from "@/sessions/library-types"
import { SessionPolicyGate } from "./gate"
import { redactText, sanitizeTitle } from "./redact"
import { SessionServiceError } from "./types"

const prompt =
  "m.role='user' AND trim(m.text)<>'' AND m.text NOT LIKE '# AGENTS.md instructions%' AND m.text NOT LIKE '<environment_context>%' AND m.text NOT LIKE '<task-notification>%'"
const activity = "m.role='assistant' AND trim(m.text)=''"
const columns = `s.id,s.source_version AS revision,s.title,s.title_safe,s.source,s.project_name AS project,s.updated_at AS updated,
  s.turn_count AS turns,s.partial_history AS partial,s.cwd,s.source_path,
  coalesce(a.alias,'') AS alias,coalesce(a.starred,0) AS starred,coalesce(a.hidden,0) AS hidden`
const tables = "sessions s LEFT JOIN library_sessions a ON a.id=s.id"
const preview = `coalesce(nullif(s.recent_preview,''),CASE WHEN s.synced_level>=1 THEN (SELECT substr(m.text,1,180) FROM messages m WHERE m.session_id=s.id AND ${prompt} ORDER BY m.ordinal LIMIT 1) END,'') AS preview`
type Row = LibraryItem & {
  cwd: string
  source_path: string
  title_safe: number
}
function present(row: Row): LibraryItem {
  const fallback = sanitizeTitle(row.preview)
  const title =
    row.title_safe && !row.title.startsWith("# AGENTS.md instructions")
      ? row.title
      : fallback.title
  return {
    id: row.id,
    alias: row.alias,
    title:
      row.alias ||
      (title === "未命名会话"
        ? `${row.source} · ${row.id.split(":").at(-1)?.slice(0, 8)}`
        : title),
    source: row.source,
    project: row.project,
    updated: row.updated,
    turns: row.turns,
    starred: row.starred,
    hidden: row.hidden,
    partial: row.partial,
    preview: row.preview,
    revision: row.revision,
    hit: row.hit ?? null,
  }
}
export class SessionLibrary {
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS library_sessions(id TEXT PRIMARY KEY,alias TEXT NOT NULL DEFAULT '',starred INTEGER NOT NULL DEFAULT 0,hidden INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS library_pins(id TEXT NOT NULL,ordinal INTEGER NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(id,ordinal));`)
    const sessionCols = (
      db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>
    ).map((c) => c.name)
    if (sessionCols.length > 0) {
      if (!sessionCols.includes("synced_level")) {
        db.exec(
          "ALTER TABLE sessions ADD COLUMN synced_level INTEGER NOT NULL DEFAULT 0"
        )
      }
      if (!sessionCols.includes("recent_preview")) {
        db.exec(
          "ALTER TABLE sessions ADD COLUMN recent_preview TEXT NOT NULL DEFAULT ''"
        )
      }
    }
    const callCols = (
      db.prepare("PRAGMA table_info(tool_calls)").all() as Array<{
        name: string
      }>
    ).map((c) => c.name)
    if (callCols.length > 0 && !callCols.includes("detail_loaded")) {
      db.exec(
        "ALTER TABLE tool_calls ADD COLUMN detail_loaded INTEGER NOT NULL DEFAULT 0"
      )
    }
  }

  list(params: URLSearchParams, gate: SessionPolicyGate) {
    gate.assertModuleEnabled()
    const clauses = [
      "coalesce(a.hidden,0)=?",
      "NOT (s.synced_level>=1 AND s.message_count=0)",
      "NOT (s.synced_level=0 AND s.turn_count=0 AND s.recent_preview='' AND s.title_safe=0)",
    ]
    const values: (string | number)[] = [
      params.get("view") === "hidden" ? 1 : 0,
    ]
    if (params.get("view") === "starred") clauses.push("a.starred=1")
    for (const [key, col] of [
      ["source", "s.source"],
      ["since", "s.updated_at"],
    ]) {
      const v = params.get(key)
      if (v) {
        clauses.push(col + (key === "since" ? ">=?" : "=?"))
        values.push(v)
      }
    }
    const project = params.get("project")?.trim()
    if (project) {
      clauses.push(
        "(instr(lower(s.project_name),lower(?)) OR instr(lower(s.cwd),lower(?)))"
      )
      values.push(project, project)
    }
    const q = params.get("q")?.trim()
    const {
      cte,
      join: searchJoin,
      hit,
      params: prefix,
    } = messageSearch(q ?? "")
    if (q) {
      clauses.push(
        "(hit IS NOT NULL OR " +
          metadataMatch +
          " OR instr(lower(a.alias),lower(?)))"
      )
      values.push(q, q, q, q)
    }
    const cursor = params.get("cursor")
    if (cursor) {
      let pair: unknown
      try {
        pair = JSON.parse(Buffer.from(cursor, "base64url").toString())
      } catch {}
      if (
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        !pair.every((x) => typeof x === "string")
      )
        throw new SessionServiceError("invalid_cursor", "列表位置无效。")
      clauses.push("(s.updated_at<? OR (s.updated_at=? AND s.id>?))")
      values.push(pair[0], pair[0], pair[1])
    }
    const sql =
      cte +
      `SELECT ${columns},${hit} AS hit,${preview} FROM ${tables} ${searchJoin} WHERE ${clauses.join(" AND ")} ORDER BY s.updated_at DESC,s.id ASC`
    const excerpt = q
      ? this.db.prepare(
          "SELECT substr(text,max(1,instr(lower(text),lower(?))-32),160) AS excerpt FROM messages WHERE session_id=? AND ordinal=?"
        )
      : null
    const items: LibraryItem[] = []
    for (const entry of this.db.prepare(sql).iterate(...prefix, ...values)) {
      const row = entry as unknown as Row
      if (
        !gate.isSourceEnabled(row.source as "moon" | "codex" | "antigravity") ||
        gate.isPathExcluded(row.cwd) ||
        gate.isPathExcluded(row.source_path)
      )
        continue
      const item = present(row)
      if (excerpt && row.hit !== null)
        item.preview = String(
          excerpt.get(q, row.id, row.hit)?.excerpt || item.preview
        )
      items.push(item)
      if (items.length === 31) break
    }
    const more = items.length > 30
    if (more) items.pop()
    const last = items.at(-1)
    return {
      items,
      next:
        more && last
          ? Buffer.from(JSON.stringify([last.updated, last.id])).toString(
              "base64url"
            )
          : null,
    }
  }

  session(id: string, gate: SessionPolicyGate) {
    gate.assertModuleEnabled()
    const row = this.db
      .prepare(
        `SELECT ${columns},${preview},s.partial_reason AS reason FROM ${tables} WHERE s.id=?`
      )
      .get(id) as unknown as
      | (Row & { revision: string; reason: string })
      | undefined
    if (!row)
      throw new SessionServiceError("session_not_found", "未找到会话。", 404)
    gate.assertSessionAccessible({
      source: row.source as "moon" | "codex" | "antigravity",
      cwd: row.cwd,
      sourcePath: row.source_path,
    })
    return row
  }

  private messages(id: string, start: number, full: boolean, limit: number) {
    const body =
      limit < 0
        ? "m.text AS text,0 AS clipped"
        : "substr(m.text,1,6000) AS text,length(m.text)>6000 AS clipped"
    const sql = `SELECT m.ordinal,m.turn_index AS turn,m.role,${body},m.timestamp,(${activity}) AS activity,
      EXISTS(SELECT 1 FROM library_pins p WHERE p.id=m.session_id AND p.ordinal=m.ordinal AND p.digest=m.content_digest) AS pinned
      FROM messages m WHERE m.session_id=? AND m.role IN ('user','assistant') AND m.ordinal>=?
      ${full ? "" : `AND NOT (${activity})`} ORDER BY m.ordinal LIMIT ?`
    return this.db
      .prepare(sql)
      .all(id, start, limit) as unknown as TranscriptMessage[]
  }

  private attachToolNames(id: string, messages: TranscriptMessage[]) {
    if (messages.length) {
      const records = new Map(messages.map((m) => [m.ordinal, m]))
      const calls = this.db
        .prepare(
          "SELECT ordinal,tool_name,status FROM tool_calls WHERE session_id=? AND ordinal BETWEEN ? AND ? ORDER BY call_index"
        )
        .all(id, messages[0].ordinal, messages[messages.length - 1].ordinal)
      for (const call of calls) {
        const m = records.get(Number(call.ordinal))
        if (m)
          (m.tools ??= []).push({
            name: String(call.tool_name),
            status: String(call.status),
          })
      }
    }
  }

  transcript(
    id: string,
    params: URLSearchParams,
    gate: SessionPolicyGate
  ): TranscriptPage {
    const row = this.session(id, gate)
    if (params.get("revision") && params.get("revision") !== row.revision)
      throw new SessionServiceError(
        "source_changed",
        "会话已更新，请刷新后继续。",
        409
      )
    let start = Number(params.get("start") || 1)
    if (!Number.isSafeInteger(start) || start < 1)
      throw new SessionServiceError("invalid_argument", "消息位置无效。")
    const full = params.get("mode") === "all"
    if (params.has("latest")) {
      const last = this.db
        .prepare(
          `SELECT m.ordinal FROM messages m WHERE m.session_id=? AND m.role IN ('user','assistant') ${full ? "" : `AND NOT (${activity})`} ORDER BY m.ordinal DESC LIMIT 40`
        )
        .all(id)
      start = Number(last.at(-1)?.ordinal ?? 1)
    }
    let relocated: number | undefined
    let missingHit = false
    const query = params.get("hitQuery")?.trim()
    if (query && params.get("hitRevision") !== row.revision) {
      const hit = this.db
        .prepare(
          "SELECT ordinal FROM messages WHERE session_id=? AND role IN ('user','assistant') AND instr(lower(text),lower(?)) ORDER BY ordinal LIMIT 1"
        )
        .get(id, query)
      missingHit = !hit
      start = relocated = Number(hit?.ordinal ?? 1)
    }
    const messages = this.messages(id, start, full, 41)
    const next = messages.length > 40 ? messages.pop()!.ordinal : null
    if (full) this.attachToolNames(id, messages)
    const prompts = this.db
      .prepare(
        `SELECT ordinal,substr(text,1,80) AS label FROM messages m WHERE session_id=? AND ${prompt} ORDER BY ordinal`
      )
      .all(id) as unknown as TranscriptPage["prompts"]
    const find = params.get("find")?.trim()
    const matches = find
      ? this.db
          .prepare(
            `SELECT ordinal FROM messages m WHERE session_id=? AND role IN ('user','assistant') AND instr(lower(text),lower(?)) ${full ? "" : `AND NOT (${activity})`} ORDER BY ordinal`
          )
          .all(id, find)
          .map((r) => Number(r.ordinal))
      : []
    const pins = this.db
      .prepare(
        "SELECT p.ordinal FROM library_pins p JOIN messages m ON m.session_id=p.id AND m.ordinal=p.ordinal AND m.content_digest=p.digest WHERE p.id=? ORDER BY p.ordinal"
      )
      .all(id)
      .map((r) => Number(r.ordinal))
    return {
      session: present(row),
      messages,
      next,
      prompts,
      relocated,
      missingHit,
      pins,
      matches,
      revision: row.revision,
      partialReason: row.reason,
    }
  }

  body(
    id: string,
    ordinal: number,
    revision: string | null,
    gate: SessionPolicyGate
  ) {
    const session = this.session(id, gate)
    if (revision !== session.revision)
      throw new SessionServiceError(
        "source_changed",
        "会话已更新，请刷新后读取。",
        409
      )
    const row = this.db
      .prepare(
        "SELECT text FROM messages WHERE session_id=? AND ordinal=? AND role IN ('user','assistant')"
      )
      .get(id, ordinal)
    if (!row)
      throw new SessionServiceError("session_not_found", "找不到此消息。", 404)
    return { text: String(row.text) }
  }

  export(id: string, gate: SessionPolicyGate, full = false) {
    const row = this.session(id, gate)
    const messages = this.messages(id, 1, full, -1)
    if (!messages.some((m) => m.text.trim() || (full && m.activity)))
      throw new SessionServiceError(
        "workbench_unavailable",
        "没有可导出的对话正文，请检查来源。",
        422
      )
    if (full) this.attachToolNames(id, messages)
    return {
      session: present(row),
      messages,
      partialReason: row.reason,
    }
  }

  edit(ids: string[], change: LibraryEdit, gate: SessionPolicyGate) {
    this.db.exec("BEGIN IMMEDIATE")
    try {
      for (const id of ids) {
        const session = this.session(id, gate)
        const { field, value } = change
        if (
          field === "pin" &&
          typeof value === "boolean" &&
          Number.isSafeInteger(change.ordinal)
        ) {
          if (!change.revision || change.revision !== session.revision)
            throw new SessionServiceError(
              "source_changed",
              "会话已更新，请刷新后固定消息。",
              409
            )
          const m = this.db
            .prepare(
              "SELECT content_digest FROM messages WHERE session_id=? AND ordinal=?"
            )
            .get(id, change.ordinal)
          if (!m)
            throw new SessionServiceError(
              "invalid_argument",
              "找不到要固定的消息。"
            )
          if (value)
            this.db
              .prepare("INSERT OR REPLACE INTO library_pins VALUES (?,?,?)")
              .run(id, change.ordinal, m.content_digest)
          else
            this.db
              .prepare("DELETE FROM library_pins WHERE id=? AND ordinal=?")
              .run(id, change.ordinal)
        } else if (
          (field === "alias" &&
            typeof value === "string" &&
            value.length <= 120) ||
          ((field === "starred" || field === "hidden") &&
            typeof value === "boolean")
        ) {
          this.db
            .prepare(
              `INSERT INTO library_sessions(id,${field}) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET ${field}=excluded.${field}`
            )
            .run(
              id,
              typeof value === "string"
                ? redactText(value.trim())
                : Number(value)
            )
        } else
          throw new SessionServiceError(
            "invalid_argument",
            "整理操作参数无效。"
          )
      }
      this.db.exec("COMMIT")
    } catch (e) {
      this.db.exec("ROLLBACK")
      throw e
    }
  }
}

let library: SessionLibrary | undefined
export function getSessionLibrary() {
  if (!library) {
    const db = new DatabaseSync(
      join(getSharedCore().dataDirs.sessions, "sessions.db")
    )
    db.exec("PRAGMA busy_timeout=3000")
    library = new SessionLibrary(db)
  }
  return library
}
