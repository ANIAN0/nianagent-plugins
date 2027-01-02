import { setTimeout as delay } from "node:timers/promises"

const SESSION_ID_RE = /^[a-zA-Z0-9:_-]{8,160}$/
const ALLOWED_SOURCES = new Set(["all", "moon", "codex", "antigravity"])
const ALLOWED_COPY_MODES = new Set(["id", "prompt"])

function normalizeRecentItem(row) {
  const sessionId = row?.sessionId ?? row?.session_id ?? row?.id
  if (typeof sessionId !== "string" || !SESSION_ID_RE.test(sessionId)) return null
  const nativeId =
    row?.nativeId ?? row?.shortId ?? row?.short_id ?? sessionId.split(":").slice(1).join(":")
  return {
    sessionId,
    shortId: row?.shortId ?? row?.short_id ?? String(nativeId).slice(0, 8),
    source: row?.source ?? "moon",
    title: row?.title || "未命名会话",
    project: row?.project ?? row?.projectName ?? "",
    updatedAt: row?.updatedAt ?? row?.updated_at ?? "",
  }
}

export function createRecentSessionsDomain({ host, bubbles, reportFailure, isClosed }) {
  let activeSource = "all"
  let panelActive = false
  let paused = true
  let sessionsEnabled = false
  let workbenchRunning = false
  let observeLoop
  let savingCopyMode = Promise.resolve()

  const state = {
    connected: false,
    reason: "正在连接会话观察流…",
    copyMode: "id",
    recentById: new Map(),
    lastPublishedKey: "",
  }

  const publish = (payload) => host.emit("recent-sessions", payload)

  const emitFromCache = (force = false) => {
    if (!panelActive || isClosed()) return
    const normalized = ALLOWED_SOURCES.has(activeSource) ? activeSource : "all"
    if (!state.connected) {
      publish({
        available: false,
        source: normalized,
        reason: state.reason || "工作台服务未运行",
      })
      state.lastPublishedKey = ""
      return
    }
    const items = [...state.recentById.values()]
      .filter((item) => normalized === "all" || item.source === normalized)
      .sort((a, b) => Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || ""))
      .slice(0, 8)
    const nextKey = JSON.stringify({
      source: normalized,
      copyMode: state.copyMode,
      items,
    })
    if (!force && nextKey === state.lastPublishedKey) return
    const changed =
      state.lastPublishedKey !== "" && nextKey !== state.lastPublishedKey
    state.lastPublishedKey = nextKey
    publish({
      available: true,
      source: normalized,
      copyMode: state.copyMode,
      items,
      changed,
    })
  }

  const handleObserveEvent = (event) => {
    if (!event || typeof event !== "object") return
    if (event.type === "copy-mode" && ALLOWED_COPY_MODES.has(event.copyMode)) {
      state.copyMode = event.copyMode
      emitFromCache()
      return
    }
    if (event.type === "snapshot") {
      state.connected = true
      state.reason = ""
      state.copyMode = event.copyMode === "prompt" ? "prompt" : "id"
      state.recentById.clear()
      if (Array.isArray(event.recent)) {
        for (const row of event.recent) {
          const item = normalizeRecentItem(row)
          if (item) state.recentById.set(item.sessionId, item)
        }
      }
      bubbles.setExternalSnapshot(event.running)
      emitFromCache(true)
      return
    }
    if (
      event.type === "session.created" ||
      event.type === "session.status_changed" ||
      event.type === "session.reply_completed"
    ) {
      const item = normalizeRecentItem(event.session ?? event.payload?.session)
      if (item) {
        state.recentById.set(item.sessionId, item)
        const sameSource = [...state.recentById.values()]
          .filter((row) => row.source === item.source)
          .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        for (const older of sameSource.slice(8)) {
          state.recentById.delete(older.sessionId)
        }
        emitFromCache()
      }
      bubbles.onExternalEvent(event.type, event.payload ?? event)
      return
    }
    if (event.type === "policy.changed") {
      state.connected = false
      state.reason = event.reason || "正在更新最近会话…"
      emitFromCache(true)
      return
    }
    if (event.type === "status" || event.type === "closed") {
      state.connected = false
      state.reason = event.reason || "会话观察连接已断开"
      state.recentById.clear()
      bubbles.setExternalSnapshot([])
      emitFromCache(true)
    }
  }

  const runObserveLoop = async (signal) => {
    let backoffMs = 2000
    while (!signal.aborted && !isClosed()) {
      if (typeof host.observe !== "function") {
        state.connected = false
        state.reason = "宿主未提供会话观察能力。"
        emitFromCache(true)
        return
      }
      let closedResolve
      const closedPromise = new Promise((resolve) => {
        closedResolve = resolve
      })
      const subController = new AbortController()
      const onOuterAbort = () => subController.abort()
      signal.addEventListener("abort", onOuterAbort, { once: true })
      let subscription
      try {
        subscription = await host.observe(
          "sessions.recent",
          {},
          {
            signal: subController.signal,
            onChange: (event) => {
              if (event?.type === "snapshot") backoffMs = 2000
              handleObserveEvent(event)
              if (event?.type === "closed") closedResolve()
            },
          }
        )
        await Promise.race([
          closedPromise,
          new Promise((resolve) => {
            if (signal.aborted) resolve()
            else signal.addEventListener("abort", resolve, { once: true })
          }),
        ])
      } catch (error) {
        if (signal.aborted || isClosed()) return
        state.connected = false
        state.reason = error?.message || "会话观察连接失败"
        state.recentById.clear()
        bubbles.setExternalSnapshot([])
        emitFromCache(true)
      } finally {
        signal.removeEventListener("abort", onOuterAbort)
        subController.abort()
        await Promise.resolve(subscription?.close?.()).catch(() => {})
      }
      if (signal.aborted || isClosed() || !workbenchRunning) return
      await delay(backoffMs, undefined, { signal }).catch(() => {})
      backoffMs = Math.min(30000, backoffMs * 2)
    }
  }

  const startWatch = (probe = false) => {
    observeLoop?.abort()
    observeLoop = undefined
    state.connected = false
    state.recentById.clear()
    bubbles.setExternalSnapshot([])
    state.reason = !sessionsEnabled
      ? "请启用会话工作台。"
      : workbenchRunning
        ? "正在连接会话观察流…"
        : "工作台尚未运行，请打开会话工作台。"
    emitFromCache(true)
    if (paused || isClosed() || !sessionsEnabled || (!workbenchRunning && !probe)) {
      return
    }
    observeLoop = new AbortController()
    void runObserveLoop(observeLoop.signal)
  }

  const saveCopyMode = async (mode) => {
    if (!ALLOWED_COPY_MODES.has(mode)) return
    try {
      host.scope.signal.throwIfAborted()
      if (typeof host.intents?.dispatch !== "function") {
        throw new Error("宿主未提供能力意图路由。")
      }
      const reply = await host.intents.dispatch(
        {
          capability: "sessions.observe",
          action: "setOverlayCopyMode",
          payload: { overlayCopyMode: mode },
        },
        AbortSignal.any([host.scope.signal, AbortSignal.timeout(3000)])
      )
      const savedMode =
        reply?.data?.value?.config?.overlayCopyMode ??
        reply?.data?.config?.overlayCopyMode
      if (!reply?.ok || savedMode !== mode) {
        throw new Error(reply?.message || "复制模式未保存")
      }
      state.copyMode = savedMode
      emitFromCache()
      host.emit("copy-mode", { copyMode: savedMode })
    } catch {
      host.emit("copy-mode", { error: "复制模式保存失败" })
    }
  }

  const openSession = async (sessionId, bubbleId) => {
    try {
      if (typeof sessionId !== "string" || !SESSION_ID_RE.test(sessionId)) {
        throw new Error("会话标识无效。")
      }
      await host.overlayPanel("page.open", {
        capability: "sessions.observe",
        pageId: "workbench",
        context: { sessionId },
      })
      if (bubbleId) bubbles.dismiss(bubbleId)
    } catch (error) {
      reportFailure(error)
    }
  }

  return {
    isPanelActive: () => panelActive,
    syncWorkbenchModules(modules, running) {
      const enabled = Array.isArray(modules) && modules.includes("sessions")
      const nextRunning = running === true
      if (enabled !== sessionsEnabled || workbenchRunning !== nextRunning) {
        sessionsEnabled = enabled
        workbenchRunning = nextRunning
        if (!paused) startWatch()
      }
    },
    async refresh(source) {
      activeSource =
        typeof source === "string" && ALLOWED_SOURCES.has(source)
          ? source
          : activeSource
      panelActive = true
      if (sessionsEnabled && !state.connected) startWatch(true)
      else emitFromCache(true)
      const currentActivity = await host
        .agentActivitySummary?.()
        .catch(reportFailure)
      if (currentActivity) {
        host.emit("agent-state", { ...currentActivity, snapshot: true })
      }
    },
    hidePanel() {
      // 面板隐藏后，桌面气泡仍需订阅外部 Agent 会话的运行和完成事件。
      panelActive = false
    },
    setCopyMode(mode) {
      savingCopyMode = savingCopyMode.then(() => saveCopyMode(mode))
    },
    openSession,
    start() {
      paused = false
      startWatch()
    },
    pause() {
      paused = true
      panelActive = false
      state.connected = false
      observeLoop?.abort()
      observeLoop = undefined
    },
    resume() {
      paused = false
      startWatch()
    },
    close() {
      paused = true
      panelActive = false
      state.connected = false
      observeLoop?.abort()
      observeLoop = undefined
    },
  }
}
