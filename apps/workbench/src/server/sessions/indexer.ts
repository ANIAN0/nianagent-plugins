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
import { extractReplyPreview, sanitizeTitle } from "./redact"
import { ProcessProbe, type ProcessProbeSnapshot } from "./process-probe"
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
  deriveProjectName,
  MAX_RELOAD_DETAIL_CHARS,
  PARSER_VERSION,
  sha256Short,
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

export interface ExternalLifecycleInput {
  protocol?: "hook" | "acp" | "telemetry"
  source: SessionSource
  nativeId: string
  event:
    | "turn.started"
    | "tool.started"
    | "tool.completed"
    | "turn.completed"
    | "turn.failed"
    | "session.ended"
  cwd?: string
  title?: string
  preview?: string
  timestamp?: string
}

const SETTLING_WINDOW_MS = 1500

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
  private readonly fileDebounceTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >()
  private readonly settleTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >()
  private readonly authoritativeSignals = new Map<
    string,
    {
      status: SessionActivityStatus
      expiresAt: number
      preview?: string
      updatedAt?: string
    }
  >()
  private readonly listeners = new Set<(event: SessionRealtimeEvent) => void>()
  private readonly lastNotifiedPreview = new Map<string, string>()
  private readonly processProbe = new ProcessProbe(4000)
  private eventSeq = 0
  private started = false

  constructor(options: SessionIndexerOptions) {
    this.store = options.store
    this.gate = options.gate
    this.moonConversationsDir = options.moonConversationsDir
  }

  get scanning() {
    return this.fullScanPromise !== null
  }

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
    if (prev && prev.sourceVersion !== next.sourceVersion)
      this.broadcast({
        type: "session.updated",
        seq: ++this.eventSeq,
        timestamp: Date.now(),
        session: summary,
      })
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
      next.source !== "moon" &&
      next.lastAssistantPreview &&
      nextStatus === "completed" &&
      this.lastNotifiedPreview.get(next.id) !== next.lastAssistantPreview &&
      (!prev ||
        prev.lastAssistantPreview !== next.lastAssistantPreview ||
        prev.lastAssistantAt !== next.lastAssistantAt ||
        prevStatus === "running")
    ) {
      const updatedMs = Date.parse(next.lastAssistantAt || next.updatedAt)
      if (!Number.isNaN(updatedMs) && now - updatedMs < 90_000) {
        this.lastNotifiedPreview.set(next.id, next.lastAssistantPreview)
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
    }, 10_000)
    this.pollTimer.unref?.()
  }

  async shutdown(): Promise<void> {
    this.stop()
    await Promise.allSettled([this.fullScanPromise, ...this.inFlightById.values()])
    this.stop()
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
    for (const t of this.settleTimers.values()) {
      clearTimeout(t)
    }
    this.settleTimers.clear()
    this.authoritativeSignals.clear()
    this.processProbe.clear()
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
        const watcher = watch(
          dir,
          { recursive: true },
          (_eventType, filename) => {
            if (
              !this.gate.isModuleEnabled() ||
              !this.gate.isSourceEnabled(source)
            )
              return
            if (!filename) return
            const rel = String(filename)
            if (
              source === "codex" &&
              !rel.endsWith(".jsonl") &&
              !rel.endsWith(".jsonl.zst")
            )
              return
            if (
              source === "antigravity" &&
              basename(rel) !== "transcript.jsonl"
            )
              return
            if (
              source === "moon" &&
              !rel.endsWith(".jsonl") &&
              basename(rel) !== "index.json"
            )
              return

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
          }
        )
        watcher.on("error", () => {})
        this.watchers.push(watcher)
      } catch {
        // Directory may not exist yet; periodic reconciliation + on-demand probe will cover it
      }
    }
  }

  private async refreshChangedFile(
    source: SessionSource,
    fullPath: string
  ): Promise<void> {
    if (!this.gate.isModuleEnabled() || !this.gate.isSourceEnabled(source))
      return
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
    for (const [id, signal] of this.authoritativeSignals) {
      if (signal.expiresAt <= Date.now()) this.authoritativeSignals.delete(id)
    }
    const running = this.store.getRunningSessions(policy)
    if (running.length === 0) return
    const hasExternalRunning = running.some(
      (s) => s.source !== "moon" && s.sourcePath
    )
    const processSnapshot = hasExternalRunning
      ? await this.processProbe.getSnapshot()
      : undefined
    for (const session of running) {
      if (!session.sourcePath) {
        if (
          !this.getActiveAuthoritativeSignal(session.id) &&
          Date.now() - Date.parse(session.indexedAt) >= 60_000
        ) {
          const next = {
            ...session,
            status: "idle" as const,
            indexedAt: new Date().toISOString(),
          }
          if (this.store.upsertSessionL0(next))
            this.emitSessionDiff(session, next, false)
        }
        continue
      }
      const single = await this.buildDiscoveredFromRecord(session)
      if (single) {
        await this.refreshSingleItem(single, 0, true, processSnapshot)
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
            sourceVersion: session.sourceVersion.startsWith(sourceVersion + ":")
              ? session.sourceVersion
              : sourceVersion,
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

  private queuedPolicy = -1
  private scanGeneration = 0
  get generation() {
    return this.scanGeneration
  }
  triggerFullScan(options?: { force?: boolean }): Promise<void> {
    const force = Boolean(options?.force)
    const version = this.gate.getSnapshot().policyVersion
    if (this.fullScanPromise && !force && this.queuedPolicy === version)
      return this.fullScanPromise
    this.queuedPolicy = version
    const previous = this.fullScanPromise
    const task = (async () => {
      if (previous) await previous.catch(() => {})
      await this.runFullScan(force)
    })().finally(() => {
      if (this.fullScanPromise === task) {
        this.fullScanPromise = null
        this.scanGeneration++
      }
    })
    this.fullScanPromise = task
    return task
  }

  private async runFullScan(force = false): Promise<void> {
    if (!this.gate.isModuleEnabled()) return
    const policy = this.gate.getSnapshot()
    this.store.purgeByPolicy(policy)

    for (const source of ["moon", "codex", "antigravity"] as const) {
      if (this.gate.getSnapshot().policyVersion !== policy.policyVersion) return
      if (!policy.config.sources[source]) continue
      try {
        await this.scanSource(source, policy.policyVersion, force)
      } catch {
        this.store.setSyncMeta({
          source,
          lastScanAt: new Date().toISOString(),
          lastError: "扫描未完成，请检查来源后重试。",
          sessionCount: 0,
          policyVersion: policy.policyVersion,
        })
      }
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
      if (!this.gate.isModuleEnabled() || !this.gate.isSourceEnabled(source))
        return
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

    if (this.gate.getSnapshot().policyVersion !== policyVersion) return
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
    allowReplyNotify = false,
    processSnapshot?: ProcessProbeSnapshot
  ): Promise<void> {
    const id = entry.item.id
    const key = JSON.stringify([id, targetLevel, entry.item.sourceVersion])
    const existing = this.inFlightById.get(key)
    if (existing) return existing

    const task = (async () => {
      const prev = this.store.getSessionById(id)
      const superseded = () => {
        const current = this.store.getSessionById(id)
        return (
          current?.sourceVersion !== prev?.sourceVersion &&
          current?.sourceVersion !== entry.item.sourceVersion
        )
      }
      if (targetLevel === 0) {
        const session =
          entry.source === "moon"
            ? await parseMoonL0(entry.item)
            : entry.source === "codex"
              ? await parseCodexL0(entry.item)
              : await parseAntigravityL0(entry.item)
        if (
          session &&
          !superseded() &&
          this.gate.isModuleEnabled() &&
          this.gate.isSourceEnabled(session.source) &&
          !this.gate.isPathExcluded(session.cwd) &&
          !this.gate.isPathExcluded(session.sourcePath)
        ) {
          this.applySettlingAndSignals(entry, prev, session, processSnapshot)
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
      if (superseded()) return
      const { source, cwd, sourcePath } = bundle.session
      if (
        this.gate.isModuleEnabled() &&
        this.gate.isSourceEnabled(source) &&
        !this.gate.isPathExcluded(cwd) &&
        !this.gate.isPathExcluded(sourcePath)
      ) {
        this.applySettlingAndSignals(
          entry,
          prev,
          bundle.session,
          processSnapshot
        )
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
    if (this.scanning || now - this.lastRecentCheckMs < 2000) return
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
      if (this.gate.getSnapshot().policyVersion !== policy.policyVersion) return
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
    options?: { minLevel?: SyncLevel; requireFresh?: boolean }
  ): Promise<{
    session: SessionRecord
    staleRefreshing: boolean
    stale?: boolean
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
    let unavailable = false
    try {
      const st = await stat(session.sourcePath)
      const currentVersionPrefix = `p${PARSER_VERSION}:${Math.floor(st.mtimeMs)}:${st.size}`
      const versionMatches =
        session.sourceVersion === currentVersionPrefix ||
        session.sourceVersion.startsWith(currentVersionPrefix + ":")
      const currentLevel = session.syncedLevel ?? 0
      const effectiveTargetLevel = Math.max(currentLevel, minLevel) as SyncLevel

      if (!versionMatches || currentLevel < minLevel) {
        const resolveTarget = async (): Promise<AnyDiscoveredItem | null> => {
          if (session.source === "codex" || session.source === "moon") {
            const direct = await this.buildDiscoveredFromRecord(session)
            if (direct) return direct
          }
          const disc = await this.discoverSource(session.source)
          return disc.items.find((e) => e.item.id === session.id) ?? null
        }
        if (
          options?.requireFresh ||
          st.size <= SYNC_REFRESH_MAX_BYTES ||
          currentLevel < minLevel
        ) {
          const match = await resolveTarget()
          if (match) {
            await this.refreshSingleItem(match, effectiveTargetLevel)
            const updated = this.store.getSessionById(session.id)
            if (
              updated &&
              updated.sourceVersion === match.item.sourceVersion &&
              (updated.syncedLevel ?? 0) >= minLevel
            ) {
              this.gate.assertSessionAccessible(updated)
              return { session: updated, staleRefreshing: false }
            }
          }
          unavailable = true
        } else {
          staleRefreshing = true
          void resolveTarget()
            .then((match) => {
              if (match)
                return this.refreshSingleItem(match, effectiveTargetLevel)
            })
            .catch(() => {})
        }
      }
    } catch (error) {
      if (error instanceof SessionServiceError && error.status === 403)
        throw error
      unavailable = true
    }
    this.gate.assertSessionAccessible(session)
    const actual = this.store.getSessionById(session.id)
    if (!actual)
      throw new SessionServiceError("session_not_found", "会话已移除。", 404)
    this.gate.assertSessionAccessible(actual)
    if (
      (actual.syncedLevel ?? 0) < minLevel ||
      (unavailable && options?.requireFresh)
    )
      throw new SessionServiceError(
        "workbench_unavailable",
        "无法获取当前会话正文，请检查来源并重试。",
        503
      )
    return {
      session: actual,
      staleRefreshing,
      stale: unavailable || staleRefreshing,
    }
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
        incomplete: Boolean(
          cached.detailTruncated || resultIncomplete || session.partialHistory
        ),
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
      this.gate.assertSessionAccessible(bundle.session)
      this.gate.assertL3TargetAllowed("tool_call")
      if (
        this.store.getSessionById(session.id)?.sourceVersion !==
          session.sourceVersion ||
        bundle.session.sourceVersion.split(":").slice(0, 3).join(":") !==
          session.sourceVersion.split(":").slice(0, 3).join(":")
      )
        throw new SessionServiceError(
          "source_changed",
          "源会话已变化，请刷新后重试。",
          409
        )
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
        incomplete: Boolean(
          found.detailTruncated ||
          resultIncomplete ||
          bundle.session.partialHistory
        ),
        ...(found.detailTruncated
          ? { incompleteReason: "source_detail_truncated" }
          : resultIncomplete
            ? { incompleteReason: "result_exceeded_2mib_detail_cap" }
            : bundle.session.partialHistory
              ? {
                  incompleteReason:
                    bundle.session.partialReason || "source_partial_history",
                }
              : {}),
      }
    } catch (error) {
      if (error instanceof SessionServiceError) throw error
      return {
        inputFull: "",
        resultFull: "",
        incomplete: true,
        incompleteReason: "source_read_failed",
      }
    }
  }

  private getActiveAuthoritativeSignal(sessionId: string) {
    const sig = this.authoritativeSignals.get(sessionId)
    if (!sig) return undefined
    if (Date.now() > sig.expiresAt) {
      this.authoritativeSignals.delete(sessionId)
      return undefined
    }
    return sig
  }

  private scheduleSettleCheck(entry: AnyDiscoveredItem, delayMs: number): void {
    const id = entry.item.id
    const existing = this.settleTimers.get(id)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.settleTimers.delete(id)
      void this.refreshSingleItem(entry, 0, true).catch(() => {})
    }, delayMs)
    timer.unref?.()
    this.settleTimers.set(id, timer)
  }

  private applySettlingAndSignals(
    entry: AnyDiscoveredItem,
    prev: SessionRecord | null | undefined,
    session: SessionRecord,
    processSnapshot?: ProcessProbeSnapshot
  ): void {
    const sig = this.getActiveAuthoritativeSignal(session.id)
    if (sig) {
      session.status = sig.status
      if (sig.updatedAt) session.updatedAt = sig.updatedAt
      if (sig.preview) {
        session.lastAssistantPreview = sig.preview
      }
      if (sig.status === "completed" || sig.status === "error") {
        const existingTimer = this.settleTimers.get(session.id)
        if (existingTimer) {
          clearTimeout(existingTimer)
          this.settleTimers.delete(session.id)
        }
      }
      return
    }

    if (session.source === "moon") return
    const mtimeMs = Number(entry.item.sourceVersion.split(":")[1] || 0)
    const ageMs = mtimeMs > 0 ? Date.now() - mtimeMs : SETTLING_WINDOW_MS
    const sourceState = processSnapshot?.available
      ? processSnapshot.sources[session.source]
      : undefined

    // Calibration 1: if the external agent process is no longer alive, converge
    // stale running sessions immediately instead of waiting for the 120s timeout.
    if (
      sourceState &&
      !sourceState.processAlive &&
      session.status === "running" &&
      ageMs > 2000
    ) {
      const existingTimer = this.settleTimers.get(session.id)
      if (existingTimer) {
        clearTimeout(existingTimer)
        this.settleTimers.delete(session.id)
      }
      session.status = session.lastAssistantPreview ? "completed" : "idle"
      return
    }

    // Calibration 2: if a child command (build/test/shell) is still running under
    // the external agent process and no new final reply arrived, extend running
    // past the 120s file-mtime window (up to 15 minutes).
    if (
      sourceState?.activeChildCommands &&
      sourceState.matchedNativeIds.includes(session.nativeId.toLowerCase()) &&
      prev?.status === "running" &&
      session.status !== "running" &&
      prev.lastAssistantAt === session.lastAssistantAt &&
      ageMs < 900_000
    ) {
      session.status = "running"
    }

    if (session.status === "running") {
      const existingTimer = this.settleTimers.get(session.id)
      if (existingTimer) {
        clearTimeout(existingTimer)
        this.settleTimers.delete(session.id)
      }
      return
    }
    if (
      session.status === "completed" &&
      prev?.status === "running" &&
      ageMs < SETTLING_WINDOW_MS
    ) {
      session.status = "running"
      this.scheduleSettleCheck(
        entry,
        Math.max(200, SETTLING_WINDOW_MS - ageMs + 50)
      )
    }
  }

  async ingestLifecycleEvent(input: ExternalLifecycleInput): Promise<{
    accepted: boolean
    sessionId: string
    status: SessionActivityStatus
  }> {
    this.gate.assertModuleEnabled()
    if (!this.gate.isSourceEnabled(input.source)) {
      throw new SessionServiceError(
        "source_disabled",
        `Source ${input.source} is disabled`,
        403
      )
    }
    if (input.cwd && this.gate.isPathExcluded(input.cwd)) {
      throw new SessionServiceError(
        "path_excluded",
        "Session path is excluded by policy",
        403
      )
    }
    const nativeId = input.nativeId.trim()
    const sessionId = nativeId.startsWith(`${input.source}:`)
      ? nativeId
      : `${input.source}:${nativeId}`
    const time = input.timestamp ? Date.parse(input.timestamp) : Date.now()
    if (!Number.isFinite(time) || time > Date.now() + 60_000)
      throw new SessionServiceError(
        "invalid_argument",
        "Invalid lifecycle timestamp",
        400
      )
    const nowIso = new Date(time).toISOString()
    const status: SessionActivityStatus =
      input.event === "turn.started" ||
      input.event === "tool.started" ||
      input.event === "tool.completed"
        ? "running"
        : input.event === "turn.failed"
          ? "error"
          : "completed"

    const prev = this.store.getSessionById(sessionId)
    let next: SessionRecord
    if (prev) {
      if (
        this.gate.isPathExcluded(prev.cwd) ||
        this.gate.isPathExcluded(prev.sourcePath)
      ) {
        throw new SessionServiceError(
          "path_excluded",
          "Session path is excluded by policy",
          403
        )
      }
      const last = Date.parse(prev.updatedAt)
      if (
        time < last ||
        (input.timestamp &&
          time === last &&
          (prev.status === status ||
            prev.status === "completed" ||
            prev.status === "error"))
      ) {
        return { accepted: false, sessionId, status: prev.status ?? "idle" }
      }
    }
    const cleanedPreview = input.preview
      ? extractReplyPreview(input.preview, 220)
      : ""
    if (prev) {
      next = {
        ...prev,
        status,
        updatedAt: nowIso,
        indexedAt: new Date().toISOString(),
        ...(cleanedPreview
          ? { lastAssistantPreview: cleanedPreview, lastAssistantAt: nowIso }
          : status === "completed" && !prev.lastAssistantAt
            ? { lastAssistantAt: nowIso }
            : {}),
      }
    } else {
      const { title, titleSafe } = sanitizeTitle(
        input.title || nativeId.slice(0, 8)
      )
      const cwd = input.cwd || ""
      next = {
        id: sessionId,
        source: input.source,
        nativeId,
        title,
        titleSafe,
        cwd,
        projectName: deriveProjectName(cwd),
        gitBranch: "",
        parentSessionId: "",
        startedAt: nowIso,
        updatedAt: nowIso,
        turnCount: 0,
        messageCount: 0,
        toolCallCount: 0,
        partialHistory: false,
        partialReason: "",
        contentRevision: sha256Short(`${sessionId}:${nowIso}`, 12),
        sourcePath: "",
        sourceVersion: `${input.protocol || "hook"}:${Date.now()}`,
        indexedAt: new Date().toISOString(),
        syncedLevel: 0,
        recentPreview: cleanedPreview,
        status,
        lastAssistantPreview: cleanedPreview,
        lastAssistantAt: cleanedPreview ? nowIso : "",
      }
    }

    const changed = this.store.upsertSessionL0(next)
    const existingTimer = this.settleTimers.get(sessionId)
    if (existingTimer) {
      clearTimeout(existingTimer)
      this.settleTimers.delete(sessionId)
    }

    this.authoritativeSignals.set(sessionId, {
      status,
      expiresAt: Date.now() + (status === "running" ? 60_000 : 15_000),
      ...(cleanedPreview ? { preview: cleanedPreview } : {}),
      updatedAt: nowIso,
    })

    if (changed || prev?.status !== next.status) {
      this.emitSessionDiff(prev, next, status === "completed")
    }
    return { accepted: true, sessionId, status }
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
        incomplete: Boolean(
          found.thinkingTruncated ||
          hitReloadCap ||
          bundle.session.partialHistory
        ),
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
