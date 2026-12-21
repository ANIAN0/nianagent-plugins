import { business } from "./business.mjs"
import { setTimeout as delay } from "node:timers/promises"
import { createBubbleScheduler } from "./bubble-scheduler.mjs"
import { monitorOperations } from "./contract.mjs"
import { createOverlayGateway } from "./overlay-gateway.mjs"

import { createClipboardProvider, createLocalSnippetProvider } from "./efficiency.mjs"

const SESSION_ID_RE = /^[a-zA-Z0-9:_-]{8,160}$/
const ALLOWED_SOURCES = new Set(["all", "moon", "codex", "antigravity"])
const ALLOWED_COPY_MODES = new Set(["id", "prompt"])

export async function activate(host) {
  let closed = false
  let activeSource = "all"
  let panelSessionsActive = false
  let eventsRequest
  let paused = true
  let sessionsEnabled = false
  let workbenchRunning = false
  let sseState = {
    connected: false,
    reason: "正在连接工作台事件流…",
    copyMode: "id",
    recentById: new Map(),
    lastPublishedKey: "",
  }
  let performanceActive = false
  let lastFrontendPerf = null
  let savingCopyMode = Promise.resolve()
  let library
  const efficiency = Object.fromEntries(["snippetList", "snippetSave", "snippetDelete"].map(name => [
    name, async input => {
      library ??= createLocalSnippetProvider(host).catch(() => {
        library = undefined
        throw new Error("常用文本库读取失败，请检查 efficiency-texts.json 后重试。原文件已保留。")
      })
      return (await library)[name](input)
    },
  ]))
  const gateway = await createOverlayGateway(host)
  const bubbles = createBubbleScheduler(host, gateway)
  const clipboard = createClipboardProvider(host, () => gateway.prefs().overlay.clipboardLimit)

  const stopBubbleHooks = [
    gateway.onActivity((value) => bubbles.setMoonActivity(value)),
    gateway.onRunFinished((event) => bubbles.onMoonRunFinished(event)),
    gateway.onPrefs(() => {
      clipboard.syncLimit()
      bubbles.syncPrefs()
    }),
    gateway.onAnchor(() => bubbles.syncAnchor()),
  ]

  const publishSessions = (payload) => {
    host.emit("recent-sessions", payload)
  }

  const normalizeRecentItem = (row) => {
    const sessionId = row?.session_id ?? row?.id
    if (typeof sessionId !== "string" || !SESSION_ID_RE.test(sessionId)) return null
    const nativeId = row?.nativeId ?? row?.short_id ?? sessionId.split(":").slice(1).join(":")
    return {
      sessionId,
      shortId: row?.short_id ?? String(nativeId).slice(0, 8),
      source: row?.source ?? "moon",
      title: row?.title || "未命名会话",
      project: row?.project ?? row?.projectName ?? "",
      updatedAt: row?.updated_at ?? row?.updatedAt ?? "",
    }
  }

  const emitRecentFromCache = (force = false) => {
    if (!panelSessionsActive || closed) return
    const normalized = ALLOWED_SOURCES.has(activeSource) ? activeSource : "all"
    if (!sseState.connected) {
      publishSessions({
        available: false,
        source: normalized,
        reason: sseState.reason || "工作台服务未运行",
      })
      sseState.lastPublishedKey = ""
      return
    }
    const items = [...sseState.recentById.values()]
      .filter((item) => normalized === "all" || item.source === normalized)
      .sort((a, b) => Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || ""))
      .slice(0, 8)
    const nextKey = JSON.stringify({ source: normalized, copyMode: sseState.copyMode, items })
    if (!force && nextKey === sseState.lastPublishedKey) return
    const changed = sseState.lastPublishedKey !== "" && nextKey !== sseState.lastPublishedKey
    sseState.lastPublishedKey = nextKey
    publishSessions({
      available: true,
      source: normalized,
      copyMode: sseState.copyMode,
      items,
      changed,
    })
  }

  async function workbenchRequest(path, signal) {
    const url = new URL(await host.workbenchSessionUrl(path))
    const grant = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    })
    const prefix = `moon_workbench_${url.port}=`
    const cookie = grant.headers.getSetCookie()
      .map((value) => value.split(";", 1)[0])
      .find((value) => value.startsWith(prefix) && value.length > prefix.length)
    await grant.body?.cancel()
    if (grant.status !== 307 || !cookie) {
      throw new Error(`无法建立工作台会话（HTTP ${grant.status}）。`)
    }
    url.searchParams.delete("moonWorkbenchSession")
    return { url, headers: { cookie } }
  }

  async function readWorkbenchJson(response) {
    const data = await response.json().catch(() => null)
    if (!response.ok)
      throw new Error(data?.error || `工作台请求失败（HTTP ${response.status}）。`)
    if (!data || typeof data !== "object")
      throw new Error("工作台响应格式无效。")
    return data
  }

  const watchSessionEvents = async (signal) => {
    let backoffMs = 2500
    while (!signal.aborted && !closed) {
      const connection = new AbortController()
      let timer
      function heartbeat() {
        clearTimeout(timer)
        timer = setTimeout(() => connection.abort(new Error("工作台会话连接超时。")), 45000)
      }
      try {
        heartbeat()
        const lifetime = AbortSignal.any([signal, connection.signal])
        const { url, headers } = await workbenchRequest("/api/sessions/events", lifetime)
        const res = await fetch(url, {
          headers: { ...headers, accept: "text/event-stream" },
          signal: lifetime,
          redirect: "error",
        })
        if (!res.ok || !res.body) {
          throw new Error(`工作台事件流连接失败（HTTP ${res.status}）。`)
        }
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ""
        let currentEvent = "message"
        let dataLines = []
        const dispatchFrame = () => {
          if (!dataLines.length) {
            currentEvent = "message"
            return
          }
          const raw = dataLines.join("\n")
          const eventName = currentEvent
          currentEvent = "message"
          dataLines = []
          try {
            const payload = JSON.parse(raw)
            if (eventName === "copy-mode" && ALLOWED_COPY_MODES.has(payload?.copyMode)) {
              sseState.copyMode = payload.copyMode
              emitRecentFromCache()
            } else if (eventName === "snapshot") {
              sseState.connected = true
              sseState.reason = ""
              sseState.copyMode = payload?.copyMode === "prompt" ? "prompt" : "id"
              sseState.recentById.clear()
              if (Array.isArray(payload?.recent)) {
                for (const row of payload.recent) {
                  const item = normalizeRecentItem(row)
                  if (item) sseState.recentById.set(item.sessionId, item)
                }
              }
              bubbles.setExternalSnapshot(payload?.running)
              emitRecentFromCache(true)
            } else if (
              eventName === "session.created" ||
              eventName === "session.status_changed" ||
              eventName === "session.reply_completed"
            ) {
              const item = normalizeRecentItem(payload?.session)
              if (item) {
                sseState.recentById.set(item.sessionId, item)
                const sameSource = [...sseState.recentById.values()]
                  .filter(row => row.source === item.source)
                  .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
                for (const older of sameSource.slice(8)) sseState.recentById.delete(older.sessionId)
                emitRecentFromCache()
              }
              bubbles.onExternalEvent(eventName, payload)
            } else if (eventName === "policy.changed") {
              sseState.connected = false
              sseState.reason = "正在更新最近会话…"
              emitRecentFromCache(true)
            }
          } catch {
            // ignore malformed SSE JSON frame
          }
        }
        while (!signal.aborted && !closed) {
          const { done, value } = await reader.read()
          if (signal.aborted || closed) return
          if (done) break
          heartbeat()
          buffer += decoder.decode(value, { stream: true })
          let idx
          while ((idx = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, idx).replace(/\r$/, "")
            buffer = buffer.slice(idx + 1)
            if (!line) {
              dispatchFrame()
            } else if (line.startsWith(":")) {
              backoffMs = 2500
            } else if (line.startsWith("event:")) {
              currentEvent = line.slice(6).trim() || "message"
            } else if (line.startsWith("data:")) {
              dataLines.push(line.slice(5).trimStart())
            }
          }
        }
        throw new Error("工作台事件流已断开，正在重连…")
      } catch (error) {
        if (signal.aborted || closed) return
        sseState.connected = false
        sseState.reason = error?.message || "工作台服务未运行"
        sseState.recentById.clear()
        emitRecentFromCache(true)
        bubbles.setExternalSnapshot([])
      } finally {
        clearTimeout(timer)
        connection.abort()
      }
      if (!workbenchRunning) return
      await delay(backoffMs, undefined, { signal }).catch(() => {})
      backoffMs = Math.min(60000, backoffMs * 2)
    }
  }

  const startEventsWatch = (probe = false) => {
    eventsRequest?.abort()
    eventsRequest = undefined
    sseState.connected = false
    sseState.recentById.clear()
    bubbles.setExternalSnapshot([])
    sseState.reason = !sessionsEnabled ? "请启用会话工作台。"
      : workbenchRunning ? "正在连接工作台事件流…" : "工作台尚未运行，请打开会话工作台。"
    emitRecentFromCache(true)
    if (paused || closed || !sessionsEnabled || (!workbenchRunning && !probe)) return
    eventsRequest = new AbortController()
    void watchSessionEvents(eventsRequest.signal)
  }

  const handleSetCopyMode = async (mode) => {
    if (!ALLOWED_COPY_MODES.has(mode)) return
    try {
      host.scope.signal.throwIfAborted()
      const { url, headers } = await workbenchRequest("/api/sessions/config", host.scope.signal)
      const response = await fetch(url, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ overlayCopyMode: mode }),
        signal: AbortSignal.any([host.scope.signal, AbortSignal.timeout(2000)]),
        redirect: "error",
      })
      const data = await readWorkbenchJson(response)
      if (data.config?.overlayCopyMode !== mode) {
        throw new Error(data.error || "复制模式未保存")
      }
      sseState.copyMode = data.config.overlayCopyMode
      emitRecentFromCache()
      host.emit("copy-mode", { copyMode: data.config.overlayCopyMode })
    } catch {
      host.emit("copy-mode", { error: "复制模式保存失败" })
    }
  }

  let lastIssue
  const reportFailure = error => {
    const message = error?.message || "浮窗操作失败，请重试。"
    if(lastIssue?.message===message && Date.now()-lastIssue.at<4000) return
    lastIssue={message,at:Date.now()}
    host.emit("action-error", { error: message })
    if (!panelSessionsActive) host.emit("desktop.error", message)
  }

  const handleOpenSession = async (sessionId, bubbleId) => {
    try {
      if (typeof sessionId !== "string" || !SESSION_ID_RE.test(sessionId))
        throw new Error("会话标识无效。")
      await host.overlayPanel("session.open", { id: sessionId })
      if (bubbleId) bubbles.dismiss(bubbleId)
    } catch (error) {
      reportFailure(error)
    }
  }

  const stopActions = host.onOverlayAction(async (msg) => {
    if (closed) return
    if (msg.operation === "$workbenchModules") {
      const enabled = Array.isArray(msg.modules) && msg.modules.includes("sessions")
      if (enabled !== sessionsEnabled || workbenchRunning !== msg.running) {
        sessionsEnabled = enabled
        workbenchRunning = msg.running === true
        if (!paused) startEventsWatch()
      }
      return
    }
    if (paused) return
    if (msg.operation === "$petOverlayClipboard") {
      clipboard.capture(msg.text)
      return
    }
    if (msg.operation === "$petOverlayTyping") {
      if (msg.visible) bubbles.setTyping(msg.revision, Boolean(msg.committed))
      else bubbles.dismiss("typing")
      return
    }
    if (msg.action === "bubbleClickProject") {
      void host.overlayPanel?.("main.open", {
        route: "project",
        projectId: typeof msg.projectId === "string" ? msg.projectId : undefined,
        cwd: typeof msg.cwd === "string" ? msg.cwd : undefined,
      }).catch(reportFailure)
      return
    }
    if (msg.action === "bubbleClickSession") {
      void handleOpenSession(msg.sessionId, msg.id)
      return
    }
    if (msg.action === "bubbleDismiss") {
      bubbles.dismiss(typeof msg.id === "string" ? msg.id : undefined)
      return
    }
    if (msg.action === "pet.panel" || msg.action === "pet.shape") {
      void gateway.hotkey(msg.action).catch(reportFailure)
      return
    }
    if (msg.action === "panelShown" || msg.action === "panelHidden") {
      gateway.panelVisibility(msg.action === "panelShown")
    }
    if (msg.action === "panelHidden" || msg.action === "stopSessions") {
      panelSessionsActive = false
    }
    if (msg.action === "panelHidden" || msg.action === "stopPerfSample") {
      performanceActive = false
      lastFrontendPerf = null
      host.emit("sample-stop", null)
    } else if (msg.action === "refreshSessions") {
      activeSource =
        typeof msg.source === "string" && ALLOWED_SOURCES.has(msg.source)
          ? msg.source
          : activeSource
      panelSessionsActive = true
      if (sessionsEnabled && !sseState.connected) startEventsWatch(true)
      else emitRecentFromCache(true)
      // A newly attached overlay may have missed the last change-only event.
      const currentActivity = await host.agentActivitySummary?.().catch(reportFailure)
      if (currentActivity)
        host.emit("agent-state", { ...currentActivity, snapshot: true })
    } else if (msg.action === "setCopyMode") {
      savingCopyMode = savingCopyMode.then(() =>
        handleSetCopyMode(msg.copyMode)
      )
    } else if (msg.action === "requestPerfSample") {
      performanceActive = true
      if (lastFrontendPerf) host.emit("frontend-perf", lastFrontendPerf)
      host.emit("sample", { generation: host.generation })
    } else if (msg.action === "openSession") {
      void handleOpenSession(msg.sessionId)
    }
  })

  host.scope.onDispose(stopActions)
  try {
    await gateway.start()
    paused = false
    bubbles.setMoonActivity(gateway.activity())
    startEventsWatch()
  } catch (error) {
    stopActions()
    for (const stop of stopBubbleHooks) stop?.()
    bubbles.close()
    await gateway.stop().catch(() => {})
    throw error
  }

  const operation = (execute) => ({ ...monitorOperations.frontend, execute })
  return business.bind({
    status: () => (closed ? "浮窗已关闭" : gateway.status()),
    operations: {
      ...Object.fromEntries(Object.entries({ ...efficiency, ...clipboard.operations }).map(([name, execute]) =>
        [name, { ...monitorOperations[name], execute }])),
      characterList: { ...monitorOperations.characterList, execute: gateway.listCharacters },
      characterMedia: { ...monitorOperations.characterMedia, execute: gateway.media },
      characterSave: { ...monitorOperations.characterSave, execute: gateway.saveCharacter },
      characterUploadAsset: { ...monitorOperations.characterUploadAsset, execute: gateway.uploadAsset },
      characterApply: { ...monitorOperations.characterApply, execute: gateway.apply },
      prefsGet: { ...monitorOperations.prefsGet, execute: async () => gateway.prefs() },
      prefsPatch: { ...monitorOperations.prefsPatch, execute: gateway.patch },
      prefsMigrate: { ...monitorOperations.prefsMigrate, execute: gateway.migrate },
      frontend: operation(async ({ fps, heap, resources }) => {
        if (closed) throw new Error("浮窗已退出。")
        if (!performanceActive) return { value: false }
        lastFrontendPerf = { fps, heap, resources }
        host.emit("frontend-perf", lastFrontendPerf)
        return { value: true }
      }),
    },
    quiesce: async () => {
      paused = true
      performanceActive = false
      lastFrontendPerf = null
      panelSessionsActive = false
      sseState.connected = false
      eventsRequest?.abort()
      eventsRequest = undefined
      bubbles.pause()
      host.emit("sample-stop", null)
      await gateway.stop()
    },
    resume: async () => {
      await gateway.start()
      paused = false
      bubbles.resume()
      startEventsWatch()
    },
    close: async () => {
      closed = true
      stopActions()
      for (const stop of stopBubbleHooks) stop?.()
      panelSessionsActive = false
      eventsRequest?.abort()
      bubbles.close()
      host.emit("sample-stop", null)
      await gateway.stop()
    },
  })
}
