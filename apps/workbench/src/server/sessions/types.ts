export type SessionSource = "moon" | "codex" | "antigravity"

export type SessionErrorCode =
  | "session_not_found"
  | "indexing"
  | "ambiguous_session_id"
  | "module_disabled"
  | "source_disabled"
  | "path_excluded"
  | "detail_disabled_by_policy"
  | "source_changed"
  | "invalid_cursor"
  | "invalid_session_id"
  | "invalid_argument"
  | "workbench_unavailable"

export class SessionServiceError extends Error {
  readonly code: SessionErrorCode
  readonly status: number
  readonly details?: Record<string, unknown>

  constructor(
    code: SessionErrorCode,
    message: string,
    status = 400,
    details?: Record<string, unknown>
  ) {
    super(message)
    this.name = "SessionServiceError"
    this.code = code
    this.status = status
    this.details = details
  }
}

export type EditedFileStatus = "confirmed" | "attempted" | "failed"

export interface EditedFileEntry {
  path: string
  status: EditedFileStatus
}

export type SyncLevel = 0 | 1 | 2 | 3

export type SessionActivityStatus = "idle" | "running" | "completed" | "error"

export interface SessionRecord {
  id: string
  source: SessionSource
  nativeId: string
  title: string
  titleSafe: boolean
  cwd: string
  projectName: string
  gitBranch: string
  parentSessionId: string
  startedAt: string
  updatedAt: string
  turnCount: number
  messageCount: number
  toolCallCount: number
  partialHistory: boolean
  partialReason: string
  contentRevision: string
  sourcePath: string
  sourceVersion: string
  indexedAt: string
  syncedLevel?: SyncLevel
  recentPreview?: string
  status?: SessionActivityStatus
  lastAssistantPreview?: string
  lastAssistantAt?: string
}

export interface SessionEventSummary {
  id: string
  source: SessionSource
  nativeId: string
  title: string
  cwd: string
  projectName: string
  status: SessionActivityStatus
  updatedAt: string
  lastAssistantPreview: string
  lastAssistantAt: string
}

export type SessionRealtimeEvent =
  | {
      type: "session.created" | "session.updated"
      seq: number
      timestamp: number
      session: SessionEventSummary
    }
  | {
      type: "session.status_changed"
      seq: number
      timestamp: number
      previousStatus: SessionActivityStatus
      session: SessionEventSummary
    }
  | {
      type: "session.reply_completed"
      seq: number
      timestamp: number
      session: SessionEventSummary
    }
  | {
      type: "policy.changed"
      seq: number
      timestamp: number
      policyVersion: number
    }

export interface TurnRecord {
  sessionId: string
  turnIndex: number
  startOrdinal: number
  endOrdinal: number
  userSummary: string
  assistantSummary: string
  toolCounts: Record<string, number>
  hasError: boolean
  editedFiles: EditedFileEntry[]
  startedAt: string
  endedAt: string
}

export interface MessageRecord {
  sessionId: string
  ordinal: number
  turnIndex: number
  role: "user" | "assistant" | "system"
  text: string
  contentDigest: string
  thinkingRef: string
  thinkingTruncated?: boolean
  thinkingText?: string
  model: string
  timestamp: string
  hasToolCalls: boolean
  charLength: number
}

export type ToolCategory =
  | "Read"
  | "Edit"
  | "Write"
  | "Search"
  | "Command"
  | "Browser"
  | "MCP"
  | "Other"

export interface ToolCallRecord {
  sessionId: string
  callId: string
  callIndex: number
  nativeCallId: string
  turnIndex: number
  ordinal: number
  toolName: string
  category: ToolCategory
  inputSummary: string
  status: "ok" | "error" | "unknown"
  resultBytes: number
  detailDigest: string
  inputFull: string
  detailTruncated?: boolean
  resultFull: string
  sourceLocator?: string
  detailLoaded?: boolean
}

export interface ArtifactRecord {
  sessionId: string
  artifactId: string
  name: string
  relPath: string
  kind: "markdown" | "text"
  sizeBytes: number
  updatedAt: string
  sourcePath: string
}

export interface SessionBundle {
  session: SessionRecord
  turns: TurnRecord[]
  messages: MessageRecord[]
  toolCalls: ToolCallRecord[]
  artifacts: ArtifactRecord[]
}

export interface L3VisibilityConfig {
  allowToolDetail: boolean
  allowArtifacts: boolean
  allowThinking: boolean
}

export interface SessionWorkbenchConfig {
  sources: Record<SessionSource, boolean>
  excludePaths: string[]
  l3Visibility: L3VisibilityConfig
  overlayCopyMode: "id" | "prompt"
}

export interface SessionPolicySnapshot {
  moduleEnabled: boolean
  config: SessionWorkbenchConfig
  policyVersion: number
}

export interface SessionListFilter {
  source?: SessionSource
  project?: string
  query?: string
  since?: string
  currentSessionId?: string
  limit: number
  cursor?: string
}

export interface SessionCandidate {
  session_id: string
  source: SessionSource
  project: string
  title: string
  updated_at: string
}

export type ResolvedSessionResult =
  | { kind: "found"; session: SessionRecord }
  | { kind: "ambiguous"; candidates: SessionCandidate[] }
  | { kind: "not_found" }
