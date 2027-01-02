import { business } from "./business.mjs"
import { createBubbleScheduler } from "./bubble-scheduler.mjs"
import { monitorOperations } from "./contract.mjs"
import { createOverlayGateway } from "./overlay-gateway.mjs"
import { createCharacterOperations } from "./domains/character-controller.mjs"
import { createEfficiencyDomain } from "./domains/efficiency-controller.mjs"
import { createPerformanceMonitorDomain } from "./domains/performance-monitor.mjs"
import { createRecentSessionsDomain } from "./domains/recent-sessions.mjs"

export async function activate(host) {
  let closed = false
  let paused = true
  let lastIssue

  const gateway = await createOverlayGateway(host)
  const bubbles = createBubbleScheduler(host, gateway)
  const efficiency = createEfficiencyDomain({
    host,
    getClipboardLimit: () => gateway.prefs().overlay.clipboardLimit,
  })
  const performance = createPerformanceMonitorDomain({
    host,
    isClosed: () => closed,
  })

  let sessions
  const reportFailure = (error) => {
    const message = error?.message || "浮窗操作失败，请重试。"
    if (lastIssue?.message === message && Date.now() - lastIssue.at < 4000) return
    lastIssue = { message, at: Date.now() }
    host.emit("action-error", { error: message })
    if (!sessions?.isPanelActive()) host.emit("desktop.error", message)
  }

  sessions = createRecentSessionsDomain({
    host,
    bubbles,
    reportFailure,
    isClosed: () => closed,
  })

  const stopBubbleHooks = [
    gateway.onActivity((value) => bubbles.setMoonActivity(value)),
    gateway.onRunFinished((event) => bubbles.onMoonRunFinished(event)),
    gateway.onPrefs(() => {
      efficiency.syncLimit()
      bubbles.syncPrefs()
    }),
    gateway.onAnchor(() => bubbles.syncAnchor()),
  ]

  const stopActions = host.onOverlayAction(async (msg) => {
    if (closed) return
    if (msg.operation === "$workbenchModules") {
      sessions.syncWorkbenchModules(msg.modules, msg.running)
      return
    }
    if (paused) return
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
      void sessions.openSession(msg.sessionId, msg.id)
      return
    }
    if (msg.action === "bubbleDismiss") {
      bubbles.dismiss(typeof msg.id === "string" ? msg.id : undefined)
      return
    }
    if (msg.action === "panelShown" || msg.action === "panelHidden") {
      gateway.panelVisibility(msg.action === "panelShown")
    }
    if (msg.action === "panelHidden" || msg.action === "stopSessions") {
      sessions.hidePanel()
    }
    if (msg.action === "panelHidden" || msg.action === "stopPerfSample") {
      performance.stop()
    } else if (msg.action === "refreshSessions") {
      await sessions.refresh(msg.source)
    } else if (msg.action === "setCopyMode") {
      sessions.setCopyMode(msg.copyMode)
    } else if (msg.action === "requestPerfSample") {
      performance.start()
    } else if (msg.action === "openSession") {
      void sessions.openSession(msg.sessionId)
    }
  })

  host.scope.onDispose(stopActions)
  host.scope.onDispose(host.onClipboardText((text) => {
    if (!closed && !paused) efficiency.captureClipboard(text)
  }))
  host.scope.onDispose(host.onHotkey((operation) => {
    if (!closed && !paused) void gateway.hotkey(operation).catch(reportFailure)
  }))
  try {
    await gateway.start()
    paused = false
    bubbles.setMoonActivity(gateway.activity())
    sessions.start()
  } catch (error) {
    stopActions()
    for (const stop of stopBubbleHooks) stop?.()
    bubbles.close()
    await gateway.stop().catch(() => {})
    throw error
  }

  return business.bind({
    status: () => (closed ? "浮窗已关闭" : gateway.status()),
    operations: {
      ...efficiency.operations,
      ...createCharacterOperations(gateway),
      ...performance.operations,
      prefsGet: {
        ...monitorOperations.prefsGet,
        execute: async () => gateway.prefs(),
      },
      prefsPatch: {
        ...monitorOperations.prefsPatch,
        execute: gateway.patch,
      },
      prefsMigrate: {
        ...monitorOperations.prefsMigrate,
        execute: gateway.migrate,
      },
    },
    quiesce: async () => {
      paused = true
      performance.stop()
      sessions.pause()
      bubbles.pause()
      await gateway.stop()
    },
    resume: async () => {
      await gateway.start()
      paused = false
      bubbles.resume()
      sessions.resume()
    },
    close: async () => {
      closed = true
      stopActions()
      for (const stop of stopBubbleHooks) stop?.()
      sessions.close()
      bubbles.close()
      performance.stop()
      await gateway.stop()
    },
  })
}
