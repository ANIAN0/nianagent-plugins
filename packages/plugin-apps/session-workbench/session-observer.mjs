// @ts-check
import { setTimeout as delay } from "node:timers/promises"
import { redactSensitive } from "@moon/plugin-app-kit/redact.mjs"

const SESSION_ID_RE = /^[a-zA-Z0-9:_-]{8,160}$/
const ALLOWED_COPY_MODES = new Set(["id", "prompt"])
const SUPPORTED_TOPICS = new Set(["sessions.recent"])

function normalizeRecentItem(row) {
  const sessionId = row?.session_id ?? row?.id
  if (typeof sessionId !== "string" || !SESSION_ID_RE.test(sessionId)) return null
  const nativeId =
    row?.nativeId ?? row?.short_id ?? sessionId.split(":").slice(1).join(":")
  return {
    sessionId,
    shortId: row?.short_id ?? String(nativeId).slice(0, 8),
    source: row?.source ?? "moon",
    title: row?.title || "未命名会话",
    project: row?.project ?? row?.projectName ?? "",
    updatedAt: row?.updated_at ?? row?.updatedAt ?? "",
  }
}

export function createSessionObserver(supervisor, isDisposed) {
  const activeControllers = new Set()

  async function runRecentStream(signal, emit) {
    let backoffMs = 2000
    while (!signal.aborted && !isDisposed()) {
      const running = await supervisor.isRunning().catch(() => false)
      if (signal.aborted || isDisposed()) return
      if (!running) {
        emit({
          type: "status",
          available: false,
          reason: "工作台尚未运行，请打开会话工作台。",
        })
        await delay(backoffMs, undefined, { signal }).catch(() => {})
        backoffMs = Math.min(15000, backoffMs * 2)
        continue
      }

      const connection = new AbortController()
      let heartbeatTimer
      const resetHeartbeat = () => {
        clearTimeout(heartbeatTimer)
        heartbeatTimer = setTimeout(
          () => connection.abort(new Error("工作台会话事件流超时。")),
          45000
        )
      }

      try {
        resetHeartbeat()
        const lifetime = AbortSignal.any([signal, connection.signal])
        const response = await fetch(
          `${supervisor.baseUrl()}/api/sessions/events`,
          {
            headers: {
              ...supervisor.requestHeaders?.(),
              accept: "text/event-stream",
            },
            signal: lifetime,
            redirect: "error",
          }
        )
        if (!response.ok || !response.body) {
          throw new Error(`工作台事件流连接失败（HTTP ${response.status}）。`)
        }
        const reader = response.body.getReader()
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
            if (
              eventName === "copy-mode" &&
              ALLOWED_COPY_MODES.has(payload?.copyMode)
            ) {
              emit({ type: "copy-mode", copyMode: payload.copyMode })
            } else if (eventName === "snapshot") {
              backoffMs = 2000
              const recent = Array.isArray(payload?.recent)
                ? payload.recent.map(normalizeRecentItem).filter(Boolean)
                : []
              emit({
                type: "snapshot",
                copyMode: payload?.copyMode === "prompt" ? "prompt" : "id",
                recent,
                running: Array.isArray(payload?.running) ? payload.running : [],
              })
            } else if (
              eventName === "session.created" ||
              eventName === "session.status_changed" ||
              eventName === "session.reply_completed"
            ) {
              emit({
                type: eventName,
                session: normalizeRecentItem(payload?.session),
                payload,
              })
            } else if (eventName === "policy.changed") {
              emit({
                type: "policy.changed",
                reason: "正在更新最近会话…",
              })
            }
          } catch {
            // Ignore malformed SSE JSON frames.
          }
        }

        while (!signal.aborted && !isDisposed()) {
          const { done, value } = await reader.read()
          if (signal.aborted || isDisposed()) return
          if (done) break
          resetHeartbeat()
          buffer += decoder.decode(value, { stream: true })
          let idx
          while ((idx = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, idx).replace(/\r$/, "")
            buffer = buffer.slice(idx + 1)
            if (!line) {
              dispatchFrame()
            } else if (line.startsWith(":")) {
              backoffMs = 2000
            } else if (line.startsWith("event:")) {
              currentEvent = line.slice(6).trim() || "message"
            } else if (line.startsWith("data:")) {
              dataLines.push(line.slice(5).trimStart())
            }
          }
        }
        throw new Error("工作台事件流已断开，正在重连…")
      } catch (error) {
        if (signal.aborted || isDisposed()) return
        emit({
          type: "status",
          available: false,
          reason: redactSensitive(
            error instanceof Error ? error.message : "工作台服务未运行"
          ),
        })
      } finally {
        clearTimeout(heartbeatTimer)
        connection.abort()
      }

      await delay(backoffMs, undefined, { signal }).catch(() => {})
      backoffMs = Math.min(30000, backoffMs * 2)
    }
  }

  function observe(topic, _params, { signal, emit }) {
    if (!SUPPORTED_TOPICS.has(topic)) {
      throw new Error(`会话工作台不支持观察主题：${String(topic)}。`)
    }
    if (isDisposed()) {
      throw new Error("会话工作台已停止。")
    }
    const controller = new AbortController()
    activeControllers.add(controller)
    const onAbort = () => controller.abort()
    signal?.addEventListener("abort", onAbort, { once: true })

    void runRecentStream(controller.signal, emit).finally(() => {
      activeControllers.delete(controller)
      signal?.removeEventListener("abort", onAbort)
    })

    return () => {
      activeControllers.delete(controller)
      signal?.removeEventListener("abort", onAbort)
      controller.abort()
    }
  }

  function stopAll() {
    for (const controller of activeControllers) controller.abort()
    activeControllers.clear()
  }

  return {
    observe,
    stopAll,
  }
}
