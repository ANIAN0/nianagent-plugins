"use client"

import { localUrl, readJson, requestParts } from "./library-client"
import { useCallback, useEffect, useRef, useState } from "react"
import { ChevronRight, FileText, RefreshCw } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/ui/alert"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"

type SessionSource = "moon" | "codex" | "antigravity"

interface OutlineTurn {
  turn_index: number
  start_ordinal: number
  end_ordinal: number
  user_summary: string
  assistant_summary: string
  tool_counts: Record<string, number>
  has_error: boolean
}

interface SessionOutline {
  session_id: string
  source: SessionSource
  title: string
  project: string
  cwd: string
  started_at: string
  updated_at: string
  total_turns: number
  partial_history: boolean
  partial_reason?: string
  stale_refreshing?: boolean
  edited_files: Array<{
    path: string
    status: "confirmed" | "attempted" | "failed"
  }>
  artifacts: Array<{
    artifact_id: string
    name: string
    kind: string
    size_bytes: number
  }>
  turns: OutlineTurn[]
  next_cursor?: string
}

interface SessionMessage {
  ordinal: number
  turn_index: number
  role: "user" | "assistant"
  content: string
  char_length: number
  truncated: boolean
  body_cursor?: string
}

interface SessionToolCall {
  call_id: string
  call_index: number
  turn_index: number
  ordinal: number
  tool_name: string
  category: string
  input_summary: string
  status: "ok" | "error" | "unknown"
  result_bytes: number
}

interface TurnToolsPage {
  calls: SessionToolCall[]
  nextCursor?: string
  loading: boolean
  error?: string
}

