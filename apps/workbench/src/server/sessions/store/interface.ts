import {
  ArtifactRecord,
  MessageRecord,
  ResolvedSessionResult,
  SessionBundle,
  SessionListFilter,
  SessionPolicySnapshot,
  SessionRecord,
  SessionSource,
  SyncLevel,
  ToolCallRecord,
  TurnRecord,
} from "../types"

export interface SessionListItem {
  session: SessionRecord
  snippet?: string
  matchOrdinal?: number
}

export interface SessionListResult {
  items: SessionListItem[]
  totalApprox?: number
  hasMore: boolean
  snapshotUpdatedAt: string
}

export interface OutlinePage {
  session: SessionRecord
  turns: TurnRecord[]
  artifacts: ArtifactRecord[]
  editedFiles: Array<{
    path: string
    status: "confirmed" | "attempted" | "failed"
  }>
  totalTurns: number
  hasMore: boolean
}

export interface MessagesPage {
  session: SessionRecord
  messages: MessageRecord[]
  hasMore: boolean
}

export interface ToolCallsPage {
  session: SessionRecord
  toolCalls: ToolCallRecord[]
  total: number
  hasMore: boolean
}

export interface SyncMetaRecord {
  source: SessionSource
  lastScanAt: string
  lastSuccessAt?: string
  lastError: string
  sessionCount: number
  policyVersion: number
}

export interface SessionIndexStore {
  close(): void
  getSessionById(id: string): SessionRecord | null
  getSessionBySourcePath(sourcePath: string): SessionRecord | null
  getRunningSessions(policy: SessionPolicySnapshot): SessionRecord[]
  resolveSession(
    idOrPrefix: string,
    policy: SessionPolicySnapshot
  ): ResolvedSessionResult
  upsertSessionL0(session: SessionRecord): boolean
  upsertSessionBundle(bundle: SessionBundle, level?: SyncLevel): boolean
  markToolCallDetailLoaded(
    sessionId: string,
    callId: string,
    inputFull: string,
    resultFull: string,
    detailTruncated: boolean
  ): void
  markSessionLevel(sessionId: string, level: SyncLevel): void
  deleteMissingSessions(source: SessionSource, existingIds: Set<string>): number
  purgeByPolicy(policy: SessionPolicySnapshot): number
  listSessions(
    filter: SessionListFilter,
    policy: SessionPolicySnapshot
  ): SessionListResult
  getRecentSessions(
    limit: number,
    source: SessionSource | undefined,
    policy: SessionPolicySnapshot
  ): SessionRecord[]
  getOutline(
    sessionId: string,
    turnFrom: number,
    limit: number,
    snapshotMaxTurn?: number
  ): OutlinePage | null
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
  ): MessagesPage | null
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
  ): ToolCallsPage | null
  getToolCallDetail(sessionId: string, callId: string): ToolCallRecord | null
  getMessageByOrdinal(sessionId: string, ordinal: number): MessageRecord | null
  getArtifactById(sessionId: string, artifactId: string): ArtifactRecord | null
  getArtifacts(sessionId: string): ArtifactRecord[]
  getSyncMeta(): SyncMetaRecord[]
  setSyncMeta(meta: SyncMetaRecord): void
  getSessionVersionMap(source: SessionSource): Map<string, string>
  computePrefixDigest(
    sessionId: string,
    kind: "outline" | "messages" | "tools",
    maxKey: number
  ): string
}
