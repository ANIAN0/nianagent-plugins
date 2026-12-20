const SIZE_TO_PET_HEIGHT = { sm: 92, md: 112, lg: 136 }
const REPLY_TTL_MS = 10_000
const TYPING_IDLE_TTL_MS = 2_500
const TYPING_COMMIT_TTL_MS = 1_500

const SOURCE_LABELS = {
  moon: "Moon",
  codex: "Codex",
  antigravity: "Antigravity",
}

export function createBubbleScheduler(host, gateway) {
  let closed = false
  let moonActiveSessions = []
  const externalRunning = new Map() // sessionId -> summary
  let replyBubble = null
  let replyTimer = null
  let typingBubble = null
  let typingTimer = null
  let lastRenderedKey = ""
  let lastVisible = false

  function isMuted() {
    const overlay = gateway.prefs().overlay
    return Boolean(overlay.dnd || overlay.muteBubbles)
  }

  function isTypingEnabled() {
    const overlay = gateway.prefs().overlay
    return Boolean(overlay.typingBubble && !overlay.dnd && !overlay.muteBubbles)
  }

  function currentAnchor() {
    const overlay = gateway.prefs().overlay
    const pos = overlay.position || {}
    return {
      anchorX: Number.isFinite(pos.anchorX) ? Math.round(pos.anchorX) : 0,
      anchorY: Number.isFinite(pos.anchorY) ? Math.round(pos.anchorY) : 0,
      dockSide: pos.dockSide === "left" ? "left" : "right",
      monitorScale: gateway.monitorScale(),
      petHeight: Math.round((SIZE_TO_PET_HEIGHT[overlay.size] || 112) * gateway.monitorScale()),
    }
  }

  function computeActiveProjectBubble() {
    const combined = []
    const seen = new Set()
    for (const s of moonActiveSessions) {
      if (!s?.sessionId || seen.has(s.sessionId)) continue
      seen.add(s.sessionId)
      combined.push({
        sessionId: s.sessionId,
        source: "moon",
        sourceLabel: SOURCE_LABELS.moon,
        projectId: s.projectId || "",
        projectName: s.projectName || (s.cwd ? s.cwd.split(/[\\/]/).filter(Boolean).pop() : "") || "Moon",
        cwd: s.cwd || "",
        title: s.title || "",
        phase: s.phase || "thinking",
        updatedAt: Number(s.updatedAt || 0),
      })
    }
    for (const s of externalRunning.values()) {
      if (!s?.id || seen.has(s.id)) continue
      seen.add(s.id)
      combined.push({
        sessionId: s.id,
        source: s.source,
        sourceLabel: SOURCE_LABELS[s.source] || s.source,
        projectId: "",
        projectName: s.projectName || (s.cwd ? s.cwd.split(/[\\/]/).filter(Boolean).pop() : "") || SOURCE_LABELS[s.source] || "Agent",
        cwd: s.cwd || "",
        title: s.title || "",
        phase: "thinking",
        updatedAt: Date.parse(s.updatedAt || "") || 0,
      })
    }
    if (!combined.length) return null
    combined.sort((a, b) => b.updatedAt - a.updatedAt)
    const primary = combined[0]
    return {
      kind: "active-project",
      id: `active:${primary.sessionId}`,
      source: primary.source,
      sourceLabel: primary.sourceLabel,
      projectId: primary.projectId,
      projectName: primary.projectName,
      cwd: primary.cwd,
      title: primary.title,
      phase: primary.phase,
      activeCount: combined.length,
    }
  }

  function selectBubble() {
    if (closed || isMuted()) return null
    // P1: Reply completed (highest priority)
    if (replyBubble) return replyBubble
    // P2: Active project (agent currently replying)
    const active = computeActiveProjectBubble()
    if (active) return active
    // P3: Typing sentence (lowest priority)
    if (typingBubble && isTypingEnabled()) return typingBubble
    return null
  }

  function flush(forceAnchor = false) {
    if (closed) return
    const bubble = selectBubble()
    if (!bubble) {
      if (lastVisible) {
        lastVisible = false
        lastRenderedKey = ""
        void host.overlayPanel?.("bubble.hide").catch(() => {})
      }
      return
    }
    const anchor = currentAnchor()
    const payload = { anchor, bubble }
    const key = forceAnchor ? "" : JSON.stringify(payload)
    if (key && key === lastRenderedKey && lastVisible) return
    lastRenderedKey = JSON.stringify(payload)
    lastVisible = true
    void host.overlayPanel?.("bubble.update", payload).catch(() => {})
  }

  function showReplyCompleted({
    id,
    sessionId,
    source,
    projectId = "",
    projectName = "",
    cwd = "",
    title = "",
    preview = "",
  }) {
    if (closed || !sessionId) return
    const cleanedPreview = String(preview || "").trim()
    if (!cleanedPreview) return
    if (replyTimer) clearTimeout(replyTimer)
    replyBubble = {
      kind: "reply-done",
      id: id || `reply:${sessionId}:${Date.now()}`,
      sessionId,
      source: source || "moon",
      sourceLabel: SOURCE_LABELS[source] || source || "Agent",
      projectId,
      projectName:
        projectName ||
        (cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() : "") ||
        SOURCE_LABELS[source] ||
        "Agent",
      cwd,
      title,
      preview: cleanedPreview.length > 140 ? `${cleanedPreview.slice(0, 139)}…` : cleanedPreview,
    }
    replyTimer = setTimeout(() => {
      replyTimer = null
      replyBubble = null
      flush()
    }, REPLY_TTL_MS)
    replyTimer.unref?.()
    flush()
  }

  return {
    setMoonActivity(summary) {
      moonActiveSessions = Array.isArray(summary?.activeSessions)
        ? summary.activeSessions
        : []
      flush()
    },
    onMoonRunFinished(event) {
      if (!event || event.outcome !== "succeeded") return
      if (!event.sessionId || !event.lastAssistantPreview) return
      showReplyCompleted({
        id: event.eventId,
        sessionId: event.sessionId,
        source: "moon",
        projectId: event.projectId || "",
        projectName: event.projectName || "",
        cwd: event.cwd || "",
        title: event.title || "",
        preview: event.lastAssistantPreview,
      })
    },
    setExternalSnapshot(runningList) {
      externalRunning.clear()
      if (Array.isArray(runningList)) {
        for (const item of runningList) {
          if (item?.id && item.source !== "moon" && item.status === "running") {
            externalRunning.set(item.id, item)
          }
        }
      }
      flush()
    },
    onExternalEvent(eventName, payload) {
      const session = payload?.session
      if (!session?.id || session.source === "moon") return
      if (eventName === "session.status_changed" || eventName === "session.created") {
        if (session.status === "running") {
          externalRunning.set(session.id, session)
        } else {
          externalRunning.delete(session.id)
        }
        flush()
      } else if (eventName === "session.reply_completed") {
        externalRunning.delete(session.id)
        showReplyCompleted({
          id: `sse:${payload.seq || Date.now()}`,
          sessionId: session.id,
          source: session.source,
          projectName: session.projectName || "",
          cwd: session.cwd || "",
          title: session.title || "",
          preview: session.lastAssistantPreview || "",
        })
      }
    },
    setTyping(revision, committed = false) {
      if (closed || !isTypingEnabled()) return
      if (!Number.isSafeInteger(revision)) return
      if (typingTimer) clearTimeout(typingTimer)
      typingBubble = {
        kind: "typing",
        id: "typing",
        revision,
        committed: Boolean(committed),
      }
      typingTimer = setTimeout(() => {
        typingTimer = null
        typingBubble = null
        flush()
      }, committed ? TYPING_COMMIT_TTL_MS : TYPING_IDLE_TTL_MS)
      typingTimer.unref?.()
      flush()
    },
    dismiss(id) {
      if (!id || replyBubble?.id === id) {
        if (replyTimer) clearTimeout(replyTimer)
        replyTimer = null
        replyBubble = null
      }
      if (id === "typing") {
        if (typingTimer) clearTimeout(typingTimer)
        typingTimer = null
        typingBubble = null
      }
      flush()
    },
    syncPrefs() {
      if (!isTypingEnabled() && typingBubble) {
        if (typingTimer) clearTimeout(typingTimer)
        typingTimer = null
        typingBubble = null
      }
      flush(true)
    },
    syncAnchor() {
      if (lastVisible) flush(true)
    },
    close() {
      this.pause()
    },
    resume() {
      closed = false
      lastRenderedKey = ""
      moonActiveSessions = gateway.activity()?.activeSessions ?? []
      flush(true)
    },
    pause() {
      closed = true
      if (replyTimer) clearTimeout(replyTimer)
      if (typingTimer) clearTimeout(typingTimer)
      replyTimer = null
      typingTimer = null
      replyBubble = null
      typingBubble = null
      externalRunning.clear()
      moonActiveSessions = []
      if (lastVisible) {
        lastVisible = false
        void host.overlayPanel?.("bubble.hide").catch(() => {})
      }
    },
  }
}
