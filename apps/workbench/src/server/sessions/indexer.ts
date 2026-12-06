import { watch, type FSWatcher } from "node:fs"
import { stat } from "node:fs/promises"
import { join } from "node:path"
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
import { SessionRecord, SessionServiceError, SessionSource, SyncLevel } from "./types"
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
  private started = false

  constructor(options: SessionIndexerOptions) {
    this.store = options.store
    this.gate = options.gate
    this.moonConversationsDir = options.moonConversationsDir
  }

  get scanning() { return this.fullScanPromise !== null }

  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    await this.gate.load()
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
    this.started = false
  }

  private setupWatchers(): void {
    const roots = [
      this.moonConversationsDir,
      join(getCodexHome(), "sessions"),
      join(getAntigravityHome(), "brain"),
    ]
    for (const dir of roots) {
      try {
        const watcher = watch(dir, { recursive: true }, () => {
          if (!this.gate.isModuleEnabled()) return
          if (this.debounceTimer) clearTimeout(this.debounceTimer)
          this.debounceTimer = setTimeout(() => {
            void this.triggerFullScan().catch(() => {})
          }, 400)
          this.debounceTimer.unref?.()
        })
        watcher.on("error", () => {})
        this.watchers.push(watcher)
      } catch {
        // Directory may not exist yet; 60s poll + on-demand probe will cover it
      }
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
    targetLevel: SyncLevel = 0
  ): Promise<void> {
    const id = entry.item.id
    const key = `${id}:L${targetLevel}`
    const existing = this.inFlightById.get(key)
    if (existing) return existing

    const task = (async () => {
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
          this.store.upsertSessionL0(session)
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
        this.store.upsertSessionBundle(bundle, targetLevel)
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
        if (st.size <= SYNC_REFRESH_MAX_BYTES || currentLevel < minLevel) {
          const disc = await this.discoverSource(session.source)
          const match = disc.items.find((e) => e.item.id === session.id)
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
          void this.discoverSource(session.source)
            .then((disc) => {
              const match = disc.items.find((e) => e.item.id === session.id)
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
