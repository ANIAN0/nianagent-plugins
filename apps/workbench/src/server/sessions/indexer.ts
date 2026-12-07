import { watch, type FSWatcher } from "node:fs"
import { stat } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { SessionPolicyGate } from "./gate"
import {
  DiscoveredAntigravitySession,
  discoverAntigravitySessions,
  getAntigravityHome,
  parseAntigravityL0,
  parseAntigravitySession,
} from "./providers/antigravity"
import {
  DiscoveredCodexFile,
  discoverCodexSessions,
  getCodexHome,
  parseCodexL0,
  parseCodexSession,
} from "./providers/codex"
import {
  DiscoveredSessionFile,
  discoverMoonSessions,
  parseMoonL0,
  parseMoonSession,
} from "./providers/moon"
import { SessionIndexStore } from "./store/interface"
import {
  SessionActivityStatus,
  SessionEventSummary,
  SessionRealtimeEvent,
  SessionRecord,
  SessionServiceError,
  SessionSource,
  SyncLevel,
} from "./types"
import {
  MAX_RELOAD_DETAIL_CHARS,
  PARSER_VERSION,
  SYNC_REFRESH_MAX_BYTES,
} from "./utils"

export interface SessionIndexerOptions {
  store: SessionIndexStore
  gate: SessionPolicyGate
  moonConversationsDir: string
}

type AnyDiscoveredItem =
  | { source: "moon"; item: DiscoveredSessionFile }
  | { source: "codex"; item: DiscoveredCodexFile }
  | { source: "antigravity"; item: DiscoveredAntigravitySession }

export class SessionIndexer {
  private readonly store: SessionIndexStore
  private readonly gate: SessionPolicyGate
  private readonly moonConversationsDir: string
  private readonly inFlightById = new Map<string, Promise<void>>()
  private fullScanPromise: Promise<void> | null = null
  private lastRecentCheckMs = 0
  private watchers: FSWatcher[] = []
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private readonly fileDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly listeners = new Set<(event: SessionRealtimeEvent) => void>()
  private eventSeq = 0
  private started = false

  constructor(options: SessionIndexerOptions) {
    this.store = options.store
    this.gate = options.gate
    this.moonConversationsDir = options.moonConversationsDir
  }

  get scanning() { return this.fullScanPromise !== null }

  getEventSeq(): number {
    return this.eventSeq
  }

  subscribe(listener: (event: SessionRealtimeEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emitPolicyChanged(policyVersion: number): void {
    this.broadcast({
      type: "policy.changed",
      seq: ++this.eventSeq,
      timestamp: Date.now(),
      policyVersion,
    })
  }

  private broadcast(event: SessionRealtimeEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // ignore subscriber errors
      }
    }
  }

  private toEventSummary(s: SessionRecord): SessionEventSummary {
    return {
      id: s.id,
      source: s.source,
      nativeId: s.nativeId,
      title: s.titleSafe ? s.title : "未命名会话",
      cwd: s.cwd,
      projectName: s.projectName,
      status: s.status ?? "idle",
      updatedAt: s.updatedAt,
      lastAssistantPreview: s.lastAssistantPreview ?? "",
      lastAssistantAt: s.lastAssistantAt ?? "",
    }
  }