interface DetailBody {
  content?: string
  detail_cursor?: string
  truncated?: boolean
  total_chars?: number
  incomplete?: boolean
  incomplete_reason?: string
  error?: string
}
export function SessionActivity({
  selectedId,
  onRead,
}: {
  selectedId: string
  onRead: (ordinal: number) => void
}) {
  const [outline, setOutline] = useState<SessionOutline | null>(null)
  const [messages, setMessages] = useState<SessionMessage[]>([])
  const [msgCursor, setMsgCursor] = useState<string | undefined>()
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)

  const detailRequest = useRef<AbortController | null>(null)
  const [outlinePageError, setOutlinePageError] = useState("")
  const [view, setView] = useState<"outline" | "messages" | "files">("outline")
  const showOutlinePanel = view !== "messages"
  const [expandedTurnTools, setExpandedTurnTools] = useState<
    Record<number, TurnToolsPage>
  >({})
  const [toolDetails, setToolDetails] = useState<
    Record<
      string,
      {
        content: string
        detailCursor?: string
        truncated: boolean
        totalChars: number
        incomplete?: boolean
        incompleteReason?: string
        loadingMore?: boolean
        error?: string
      }
    >
  >({})
  const [artifactPreview, setArtifactPreview] = useState<{
    artifactId: string
    name: string
    content: string
    detailCursor?: string
    truncated: boolean
    totalChars: number
    incomplete?: boolean
    incompleteReason?: string
    loadingMore?: boolean
    error?: string
  } | null>(null)
  const [loadingPart, setLoadingPart] = useState("")
  const artifactRequest = useRef(0)
  const loadSessionDetail = useCallback(async (id: string) => {
    if (!id) return
    detailRequest.current?.abort()
    const controller = new AbortController()
    detailRequest.current = controller
    const { signal } = controller
    setLoadingPart("")
    setOutlinePageError("")
    setOutline(null)
    setDetailLoading(true)
    setDetailError(null)
    setExpandedTurnTools({})
    setToolDetails({})
    setArtifactPreview(null)
    try {
      const enc = encodeURIComponent(id)
      const [outRes, msgRes] = await Promise.all([
        fetch(localUrl(`/api/sessions/${enc}/outline?limit=60`), { signal }),
        fetch(
          localUrl(
            `/api/sessions/${enc}/messages?limit=20&max_chars_per_message=4000`
          ),
          { signal }
        ),
      ])
      const outData = (await outRes.json()) as SessionOutline & {
        error?: string
        code?: string
      }
      if (signal.aborted) return
      if (!outRes.ok) {
        setOutline(null)
        setMessages([])
        setDetailError(outData.error || `读取失败 (${outRes.status})`)
        return
      }
      const msgData = (await msgRes.json()) as {
        messages?: SessionMessage[]
        next_cursor?: string
        error?: string
      }
      if (signal.aborted) return
      if (!msgRes.ok)
        throw new Error(msgData.error || `读取消息失败 (${msgRes.status})`)
      setOutline(outData)
      setMessages(msgData.messages ?? [])
      setMsgCursor(msgData.next_cursor)
    } catch (err) {
      if (!signal.aborted)
        setDetailError(err instanceof Error ? err.message : String(err))
    } finally {
      if (!signal.aborted) setDetailLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!selectedId) return
    const timer = setTimeout(() => {
      void loadSessionDetail(selectedId)
    }, 0)
    return () => {
      clearTimeout(timer)
      detailRequest.current?.abort()
    }
  }, [selectedId, loadSessionDetail])

  const lastVisibleTurn = messages.at(-1)?.turn_index ?? 0
  const outlineCursor = outline?.next_cursor
  const needsOutlinePage =
    outline?.session_id === selectedId &&
    (showOutlinePanel ||
      lastVisibleTurn > (outline.turns.at(-1)?.turn_index ?? 0))

  useEffect(() => {
    if (!needsOutlinePage || !outlineCursor || outlinePageError) return
    const controller = new AbortController()
    const params = new URLSearchParams({ limit: "60", cursor: outlineCursor })
    const readPage = async () => {
      try {
        const res = await fetch(
          localUrl(
            `/api/sessions/${encodeURIComponent(selectedId)}/outline?${params}`
          ),
          {
            signal: controller.signal,
          }
        )
        const page = (await res.json()) as SessionOutline & { error?: string }
        if (!res.ok)
          throw new Error(page.error || `读取大纲失败 (${res.status})`)
        if (controller.signal.aborted) return
        setOutline((prev) =>
          prev?.session_id === page.session_id &&
          prev.next_cursor === outlineCursor
            ? {
                ...page,
                turns: prev.turns.concat(page.turns),
                artifacts: prev.artifacts.concat(page.artifacts),
                edited_files: prev.edited_files.concat(page.edited_files),
              }
            : prev
        )
      } catch (err) {
        if (!controller.signal.aborted)
          setOutlinePageError(err instanceof Error ? err.message : String(err))
      }
    }
    void readPage()
    return () => controller.abort()
  }, [selectedId, outlineCursor, needsOutlinePage, outlinePageError])

  async function readMessages(message?: SessionMessage) {
    const signal = detailRequest.current?.signal
    const cursor = message ? message.body_cursor : msgCursor
    if (!signal || !cursor || loadingPart) return
    setLoadingPart(message ? String(message.ordinal) : "next")
    setOutlinePageError("")
    try {
      const params = new URLSearchParams({
        [message ? "body_cursor" : "cursor"]: cursor,
        max_chars_per_message: message ? "6000" : "4000",
      })
      const data = await readJson<{
        messages: SessionMessage[]
        next_cursor?: string
      }>(
        localUrl(
          "/api/sessions/" + encodeURIComponent(selectedId) + "/messages",
          params
        ),
        { signal }
      )
      if (signal.aborted) return
      if (message) {
        const part = data.messages[0]
        if (!part) throw new Error("未读取到后续正文")
        setMessages((prev) =>
          prev.map((m) =>
            m.ordinal === message.ordinal && m.body_cursor === cursor
              ? {
                  ...m,
                  content: m.content + part.content,
                  truncated: part.truncated,
                  body_cursor: part.body_cursor,
                }
              : m
          )
        )
      } else {
        setMessages((prev) => prev.concat(data.messages))
        setMsgCursor(data.next_cursor)
      }
    } catch (e) {
      if (!signal.aborted) setOutlinePageError(String(e))
    } finally {
      if (!signal.aborted) setLoadingPart("")
    }
  }

  const toggleTurnTools = async (turnIndex: number, more = false) => {
    const current = expandedTurnTools[turnIndex]
    if (current?.loading) return
    if (current && !more) {
      setExpandedTurnTools((prev) => {
        const next = { ...prev }
        delete next[turnIndex]
        return next
      })
      return
    }
    const signal = detailRequest.current?.signal
    if (!selectedId || !signal || signal.aborted) return
    const params = new URLSearchParams({
      turn_index: String(turnIndex),
      limit: "50",
    })
    if (current?.nextCursor) params.set("cursor", current.nextCursor)
    const calls = current?.calls ?? []
    setExpandedTurnTools((prev) => ({
      ...prev,
      [turnIndex]: { ...current, calls, loading: true, error: undefined },
    }))
    try {
      const res = await fetch(
        localUrl(
          `/api/sessions/${encodeURIComponent(selectedId)}/tools?${params}`
        ),
        { signal }
      )
      const page = (await res.json()) as {
        tool_calls: SessionToolCall[]
        next_cursor?: string
        error?: string
      }
      if (!res.ok)
        throw new Error(page.error || `读取工具调用失败 (${res.status})`)
      if (!signal.aborted)
        setExpandedTurnTools((prev) => ({
          ...prev,
          [turnIndex]: {
            calls: calls.concat(page.tool_calls),
            nextCursor: page.next_cursor,
            loading: false,
          },
        }))
    } catch (err) {
      if (!signal.aborted)
        setExpandedTurnTools((prev) => ({
          ...prev,
          [turnIndex]: {
            ...current,
            calls,
            loading: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }))
    }
  }

  const loadToolDetail = async (callId: string, cursor?: string) => {
    if (!selectedId) return
    if (!cursor && toolDetails[callId]) {
      setToolDetails((prev) => {
        const next = { ...prev }
        delete next[callId]
        return next
      })
      return
    }
    if (cursor) {
      setToolDetails((prev) =>
        prev[callId]
          ? {
              ...prev,
              [callId]: {
                ...prev[callId],
                loadingMore: true,
                error: undefined,
              },
            }
          : prev
      )
    }
    const params = new URLSearchParams({
      target_type: "tool_call",
      call_id: callId,
      max_chars: "8000",
    })
    if (cursor) params.set("detail_cursor", cursor)
    const signal = detailRequest.current?.signal
    if (!signal || signal.aborted) return
    const data = await readJson<DetailBody>(
      localUrl(
        "/api/sessions/" + encodeURIComponent(selectedId) + "/detail",
        params
      ),
      { signal }
    ).catch((e): DetailBody => ({ error: String(e) }))
    if (signal.aborted) return
    setToolDetails((prev) => {
      const existing = prev[callId]
      if (data.error) {
        return {
          ...prev,
          [callId]: {
            content: existing?.content || "",
            detailCursor: existing?.detailCursor,
            truncated: Boolean(existing?.truncated),
            totalChars: existing?.totalChars ?? 0,
            incomplete: existing?.incomplete,
            incompleteReason: existing?.incompleteReason,
            loadingMore: false,
            error: data.error || "无法读取工具详情",
          },
        }
      }
      const nextContent =
        cursor && existing
          ? existing.content + (data.content ?? "")
          : data.content || "(空)"
      return {
        ...prev,
        [callId]: {
          content: nextContent,
          detailCursor: data.detail_cursor,
          truncated: Boolean(data.truncated),
          totalChars: data.total_chars ?? nextContent.length,
          incomplete: Boolean(data.incomplete || existing?.incomplete),
          incompleteReason:
            data.incomplete_reason || existing?.incompleteReason,
          loadingMore: false,
        },
      }
    })
  }

  const loadArtifact = async (
    artifactId: string,
    name: string,
    cursor?: string
  ) => {
    if (!selectedId) return
    if (cursor) {
      setArtifactPreview((prev) =>
        prev && prev.artifactId === artifactId
          ? { ...prev, loadingMore: true, error: undefined }
          : prev
      )
    }
    const params = new URLSearchParams({
      target_type: "artifact",
      artifact_id: artifactId,
      max_chars: "12000",
    })
    if (cursor) params.set("detail_cursor", cursor)
    const requestId = ++artifactRequest.current
    const signal = detailRequest.current?.signal
    if (!signal || signal.aborted) return
    const data = await readJson<DetailBody>(
      localUrl(
        "/api/sessions/" + encodeURIComponent(selectedId) + "/detail",
        params
      ),
      { signal }
    ).catch((e): DetailBody => ({ error: String(e) }))
    if (signal.aborted) return
    if (requestId !== artifactRequest.current) return
    setArtifactPreview((prev) => {
      const same = prev && prev.artifactId === artifactId ? prev : null
      if (data.error) {
        return {
          artifactId,
          name,
          content: same?.content || "",
          detailCursor: same?.detailCursor,
          truncated: Boolean(same?.truncated),
          totalChars: same?.totalChars ?? 0,
          incomplete: same?.incomplete,
          incompleteReason: same?.incompleteReason,
          loadingMore: false,
          error: data.error || "无法读取产物正文",
        }
      }
      const nextContent =
        cursor && same
          ? same.content + (data.content ?? "")
          : data.content || ""
      return {
        artifactId,
        name,
        content: nextContent,
        detailCursor: data.detail_cursor,
        truncated: Boolean(data.truncated),
        totalChars: data.total_chars ?? nextContent.length,
        incomplete: Boolean(data.incomplete || same?.incomplete),
        incompleteReason: data.incomplete_reason || same?.incompleteReason,
        loadingMore: false,
      }
    })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <section aria-label="执行详情" className="flex min-h-0 flex-1 flex-col">
        {detailLoading ? (
          <div className="flex flex-1 flex-col">
            <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
              正在加载会话详情…
            </div>
          </div>
        ) : detailError ? (
          <div className="flex flex-1 flex-col">
            <div className="p-6">
              <Alert>
                <AlertTitle>无法读取会话</AlertTitle>
                <AlertDescription>
                  {detailError}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void loadSessionDetail(selectedId)}
                  >
                    重新读取
                  </Button>
                </AlertDescription>
              </Alert>
            </div>
          </div>
        ) : outline ? (
          <>
            <header className="activity-toolbar flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 md:px-6">
              <span
                className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
                title={outline.cwd}
              >
                {outline.cwd}
              </span>
              <div className="flex items-center gap-2">
                {(
                  [
                    ["outline", "轮次"],
                    ["messages", "执行消息"],
                    ["files", "文件与产物"],
                  ] as const
                ).map(([id, label]) => (
                  <Button
                    key={id}
                    size="sm"
                    aria-pressed={view === id}
                    variant={view === id ? "secondary" : "ghost"}
                    onClick={() => setView(id)}
                  >
                    {label}
                  </Button>
                ))}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void loadSessionDetail(outline.session_id)}
                  aria-label="刷新执行详情"
                  title="刷新执行详情"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              </div>
            </header>
            {outlinePageError && (
              <Alert>
                <AlertDescription>
                  {outlinePageError}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void loadSessionDetail(selectedId)}
                  >
                    重新读取会话
                  </Button>
                </AlertDescription>
              </Alert>
            )}

            <div className="relative flex min-h-0 flex-1 overflow-hidden">
              {/* L1/L2/L3 Conversation Stream */}
              <div
                className={
                  (showOutlinePanel ? "hidden " : "") +
                  "min-w-0 flex-1 overflow-y-auto p-4 md:p-6"
                }
              >
                <div className="mx-auto flex max-w-4xl flex-col gap-4">
                  {!messages.length && (
                    <p className="text-sm text-muted-foreground">
                      暂无执行消息
                    </p>
                  )}
                  {messages.map((msg) => {
                    const turnInfo = outline.turns.find(
                      (t) => t.turn_index === msg.turn_index
                    )
                    const isTurnEnd =
                      turnInfo && turnInfo.end_ordinal === msg.ordinal
                    const toolTotal = turnInfo
                      ? Object.values(turnInfo.tool_counts).reduce(
                          (a, b) => a + b,
                          0
                        )
                      : 0
                    const turnTools = expandedTurnTools[msg.turn_index]

                    return (
                      <div key={msg.ordinal} className="flex flex-col gap-2">
                        <div
                          className={`rounded-xl border p-3.5 ${
                            msg.role === "user" ? "bg-muted/40" : "bg-card"
                          }`}
                        >
                          <div className="mb-1.5 flex items-center justify-between text-xs text-muted-foreground">
                            <span className="font-medium uppercase">
                              {msg.role === "user" ? "用户" : "助手"} · #
                              {msg.ordinal}
                            </span>
                            <span>第 {msg.turn_index} 轮</span>
                          </div>
                          <div className="text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap">
                            {msg.content}
                          </div>
                          {msg.truncated && msg.body_cursor && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={!!loadingPart}
                              className="mt-2"
                              onClick={() => void readMessages(msg)}
                            >
                              继续读取剩余正文 ({msg.char_length} 字符)
                            </Button>
                          )}
                        </div>

                        {isTurnEnd && toolTotal > 0 && (
                          <div className="pl-2">
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-expanded={!!turnTools}
                              className="min-h-8 w-full justify-start text-xs text-muted-foreground"
                              onClick={() =>
                                void toggleTurnTools(msg.turn_index)
                              }
                            >
                              <ChevronRight
                                aria-hidden
                                className={
                                  turnTools ? "size-4 rotate-90" : "size-4"
                                }
                              />
                              <span>本轮工具调用 ({toolTotal})</span>
                            </Button>
                            {turnTools && (
                              <div className="mt-1.5 flex flex-col gap-1.5 border-l pl-3">
                                {turnTools.calls.map((tc) => (
                                  <div
                                    key={tc.call_id}
                                    className="rounded-lg border bg-card/70 p-2 text-xs"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="flex min-w-0 flex-wrap items-center gap-1.5 wrap-anywhere">
                                        <Badge
                                          variant="outline"
                                          className="h-4 px-1 text-[10px]"
                                        >
                                          {tc.category}
                                        </Badge>
                                        <span className="font-mono font-medium">
                                          {tc.tool_name}
                                        </span>
                                        <Badge
                                          variant={
                                            tc.status === "error"
                                              ? "destructive"
                                              : "secondary"
                                          }
                                          className="h-4 px-1 text-[10px]"
                                        >
                                          {tc.status === "error"
                                            ? "失败"
                                            : tc.status === "ok"
                                              ? "完成"
                                              : "未知"}
                                        </Badge>
                                      </div>
                                      <Button
                                        size="sm"
                                        variant="ghost"

                                        aria-expanded={
                                          !!toolDetails[tc.call_id]
                                        }
                                        onClick={() =>
                                          void loadToolDetail(tc.call_id)
                                        }
                                      >
                                        <ChevronRight
                                          aria-hidden
                                          className={
                                            toolDetails[tc.call_id]
                                              ? "rotate-90"
                                              : undefined
                                          }
                                        />
                                        {toolDetails[tc.call_id]
                                          ? "收起详情"
                                          : "查看工具详情"}
                                      </Button>
                                    </div>
                                    <div className="mt-1 font-mono text-xs break-all text-muted-foreground">
                                      {tc.input_summary}
                                    </div>
                                    {toolDetails[tc.call_id] && (
                                      <div className="mt-2 flex flex-col gap-1.5">
                                        {toolDetails[tc.call_id].incomplete && (
                                          <div className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-300">
                                            源内容不完整
                                            {toolDetails[tc.call_id]
                                              .incompleteReason
                                              ? ` (${toolDetails[tc.call_id].incompleteReason})`
                                              : ""}
                                          </div>
                                        )}
                                        <pre className="max-h-80 overflow-auto rounded bg-muted/60 p-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap">
                                          {toolDetails[tc.call_id].content}
                                        </pre>
                                        {toolDetails[tc.call_id].error && (
                                          <div className="text-xs text-destructive">
                                            {toolDetails[tc.call_id].error}
                                          </div>
                                        )}
                                        {toolDetails[tc.call_id].truncated &&
                                          toolDetails[tc.call_id]
                                            .detailCursor && (
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                              <span className="text-xs text-muted-foreground">
                                                已显示{" "}
                                                {
                                                  toolDetails[tc.call_id]
                                                    .content.length
                                                }{" "}
                                                /{" "}
                                                {
                                                  toolDetails[tc.call_id]
                                                    .totalChars
                                                }{" "}
                                                字符
                                              </span>
                                              <Button
                                                size="sm"
                                                variant="outline"

                                                disabled={
                                                  toolDetails[tc.call_id]
                                                    .loadingMore
                                                }
                                                onClick={() =>
                                                  void loadToolDetail(
                                                    tc.call_id,
                                                    toolDetails[tc.call_id]
                                                      .detailCursor
                                                  )
                                                }
                                              >
                                                {toolDetails[tc.call_id]
                                                  .loadingMore
                                                  ? "加载中…"
                                                  : "继续读取工具详情"}
                                              </Button>
                                            </div>
                                          )}
                                      </div>
                                    )}
                                  </div>
                                ))}
                                {turnTools.error && (
                                  <span role="alert">{turnTools.error}</span>
                                )}
                                {(turnTools.loading ||
                                  turnTools.nextCursor ||
                                  turnTools.error) && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={turnTools.loading}
                                    onClick={() =>
                                      void toggleTurnTools(msg.turn_index, true)
                                    }
                                  >
                                    {turnTools.loading
                                      ? "加载中…"
                                      : turnTools.error
                                        ? "重试"
                                        : "加载后续工具调用"}
                                  </Button>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })}

                  {msgCursor && (
                    <Button
                      variant="outline"
                      disabled={!!loadingPart}
                      onClick={() => void readMessages()}
                    >
                      加载后续消息
                    </Button>
                  )}
                </div>
              </div>

              {/* Optional Right Drawer: L0 Outline, Edited Files & Artifacts */}
              {showOutlinePanel && (
                <aside className="session-outline min-w-0 flex-1 overflow-y-auto bg-card px-5 py-6 sm:px-8">
                  <div className="mx-auto flex max-w-3xl flex-col gap-4">
                    {view === "outline" && (
                      <section className="flex flex-col gap-1.5">
                        <div className="text-xs font-semibold">
                          轮次大纲{" "}
                          {outline.turns.length < outline.total_turns
                            ? `（已读 ${outline.turns.length}/${outline.total_turns}）`
                            : ""}
                        </div>
                        {!outline.turns.length && (
                          <p className="text-sm text-muted-foreground">
                            暂无轮次记录
                          </p>
                        )}
                        {outline.turns.map((t) => (
                          <button
                            type="button"
                            onClick={() => onRead(t.start_ordinal)}
                            key={t.turn_index}
                            className="session-outline-turn grid min-w-0 grid-cols-[3.5rem_minmax(0,1fr)] items-baseline gap-3 border-b px-1 py-3 text-left hover:bg-muted"
                          >
                            <div className="text-xs font-medium text-muted-foreground tabular-nums">
                              第 {t.turn_index} 轮
                            </div>
                            <div className="line-clamp-2 text-sm leading-6 wrap-anywhere">
                              {requestParts(t.user_summary).request ||
                                t.assistant_summary ||
                                "查看本轮对话"}
                            </div>
                          </button>
                        ))}
                      </section>
                    )}
                    {view === "files" &&
                      !outline.artifacts.length &&
                      !outline.edited_files.length && (
                        <p className="text-sm text-muted-foreground">
                          本次会话没有记录文件改动或产物。
                        </p>
                      )}
                    {view === "files" && outline.artifacts.length > 0 && (
                      <section className="flex flex-col gap-1.5">
                        <div className="text-xs font-semibold">
                          产物文档 ({outline.artifacts.length})
                        </div>
                        {outline.artifacts.map((art) => (
                          <Button
                            key={art.artifact_id}
                            size="sm"
                            variant="outline"
                            className="h-auto justify-start py-1.5 text-left text-xs"
                            onClick={() =>
                              void loadArtifact(art.artifact_id, art.name)
                            }
                          >
                            <FileText className="mr-1.5 h-3.5 w-3.5 shrink-0" />
                            <span className="truncate">{art.name}</span>
                          </Button>
                        ))}
                      </section>
                    )}

                    {view === "files" && artifactPreview && (
                      <section className="flex flex-col gap-1.5 rounded-lg border bg-background p-2.5">
                        <div className="flex items-center justify-between text-xs font-semibold">
                          <span className="truncate">
                            <span title={artifactPreview.name}>
                              {artifactPreview.name}
                            </span>
                          </span>
                          <Button
                            size="sm"
                            variant="ghost"

                            onClick={() => {
                              artifactRequest.current++
                              setArtifactPreview(null)
                            }}
                          >
                            关闭
                          </Button>
                        </div>
                        {artifactPreview.incomplete && (
                          <div className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-300">
                            产物内容不完整
                            {artifactPreview.incompleteReason
                              ? ` (${artifactPreview.incompleteReason})`
                              : ""}
                          </div>
                        )}
                        <pre className="max-h-96 overflow-auto text-xs wrap-anywhere whitespace-pre-wrap">
                          {artifactPreview.content}
                        </pre>
                        {artifactPreview.error && (
                          <div className="text-xs text-destructive">
                            {artifactPreview.error}
                          </div>
                        )}
                        {artifactPreview.truncated &&
                          artifactPreview.detailCursor && (
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs text-muted-foreground">
                                已显示 {artifactPreview.content.length} /{" "}
                                {artifactPreview.totalChars} 字符
                              </span>
                              <Button
                                size="sm"
                                variant="outline"

                                disabled={artifactPreview.loadingMore}
                                onClick={() =>
                                  void loadArtifact(
                                    artifactPreview.artifactId,
                                    artifactPreview.name,
                                    artifactPreview.detailCursor
                                  )
                                }
                              >
                                {artifactPreview.loadingMore
                                  ? "加载中…"
                                  : "继续加载产物"}
                              </Button>
                            </div>
                          )}
                      </section>
                    )}

                    {view === "files" && outline.edited_files.length > 0 && (
                      <section className="flex flex-col gap-1.5">
                        <div className="text-xs font-semibold">
                          改动文件 ({outline.edited_files.length})
                        </div>
                        <div className="flex flex-col gap-1">
                          {outline.edited_files.map((f) => (
                            <div
                              key={f.path}
                              className="flex items-center justify-between gap-2 rounded border px-2 py-1 text-xs"
                            >
                              <span className="min-w-0 font-mono wrap-anywhere">
                                {f.path}
                              </span>
                              <Badge
                                variant={
                                  f.status === "failed"
                                    ? "destructive"
                                    : f.status === "confirmed"
                                      ? "default"
                                      : "secondary"
                                }
                                className="h-4 shrink-0 px-1 text-[10px]"
                              >
                                {f.status === "failed"
                                  ? "失败"
                                  : f.status === "confirmed"
                                    ? "已确认"
                                    : "已尝试"}
                              </Badge>
                            </div>
                          ))}
                        </div>
                      </section>
                    )}
                  </div>
                </aside>
              )}
            </div>
          </>
        ) : null}
      </section>
    </div>
  )
}
