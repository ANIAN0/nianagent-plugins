import { spawn } from "node:child_process"
import { setTimeout as delay } from "node:timers/promises"
import { monitorOperations } from "./contract.mjs"
import { createOverlayGateway } from "./overlay-gateway.mjs"

import { createClipboardProvider, createLocalSnippetProvider } from "./efficiency.mjs"

const SESSION_ID_RE = /^[a-zA-Z0-9:_-]{8,160}$/
const ALLOWED_SOURCES = new Set(["all", "moon", "codex", "antigravity"])
const ALLOWED_COPY_MODES = new Set(["id", "prompt"])

export async function activate(host) {
  let closed = false
  let activeSource = "all"
  let recentRequest
  let performanceActive = false
  let lastFrontendPerf = null
  let savingCopyMode = Promise.resolve()
  const efficiency = await createLocalSnippetProvider(host)
  const gateway = await createOverlayGateway(host)
  const clipboard = createClipboardProvider(host, () => gateway.prefs().overlay.clipboardLimit)

  const publishSessions = (payload) => {
    host.emit("recent-sessions", payload)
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

  const watchRecent = async (source, signal) => {
    const normalized = ALLOWED_SOURCES.has(source) ? source : "all"
    const params = new URLSearchParams({ limit: "8" })
    if (normalized !== "all") params.set("source", normalized)
    let previousSnapshot
    let firstCycle = true

    while (!signal.aborted && !closed) {
      try {
        const { url, headers } = await workbenchRequest(
          `/api/sessions/recent?${params}`, signal
        )
        const res = await fetch(url, {
          headers,
          signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
          redirect: "error",
        })
        const data = await readWorkbenchJson(res)
        if (!Array.isArray(data.items))
          throw new Error("最近会话响应格式无效。")
        const items = data.items.map((row) => {
          if (
            typeof row?.session_id !== "string" ||
            !SESSION_ID_RE.test(row.session_id)
          )
            throw new Error("最近会话缺少有效的规范 ID。")
          return {
            sessionId: row.session_id,
            shortId: row.short_id,
            source: row.source,
            title: row.title,
            project: row.project,
            updatedAt: row.updated_at,
          }
        })
        signal.throwIfAborted()
        const snapshot = JSON.stringify({
          copyMode: data.copyMode,
          items: data.items,
        })
        if (snapshot !== previousSnapshot) {
          publishSessions({
            available: true,
            source: normalized,
            copyMode: data.copyMode,
            items,
            changed: !firstCycle && previousSnapshot !== undefined,
          })
          previousSnapshot = snapshot
          firstCycle = false
        }
        const waitUrl = new URL(url)
        waitUrl.searchParams.set(
          "afterPolicyVersion",
          String(data.policyVersion)
        )
        const change = await fetch(waitUrl, {
          headers,
          signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
          redirect: "error",
        })
        const policyChange = await readWorkbenchJson(change)
        signal.throwIfAborted()
        if (policyChange.changed) {
          previousSnapshot = undefined
          publishSessions({
            available: false,
            source: normalized,
            reason: "正在更新最近会话…",
          })
        }
      } catch (error) {
        if (signal.aborted || closed) return
        previousSnapshot = undefined
        publishSessions({
          available: false,
          source: normalized,
          reason: error?.message || "工作台服务未运行",
        })
        await delay(2000, undefined, { signal }).catch(() => {})
      }
    }
  }

  const startRecentWatch = (source) => {
    activeSource = ALLOWED_SOURCES.has(source) ? source : "all"
    recentRequest?.abort()
    recentRequest = new AbortController()
    void watchRecent(activeSource, recentRequest.signal)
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
      host.emit("copy-mode", { copyMode: data.config.overlayCopyMode })
    } catch {
      host.emit("copy-mode", { error: "复制模式保存失败" })
    }
  }

  const handleOpenSession = async (sessionId) => {
    if (typeof sessionId !== "string" || !SESSION_ID_RE.test(sessionId)) return
    try {
      const targetUrl = await host.workbenchSessionUrl(
        `/sessions/${encodeURIComponent(sessionId)}`
      )
      const opener =
        process.platform === "win32"
          ? spawn("cmd.exe", ["/c", "start", "", targetUrl], {
              detached: true,
              stdio: "ignore",
              windowsHide: true,
            })
          : spawn(
              process.platform === "darwin" ? "open" : "xdg-open",
              [targetUrl],
              { detached: true, stdio: "ignore" }
            )
      opener.once("error", () =>
        host.emit("action-error", { error: "无法打开会话，请检查默认浏览器。" })
      )
      opener.unref()
    } catch {
      host.emit("action-error", { error: "当前工作台不可用，无法打开会话。" })
    }
  }

  const stopActions = host.onOverlayAction(async (msg) => {
    if (closed) return
    if (msg.operation === "$petOverlayClipboard") {
      clipboard.capture(msg.text)
      return
    }
    if (msg.action === "pet.panel" || msg.action === "pet.shape") {
      gateway.hotkey(msg.action)
      return
    }
    if (msg.action === "panelShown" || msg.action === "panelHidden") {
      gateway.panelVisibility(msg.action === "panelShown")
    }
    if (msg.action === "panelHidden" || msg.action === "stopSessions") {
      recentRequest?.abort()
      recentRequest = undefined
    }
    if (msg.action === "panelHidden" || msg.action === "stopPerfSample") {
      performanceActive = false
      lastFrontendPerf = null
      host.emit("sample-stop", null)
    } else if (msg.action === "refreshSessions") {
      const nextSource =
        typeof msg.source === "string" && ALLOWED_SOURCES.has(msg.source)
          ? msg.source
          : activeSource
      startRecentWatch(nextSource)
      // A newly attached overlay may have missed the last change-only event.
      const currentActivity = await host.agentActivitySummary?.()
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
  } catch (error) {
    stopActions()
    await gateway.stop().catch(() => {})
    throw error
  }

  const releaseKeepAlive = host.keepAlive?.()
  const operation = (execute) => ({ ...monitorOperations.frontend, execute })
  return {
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
      performanceActive = false
      lastFrontendPerf = null
      recentRequest?.abort()
      recentRequest = undefined
      host.emit("sample-stop", null)
      await gateway.stop()
    },
    resume: gateway.start,
    close: async () => {
      releaseKeepAlive?.()
      closed = true
      stopActions()
      recentRequest?.abort()
      host.emit("sample-stop", null)
      await gateway.stop()
    },
  }
}