  private emitSessionDiff(
    prev: SessionRecord | null,
    next: SessionRecord,
    allowReplyNotify: boolean
  ): void {
    const summary = this.toEventSummary(next)
    const now = Date.now()
    if (!prev) {
      this.broadcast({
        type: "session.created",
        seq: ++this.eventSeq,
        timestamp: now,
        session: summary,
      })
    }
    const prevStatus: SessionActivityStatus = prev?.status ?? "idle"
    const nextStatus: SessionActivityStatus = next.status ?? "idle"
    if (prevStatus !== nextStatus) {
      this.broadcast({
        type: "session.status_changed",
        seq: ++this.eventSeq,
        timestamp: now,
        previousStatus: prevStatus,
        session: summary,
      })
    }
    if (
      allowReplyNotify &&
      next.lastAssistantPreview &&
      nextStatus !== "running" &&
      (!prev ||
        prev.lastAssistantPreview !== next.lastAssistantPreview ||
        prev.lastAssistantAt !== next.lastAssistantAt ||
        prevStatus === "running")
    ) {
      const updatedMs = Date.parse(next.lastAssistantAt || next.updatedAt)
      if (!Number.isNaN(updatedMs) && now - updatedMs < 90_000) {
        this.broadcast({
          type: "session.reply_completed",
          seq: ++this.eventSeq,
          timestamp: now,
          session: summary,
        })
      }
    }
  }

  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    await this.gate.load()
    this.setupWatchers()
    this.pollTimer = setInterval(() => {
      if (!this.gate.isModuleEnabled()) return
      void this.reconcileRunningSessions().catch(() => {})
    }, 15_000)
    this.pollTimer.unref?.()
  }

  stop(): void {
    for (const w of this.watchers) {
      try {
        w.close()
      } catch {
        // ignore
      }
    }
    this.watchers = []
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    for (const t of this.fileDebounceTimers.values()) {
      clearTimeout(t)
    }
    this.fileDebounceTimers.clear()
    this.started = false
  }

  private setupWatchers(): void {
    const watchTargets: Array<{ source: SessionSource; dir: string }> = [
      { source: "moon", dir: this.moonConversationsDir },
      { source: "codex", dir: join(getCodexHome(), "sessions") },
      { source: "codex", dir: join(getCodexHome(), "archived_sessions") },
      { source: "antigravity", dir: join(getAntigravityHome(), "brain") },
    ]
    for (const { source, dir } of watchTargets) {
      try {
        const watcher = watch(dir, { recursive: true }, (_eventType, filename) => {
          if (!this.gate.isModuleEnabled() || !this.gate.isSourceEnabled(source)) return
          if (!filename) return
          const rel = String(filename)
          if (source === "codex" && !rel.endsWith(".jsonl") && !rel.endsWith(".jsonl.zst")) return
          if (source === "antigravity" && basename(rel) !== "transcript.jsonl") return
          if (source === "moon" && !rel.endsWith(".jsonl") && basename(rel) !== "index.json") return

          const fullPath = join(dir, rel)
          const key = `${source}:${fullPath}`
          const existingTimer = this.fileDebounceTimers.get(key)
          if (existingTimer) clearTimeout(existingTimer)
          const timer = setTimeout(() => {
            this.fileDebounceTimers.delete(key)
            void this.refreshChangedFile(source, fullPath).catch(() => {})
          }, 300)
          timer.unref?.()
          this.fileDebounceTimers.set(key, timer)
        })
        watcher.on("error", () => {})
        this.watchers.push(watcher)
      } catch {
        // Directory may not exist yet; periodic reconciliation + on-demand probe will cover it
      }
    }
  }

  private async refreshChangedFile(source: SessionSource, fullPath: string): Promise<void> {
    if (!this.gate.isModuleEnabled() || !this.gate.isSourceEnabled(source)) return
    if (this.gate.isPathExcluded(fullPath)) return

    if (source === "moon") {
      const existing = this.store.getSessionBySourcePath(fullPath)
      if (existing && !fullPath.endsWith("index.json")) {
        const single = await this.buildDiscoveredFromRecord(existing)
        if (single) {
          await this.refreshSingleItem(single, 0, true)
          return
        }
      }
      const discovery = await this.discoverSource("moon")
      if (!discovery.complete) return
      const versions = this.store.getSessionVersionMap("moon")
      for (const entry of discovery.items) {
        if (versions.get(entry.item.id) !== entry.item.sourceVersion) {
          await this.refreshSingleItem(entry, 0, true)
        }
      }
      return
    }

    if (source === "codex") {
      try {
        const st = await stat(fullPath)
        if (!st.isFile()) return
        const isZst = fullPath.endsWith(".jsonl.zst")
        const base = basename(fullPath)
          .replace(/\.jsonl\.zst$/i, "")
          .replace(/\.jsonl$/i, "")
        const uuidMatch = base.match(
          /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
        )
        const nativeId = uuidMatch ? uuidMatch[0] : base
        const entry: AnyDiscoveredItem = {
          source: "codex",
          item: {
            id: `codex:${nativeId}`,
            nativeId,
            sourcePath: fullPath,
            sourceVersion: `p${PARSER_VERSION}:${Math.floor(st.mtimeMs)}:${st.size}`,
            isZst,
            sizeBytes: st.size,
          },
        }
        await this.refreshSingleItem(entry, 0, true)
      } catch {
        // file deleted or transient rename
      }
      return
    }

    if (source === "antigravity") {
      try {
        const st = await stat(fullPath)
        if (!st.isFile()) return
        // Expected layout: <brain>/<nativeId>/.system_generated/logs/transcript.jsonl
        const logsDir = dirname(fullPath)
        const sysDir = dirname(logsDir)
        const brainSessionDir = dirname(sysDir)
        const nativeId = basename(brainSessionDir)
        if (!nativeId || nativeId === "brain") return
        const entry: AnyDiscoveredItem = {
          source: "antigravity",
          item: {
            id: `antigravity:${nativeId}`,
            nativeId,
            sourcePath: fullPath,
            brainDir: brainSessionDir,
            artifactFiles: [],
            sourceVersion: `p${PARSER_VERSION}:${Math.floor(st.mtimeMs)}:${st.size}`,
            sizeBytes: st.size,
          },
        }
        await this.refreshSingleItem(entry, 0, true)
      } catch {
        // ignore transient error
      }
    }
  }

  private async reconcileRunningSessions(): Promise<void> {
    const policy = this.gate.getSnapshot()
    const running = this.store.getRunningSessions(policy)
    for (const session of running) {
      const single = await this.buildDiscoveredFromRecord(session)
      if (single) {
        await this.refreshSingleItem(single, 0, true)
      }
    }
  }

  private async buildDiscoveredFromRecord(
    session: SessionRecord
  ): Promise<AnyDiscoveredItem | null> {
    try {
      const st = await stat(session.sourcePath)
      if (!st.isFile()) return null
      const sourceVersion = `p${PARSER_VERSION}:${Math.floor(st.mtimeMs)}:${st.size}`
      if (session.source === "codex") {
        return {
          source: "codex",
          item: {
            id: session.id,
            nativeId: session.nativeId,
            sourcePath: session.sourcePath,
            sourceVersion,
            isZst: session.sourcePath.endsWith(".jsonl.zst"),
            sizeBytes: st.size,
            titleHint: session.titleSafe ? session.title : undefined,
          },
        }
      }
      if (session.source === "antigravity") {
        const brainDir = dirname(dirname(dirname(session.sourcePath)))
        return {
          source: "antigravity",
          item: {
            id: session.id,
            nativeId: session.nativeId,
            sourcePath: session.sourcePath,
            brainDir,
            artifactFiles: [],
            sourceVersion,
            sizeBytes: st.size,
          },
        }
      }
      return {
        source: "moon",
        item: {
          id: session.id,
          nativeId: session.nativeId,
          sourcePath: session.sourcePath,
          sourceVersion,
          sizeBytes: st.size,
          meta: {
            id: session.nativeId,
            cwd: session.cwd,
            title: session.title,
            createdAt: session.startedAt,
            updatedAt: session.updatedAt,
            status: session.status,
          },
        },
      }
    } catch {
      return null
    }
  }

  triggerFullScan(options?: { force?: boolean }): Promise<void> {
    const force = Boolean(options?.force)
    if (this.fullScanPromise && !force) return this.fullScanPromise
    const previous = this.fullScanPromise
    const task = (async () => {
      if (previous) await previous.catch(() => {})
      await this.runFullScan(force)
    })().finally(() => {
      if (this.fullScanPromise === task) this.fullScanPromise = null
    })
    this.fullScanPromise = task
    return task
  }

  private async runFullScan(force = false): Promise<void> {
    if (!this.gate.isModuleEnabled()) return
    const policy = this.gate.getSnapshot()
    this.store.purgeByPolicy(policy)

    if (policy.config.sources.moon) {
      await this.scanSource("moon", policy.policyVersion, force)
    }
    if (policy.config.sources.codex) {
      await this.scanSource("codex", policy.policyVersion, force)
    }
    if (policy.config.sources.antigravity) {
      await this.scanSource("antigravity", policy.policyVersion, force)
    }
  }

  private async discoverSource(source: SessionSource): Promise<{
    complete: boolean
    error: string
    items: AnyDiscoveredItem[]
  }> {
    if (source === "moon") {
      const res = await discoverMoonSessions(this.moonConversationsDir)
      return {
        complete: res.complete,
        error: res.error,
        items: res.items.map((item) => ({ source: "moon", item })),
      }
    }
    if (source === "codex") {
      const res = await discoverCodexSessions()
      return {
        complete: res.complete,
        error: res.error,
        items: res.items.map((item) => ({ source: "codex", item })),
      }
    }
    const res = await discoverAntigravitySessions()
    return {
      complete: res.complete,
      error: res.error,
      items: res.items.map((item) => ({ source: "antigravity", item })),
    }
  }

  private async scanSource(
    source: SessionSource,
    policyVersion: number,
    force = false
  ): Promise<void> {
    const discovery = await this.discoverSource(source)
    if (!discovery.complete) {
      this.store.setSyncMeta({
        source,
        lastScanAt: new Date().toISOString(),
        lastError: discovery.error,
        sessionCount: 0,
        policyVersion,
      })
      return
    }

    const existingVersions = this.store.getSessionVersionMap(source)
    const validIds = new Set<string>()
    let count = 0

    for (const entry of discovery.items) {
      if (!this.gate.isModuleEnabled() || !this.gate.isSourceEnabled(source)) return
      const item = entry.item
      if (this.gate.isPathExcluded(item.sourcePath)) continue
      if (
        entry.source === "moon" &&
        entry.item.meta.cwd &&
        this.gate.isPathExcluded(entry.item.meta.cwd)
      ) {
        continue
      }
      validIds.add(item.id)
      count += 1
      if (!force && existingVersions.get(item.id) === item.sourceVersion) {
        continue
      }
      await this.refreshSingleItem(entry, 0)
      await new Promise((r) => setImmediate(r))
    }

    this.store.deleteMissingSessions(source, validIds)
    this.store.setSyncMeta({
      source,
      lastScanAt: new Date().toISOString(),
      lastError: "",
      sessionCount: count,
      policyVersion,
    })
  }

  private refreshSingleItem(
    entry: AnyDiscoveredItem,
    targetLevel: SyncLevel = 0,
    allowReplyNotify = false
  ): Promise<void> {
    const id = entry.item.id
    const key = `${id}:L${targetLevel}`
    const existing = this.inFlightById.get(key)
    if (existing) return existing

    const task = (async () => {
      const prev = this.store.getSessionById(id)
      if (targetLevel === 0) {
        const session =
          entry.source === "moon"
            ? await parseMoonL0(entry.item)
            : entry.source === "codex"
              ? await parseCodexL0(entry.item)
              : await parseAntigravityL0(entry.item)
        if (
          session &&
          this.gate.isModuleEnabled() &&
          this.gate.isSourceEnabled(session.source) &&
          !this.gate.isPathExcluded(session.cwd) &&
          !this.gate.isPathExcluded(session.sourcePath)
        ) {
          const changed = this.store.upsertSessionL0(session)
          if (changed || (prev && prev.status !== session.status)) {
            this.emitSessionDiff(prev, session, allowReplyNotify)
          }
        }
        return
      }

      const bundle =
        entry.source === "moon"
          ? await parseMoonSession(entry.item)
          : entry.source === "codex"
            ? await parseCodexSession(entry.item)
            : await parseAntigravitySession(entry.item)
      const { source, cwd, sourcePath } = bundle.session
      if (
        this.gate.isModuleEnabled() &&
        this.gate.isSourceEnabled(source) &&
        !this.gate.isPathExcluded(cwd) &&
        !this.gate.isPathExcluded(sourcePath)
      ) {
        const changed = this.store.upsertSessionBundle(bundle, targetLevel)
        if (changed) {
          this.emitSessionDiff(prev, bundle.session, allowReplyNotify)
        }
      }
    })().finally(() => {
      this.inFlightById.delete(key)
    })

    this.inFlightById.set(key, task)
    return task
  }

  async ensureRecentFresh(): Promise<void> {
    this.gate.assertModuleEnabled()
    const now = Date.now()
    if (now - this.lastRecentCheckMs < 2000) return
    this.lastRecentCheckMs = now

    const policy = this.gate.getSnapshot()
    const sources: SessionSource[] = ["moon", "codex", "antigravity"]

    let hasMorePending = false
    for (const source of sources) {
      if (!policy.config.sources[source]) continue
      const discovery = await this.discoverSource(source)
      if (!discovery.complete) continue
      const versions = this.store.getSessionVersionMap(source)
      const validIds = new Set<string>()
      let sourceSync = 0
      const sourceDeadline = Date.now() + 800
      for (const entry of discovery.items) {
        const item = entry.item
        if (this.gate.isPathExcluded(item.sourcePath)) continue
        validIds.add(item.id)
        if (versions.get(item.id) !== item.sourceVersion) {
          if (sourceSync < 20 && Date.now() < sourceDeadline) {
            await this.refreshSingleItem(entry, 0)
            sourceSync += 1
          } else {
            hasMorePending = true
          }
        }
      }
      if (!hasMorePending) {
        this.store.deleteMissingSessions(source, validIds)
      }
    }
    if (hasMorePending) {
      void this.triggerFullScan().catch(() => {})
    }
  }

  async resolveAndRefreshSession(
    idOrPrefix: string,
    options?: { minLevel?: SyncLevel }
  ): Promise<{
    session: SessionRecord
    staleRefreshing: boolean
  }> {
    this.gate.assertModuleEnabled()
    const minLevel: SyncLevel = options?.minLevel ?? 2
    const policy = this.gate.getSnapshot()

    let resolved = this.store.resolveSession(idOrPrefix, policy)
    if (resolved.kind === "not_found") {
      const sources: SessionSource[] = ["moon", "codex", "antigravity"]
      for (const source of sources) {
        if (!policy.config.sources[source]) continue
        const discovery = await this.discoverSource(source)
        if (!discovery.complete) continue
        const target = discovery.items.find(
          (e) =>
            e.item.id === idOrPrefix ||
            e.item.nativeId === idOrPrefix ||
            e.item.id.startsWith(idOrPrefix) ||
            e.item.nativeId.startsWith(idOrPrefix)
        )
        if (target) {
          await this.refreshSingleItem(target, minLevel)
          break
        }
      }
      resolved = this.store.resolveSession(idOrPrefix, policy)
    }

    if (resolved.kind === "not_found") {
      throw new SessionServiceError(
        "session_not_found",
        `未找到会话：${idOrPrefix}`,
        404
      )
    }
    if (resolved.kind === "ambiguous") {
      throw new SessionServiceError(
        "ambiguous_session_id",
        `会话前缀 ${idOrPrefix} 匹配到多个会话，请提供更具体的规范 ID。`,
        409,
        { candidates: resolved.candidates }
      )
    }

    const session = resolved.session
    this.gate.assertSessionAccessible(session)

    let staleRefreshing = false
    try {
      const st = await stat(session.sourcePath)
      const currentVersionPrefix = `p${PARSER_VERSION}:${Math.floor(st.mtimeMs)}:${st.size}`
      const versionMatches = session.sourceVersion.startsWith(currentVersionPrefix)
      const currentLevel = session.syncedLevel ?? 0
      const effectiveTargetLevel: SyncLevel = versionMatches
        ? (Math.max(currentLevel, minLevel) as SyncLevel)
        : (Math.max(currentLevel, minLevel) as SyncLevel)

      if (!versionMatches || currentLevel < minLevel) {
        const resolveTarget = async (): Promise<AnyDiscoveredItem | null> => {
          if (session.source === "codex" || session.source === "moon") {
            const direct = await this.buildDiscoveredFromRecord(session)
            if (direct) return direct
          }
          const disc = await this.discoverSource(session.source)
          return disc.items.find((e) => e.item.id === session.id) ?? null
        }
        if (st.size <= SYNC_REFRESH_MAX_BYTES || currentLevel < minLevel) {
          const match = await resolveTarget()
          if (match) {
            await this.refreshSingleItem(match, effectiveTargetLevel)
            const updated = this.store.getSessionById(session.id)
            if (updated) {
              this.gate.assertSessionAccessible(updated)
              return { session: updated, staleRefreshing: false }
            }
          }
        } else {
          staleRefreshing = true
          void resolveTarget()
            .then((match) => {
              if (match) return this.refreshSingleItem(match, effectiveTargetLevel)
            })
            .catch(() => {})
        }
      }
    } catch {
      // Return cached session on transient stat error
    }

    return { session, staleRefreshing }
  }

  async loadFullToolCallDetail(
    session: SessionRecord,
    callId: string
  ): Promise<{
    inputFull: string
    resultFull: string
    incomplete: boolean
    incompleteReason?: string
  }> {
    const cached = this.store.getToolCallDetail(session.id, callId)
    if (cached && cached.detailLoaded) {
      const resultIncomplete =
        cached.resultBytes > Buffer.byteLength(cached.resultFull, "utf8")
      return {
        inputFull: cached.inputFull,
        resultFull: cached.resultFull,
        incomplete: Boolean(cached.detailTruncated || resultIncomplete || session.partialHistory),
      }
    }
    try {
      const discovery = await this.discoverSource(session.source)
      const match = discovery.items.find((e) => e.item.id === session.id)
      if (!match) {
        return {
          inputFull: "",
          resultFull: "",
          incomplete: true,
          incompleteReason: "source_file_unavailable",
        }
      }
      const bundle =
        match.source === "moon"
          ? await parseMoonSession(match.item, { fullDetailCallId: callId })
          : match.source === "codex"
            ? await parseCodexSession(match.item, { fullDetailCallId: callId })
            : await parseAntigravitySession(match.item, {
                fullDetailCallId: callId,
              })
      const found = bundle.toolCalls.find((tc) => tc.callId === callId)
      if (!found) {
        return {
          inputFull: "",
          resultFull: "",
          incomplete: true,
          incompleteReason: bundle.session.partialHistory
            ? bundle.session.partialReason || "source_partial_history"
            : "tool_call_not_found_in_source",
        }
      }
      const resultIncomplete =
        found.resultBytes > Buffer.byteLength(found.resultFull, "utf8")
      this.store.markToolCallDetailLoaded(
        session.id,
        callId,
        found.inputFull,
        found.resultFull,
        Boolean(found.detailTruncated)
      )
      return {
        inputFull: found.inputFull,
        resultFull: found.resultFull,
        incomplete: Boolean(found.detailTruncated || resultIncomplete || bundle.session.partialHistory),
        ...(found.detailTruncated
          ? { incompleteReason: "source_detail_truncated" }
          : resultIncomplete
          ? { incompleteReason: "result_exceeded_2mib_detail_cap" }
          : bundle.session.partialHistory
            ? { incompleteReason: bundle.session.partialReason || "source_partial_history" }
            : {}),
      }
    } catch {
      return {
        inputFull: "",
        resultFull: "",
        incomplete: true,
        incompleteReason: "source_read_failed",
      }
    }
  }

  async loadFullThinkingDetail(
    session: SessionRecord,
    ordinal: number
  ): Promise<{
    thinkingText: string
    incomplete: boolean
    incompleteReason?: string
  }> {
    try {
      const discovery = await this.discoverSource(session.source)
      const match = discovery.items.find((e) => e.item.id === session.id)
      if (!match) {
        return {
          thinkingText: "",
          incomplete: true,
          incompleteReason: "source_file_unavailable",
        }
      }
      const bundle =
        match.source === "moon"
          ? await parseMoonSession(match.item, { fullThinkingOrdinal: ordinal })
          : match.source === "codex"
            ? await parseCodexSession(match.item, {
                fullThinkingOrdinal: ordinal,
              })
            : await parseAntigravitySession(match.item, {
                fullThinkingOrdinal: ordinal,
              })
      const found = bundle.messages.find((m) => m.ordinal === ordinal)
      if (!found || !found.thinkingText) {
        return {
          thinkingText: "",
          incomplete: true,
          incompleteReason: bundle.session.partialHistory
            ? bundle.session.partialReason || "source_partial_history"
            : "thinking_not_found_in_source",
        }
      }
      const hitReloadCap = found.thinkingText.length >= MAX_RELOAD_DETAIL_CHARS
      return {
        thinkingText: found.thinkingText,
        incomplete: Boolean(found.thinkingTruncated || hitReloadCap || bundle.session.partialHistory),
        ...(found.thinkingTruncated
          ? { incompleteReason: "source_thinking_truncated" }
          : hitReloadCap
          ? { incompleteReason: "thinking_exceeded_2mib_detail_cap" }
          : bundle.session.partialHistory
            ? {
                incompleteReason:
                  bundle.session.partialReason || "source_partial_history",
              }
            : {}),
      }
    } catch {
      return {
        thinkingText: "",
        incomplete: true,
        incompleteReason: "source_read_failed",
      }
    }
  }
}
