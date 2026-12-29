"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  AlertCircle,
  Check,
  ChevronRight,
  Copy,
  FileCode2,
  FileText,
  RefreshCw,
  Search,
  Wrench,
} from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/ui/alert"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { WorkbenchEmptyState, WorkbenchLoading } from "@/ui/workbench-shell"
import { cn } from "cn"
import { localUrl, readJson } from "./library-client"

interface PageMeta {
  source_revision: string
  next_cursor?: string
  stale?: boolean
}
async function activityPage<T>(
  id: string,
  revision: string,
  kind: "outline" | "tools" | "detail",
  params: URLSearchParams,
  signal?: AbortSignal
) {
  const data = await readJson<T & PageMeta>(
    localUrl("/api/sessions/" + encodeURIComponent(id) + "/" + kind, params),
    { signal }
  )
  if (data.source_revision !== revision)
    throw new Error("会话已更新，请刷新对话后再查看。")
  return data
}
async function readCalls(
  id: string,
  revision: string,
  signal?: AbortSignal,
  turn?: number
) {
  const params = new URLSearchParams({ limit: "100" })
  if (turn !== undefined) params.set("turn_index", String(turn))
  const calls: SessionToolCall[] = []
  const seen = new Set<string>()
  while (true) {
    const page = await activityPage<{ tool_calls: SessionToolCall[] }>(
      id,
      revision,
      "tools",
      params,
      signal
    )
    calls.push(...page.tool_calls)
    if (!page.next_cursor) return calls
    if (seen.has(page.next_cursor))
      throw new Error("工具分页未前进，请重新读取。")
    seen.add(page.next_cursor)
    params.set("cursor", page.next_cursor)
  }
}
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
  stale?: boolean
  session_id: string
  total_turns: number
  partial_history: boolean
  partial_reason?: string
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

interface ToolDetailState {
  stale?: boolean
  loading: boolean
  content: string
  truncated: boolean
  incomplete?: boolean
  incompleteReason?: string
  detailCursor?: string
  error?: string
}

const FILE_STATUS_LABEL: Record<string, string> = {
  confirmed: "已确认",
  attempted: "尝试修改",
  failed: "失败",
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function SessionActivity({
  selectedId,
  revision,
  mode,
  allowTools,
  onSettings,
  initialCallId = "",
  onSelectCall,
  onRead,
}: {
  selectedId: string
  revision: string
  mode: "L2" | "L3"
  allowTools: boolean
  onSettings: () => void
  initialCallId?: string
  onSelectCall?: (callId: string) => void
  onRead?: (ordinal: number) => void
}) {
  if (mode === "L2") {
    return (
      <L2ExecutionView
        selectedId={selectedId}
        revision={revision}
        onSelectCall={onSelectCall}
        onRead={onRead}
      />
    )
  }
  return (
    <L3ToolDetailView
      key={JSON.stringify([selectedId, revision, initialCallId])}
      allowTools={allowTools}
      onSettings={onSettings}
      selectedId={selectedId}
      revision={revision}
      initialCallId={initialCallId}
    />
  )
}

function L2ExecutionView({
  selectedId,
  revision,
  onSelectCall,
  onRead,
}: {
  selectedId: string
  revision: string
  onSelectCall?: (callId: string) => void
  onRead?: (ordinal: number) => void
}) {
  const [outline, setOutline] = useState<SessionOutline | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [expandedTurns, setExpandedTurns] = useState<Record<number, boolean>>(
    {}
  )
  const [turnCalls, setTurnCalls] = useState<
    Record<
      number,
      { loading: boolean; calls: SessionToolCall[]; error?: string }
    >
  >({})
  const reqRef = useRef<AbortController | null>(null)
  const turnRequests = useRef(new Map<number, AbortController>())

  const loadOutline = useCallback(
    async (previous?: SessionOutline) => {
      reqRef.current?.abort()
      const ctrl = new AbortController()
      reqRef.current = ctrl
      setLoading(true)
      setError("")
      try {
        const params = new URLSearchParams()
        if (previous?.next_cursor) params.set("cursor", previous.next_cursor)
        const data = await activityPage<SessionOutline>(
          selectedId,
          revision,
          "outline",
          params,
          ctrl.signal
        )
        if (!ctrl.signal.aborted) {
          if (data.next_cursor && data.next_cursor === previous?.next_cursor)
            throw new Error("大纲分页未前进，请重新读取。")
          setOutline(
            previous
              ? {
                  ...data,
                  turns: [...previous.turns, ...data.turns],
                  edited_files: [
                    ...previous.edited_files,
                    ...data.edited_files,
                  ],
                  artifacts: [...previous.artifacts, ...data.artifacts],
                }
              : data
          )
        }
      } catch (e) {
        if (!ctrl.signal.aborted) {
          setError(e instanceof Error ? e.message : String(e))
        }
      } finally {
        if (!ctrl.signal.aborted) setLoading(false)
      }
    },
    [selectedId, revision]
  )

  useEffect(() => {
    setExpandedTurns({})
    setTurnCalls({})
    void loadOutline()
    const turns = turnRequests.current
    return () => {
      reqRef.current?.abort()
      for (const ctrl of turns.values()) ctrl.abort()
      turns.clear()
    }
  }, [loadOutline])

  async function toggleTurn(turnIndex: number) {
    const nextOpen = !expandedTurns[turnIndex]
    setExpandedTurns((prev) => ({ ...prev, [turnIndex]: nextOpen }))
    if (
      !nextOpen ||
      turnCalls[turnIndex]?.calls.length ||
      turnRequests.current.has(turnIndex)
    )
      return
    const ctrl = new AbortController()
    turnRequests.current.set(turnIndex, ctrl)

    setTurnCalls((prev) => ({
      ...prev,
      [turnIndex]: { loading: true, calls: [] },
    }))
    try {
      const calls = await readCalls(
        selectedId,
        revision,
        ctrl.signal,
        turnIndex
      )
      setTurnCalls((prev) => ({
        ...prev,
        [turnIndex]: { loading: false, calls },
      }))
    } catch (e) {
      setTurnCalls((prev) => ({
        ...prev,
        [turnIndex]: {
          loading: false,
          calls: [],
          error: e instanceof Error ? e.message : String(e),
        },
      }))
    } finally {
      turnRequests.current.delete(turnIndex)
    }
  }

  if (loading && !outline) {
    return (
      <div className="p-6 sm:p-8">
        <WorkbenchLoading label="正在同步 L2 执行记录…" rows={4} />
      </div>
    )
  }

  if (error && !outline) {
    return (
      <div className="p-6 sm:p-8">
        <Alert className="border-destructive/30 bg-destructive/5 text-destructive">
          <AlertTitle>无法读取 L2 执行记录</AlertTitle>
          <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2">
            <span>{error}</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void loadOutline()}
            >
              <RefreshCw className="mr-1.5 size-3.5" />
              重试
            </Button>
          </AlertDescription>
        </Alert>
      </div>
    )
  }

  if (
    !outline ||
    (!outline.turns.length &&
      !outline.edited_files.length &&
      !outline.artifacts.length)
  ) {
    return (
      <div className="p-6 sm:p-8">
        <WorkbenchEmptyState
          title="暂无执行记录"
          description="该会话尚未产生工具调用、改动文件或产物记录。"
        />
      </div>
    )
  }

  return (
    <div className="min-h-0 flex-1 overflow-auto px-5 py-6 sm:px-8">
      <div className="mx-auto max-w-[54rem] space-y-6">
        {outline.stale && (
          <p role="status" className="text-xs">
            来源不可用或正在刷新，当前显示缓存。
          </p>
        )}
        {outline.next_cursor && (
          <div
            className="flex flex-wrap items-center gap-2 text-xs"
            role="status"
          >
            已加载 {outline.turns.length} / {outline.total_turns}{" "}
            轮，还有执行记录、文件或产物。
            <Button
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => void loadOutline(outline)}
            >
              {loading ? "读取中…" : error ? "重试" : "加载更多"}
            </Button>
            {error}
          </div>
        )}
        {/* 概览指标 */}
        <div className="grid grid-cols-3 gap-3">
          <div className="rounded-xl border bg-background/60 px-4 py-3">
            <div className="text-xs text-muted-foreground">执行轮次</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">
              {outline.total_turns}
            </div>
          </div>
          <div className="rounded-xl border bg-background/60 px-4 py-3">
            <div className="text-xs text-muted-foreground">涉及文件</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">
              {outline.edited_files.length}
            </div>
          </div>
          <div className="rounded-xl border bg-background/60 px-4 py-3">
            <div className="text-xs text-muted-foreground">会话产物</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">
              {outline.artifacts.length}
            </div>
          </div>
        </div>

        {/* 改动文件与产物 */}
        {(outline.edited_files.length > 0 || outline.artifacts.length > 0) && (
          <div className="grid gap-4 sm:grid-cols-2">
            {outline.edited_files.length > 0 && (
              <section className="rounded-xl border bg-background/50 p-4">
                <h3 className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <FileCode2 className="size-3.5 text-muted-foreground" />
                  改动文件
                </h3>
                <ul className="space-y-1.5 text-xs">
                  {outline.edited_files.map((f) => (
                    <li
                      key={f.path}
                      className="flex items-center justify-between gap-2"
                    >
                      <span
                        title={f.path}
                        className="min-w-0 truncate font-mono text-[11px] text-foreground/90"
                      >
                        {f.path}
                      </span>
                      <Badge
                        variant={
                          f.status === "failed" ? "destructive" : "secondary"
                        }
                        className="shrink-0 text-[10px]"
                      >
                        {FILE_STATUS_LABEL[f.status] ?? f.status}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {outline.artifacts.length > 0 && (
              <section className="rounded-xl border bg-background/50 p-4">
                <h3 className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <FileText className="size-3.5 text-muted-foreground" />
                  产物清单
                </h3>
                <ul className="space-y-1.5 text-xs">
                  {outline.artifacts.map((art) => (
                    <li
                      key={art.artifact_id}
                      className="flex items-center justify-between gap-2"
                    >
                      <span className="min-w-0 truncate text-foreground/90">
                        {art.name}
                      </span>
                      <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                        {formatBytes(art.size_bytes)}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}

        {/* 按轮次执行记录 */}
        <section className="space-y-3">
          <h3 className="text-xs font-semibold text-muted-foreground">
            轮次执行时间线
          </h3>
          <div className="space-y-2.5">
            {outline.turns.map((turn) => {
              const toolEntries = Object.entries(turn.tool_counts || {})
              const totalTools = toolEntries.reduce((s, [, n]) => s + n, 0)
              const open = Boolean(expandedTurns[turn.turn_index])
              const state = turnCalls[turn.turn_index]
              return (
                <div
                  key={turn.turn_index}
                  className="overflow-hidden rounded-xl border bg-background/60"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-foreground tabular-nums">
                          第 {turn.turn_index} 轮
                        </span>
                        {turn.has_error && (
                          <Badge variant="destructive" className="text-[10px]">
                            存在错误
                          </Badge>
                        )}
                        {toolEntries.map(([cat, cnt]) => (
                          <Badge
                            key={cat}
                            variant="secondary"
                            className="text-[10px] font-normal tabular-nums"
                          >
                            {cat} · {cnt}
                          </Badge>
                        ))}
                      </div>
                      {turn.user_summary && (
                        <p className="line-clamp-2 text-xs text-foreground/90">
                          {turn.user_summary}
                        </p>
                      )}
                      {turn.assistant_summary && (
                        <p className="line-clamp-2 text-xs text-muted-foreground">
                          {turn.assistant_summary}
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {onRead && (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => onRead(turn.start_ordinal)}
                        >
                          查看对话
                        </Button>
                      )}
                      {totalTools > 0 && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => void toggleTurn(turn.turn_index)}
                        >
                          <ChevronRight
                            className={cn(
                              "mr-1 size-3 transition-transform",
                              open && "rotate-90"
                            )}
                          />
                          {totalTools} 次调用
                        </Button>
                      )}
                    </div>
                  </div>

                  {open && (
                    <div className="border-t bg-muted/20 px-4 py-2.5">
                      {state?.loading ? (
                        <div className="py-2 text-xs text-muted-foreground">
                          正在加载工具调用列表…
                        </div>
                      ) : state?.error ? (
                        <div className="py-2 text-xs text-destructive">
                          {state.error}
                        </div>
                      ) : (
                        <ul className="divide-y divide-border/60">
                          {(state?.calls ?? []).map((call) => (
                            <li
                              key={call.call_id}
                              className="flex items-center justify-between gap-3 py-2 text-xs"
                            >
                              <div className="flex min-w-0 flex-1 items-center gap-2">
                                <span
                                  className={cn(
                                    "size-1.5 shrink-0 rounded-full",
                                    call.status === "error"
                                      ? "bg-destructive"
                                      : "bg-emerald-500"
                                  )}
                                />
                                <span className="shrink-0 font-mono text-[11px] font-medium text-foreground">
                                  {call.tool_name}
                                </span>
                                <span className="min-w-0 truncate text-muted-foreground">
                                  {call.input_summary || "—"}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-2">
                                <span className="text-[11px] text-muted-foreground tabular-nums">
                                  {formatBytes(call.result_bytes)}
                                </span>
                                {onSelectCall && (
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="ghost"
                                    onClick={() => onSelectCall(call.call_id)}
                                  >
                                    L3 详情
                                  </Button>
                                )}
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </section>
      </div>
    </div>
  )
}

function L3ToolDetailView({
  selectedId,
  revision,
  allowTools,
  onSettings,
  initialCallId = "",
}: {
  selectedId: string
  revision: string
  allowTools: boolean
  onSettings: () => void
  initialCallId?: string
}) {
  const [calls, setCalls] = useState<SessionToolCall[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [query, setQuery] = useState("")
  const [onlyErrors, setOnlyErrors] = useState(false)
  const [selectedCallId, setSelectedCallId] = useState(initialCallId)
  const [detail, setDetail] = useState<ToolDetailState & { id: string }>()
  const [attempt, retry] = useState(0)
  const [copyIssue, setCopyIssue] = useState("")
  const callsRequest = useRef<AbortController | null>(null)
  const [copiedKey, setCopiedKey] = useState("")

  const loadCalls = useCallback(async () => {
    callsRequest.current?.abort()
    const ctrl = new AbortController()
    callsRequest.current = ctrl
    return readCalls(selectedId, revision, ctrl.signal).then((list) => {
      if (ctrl.signal.aborted) return
      setCalls(list)
      if (initialCallId && !list.some((item) => item.call_id === initialCallId))
        throw new Error("原工具调用已不可用，请刷新会话。")
      setSelectedCallId(initialCallId || list[0]?.call_id || "")
    }).catch((e) => {
      if (!ctrl.signal.aborted) setError(String(e))
    }).finally(() => {
      if (!ctrl.signal.aborted) setLoading(false)
    })
  }, [selectedId, initialCallId, revision])
  useEffect(() => {
    void loadCalls()
    return () => callsRequest.current?.abort()
  }, [loadCalls])

  const filteredCalls = useMemo(() => {
    const q = query.trim().toLowerCase()
    return calls.filter((c) => {
      if (onlyErrors && c.status !== "error") return false
      if (!q) return true
      return (
        c.tool_name.toLowerCase().includes(q) ||
        c.input_summary.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q)
      )
    })
  }, [calls, query, onlyErrors])

  const activeCall =
    filteredCalls.find((c) => c.call_id === selectedCallId) ?? filteredCalls[0]
  const callId = error || !allowTools ? undefined : activeCall?.call_id
  const [previousCall, setPreviousCall] = useState(callId)
  if (previousCall !== callId) {
    setPreviousCall(callId)
    setCopyIssue("")
    setDetail(undefined)
  }
  const activeDetail = detail?.id === callId ? detail : undefined
  useEffect(() => {
    if (!callId) return
    const id = callId
    const ctrl = new AbortController()
    const initial = { id, loading: true, content: "", truncated: false }
    void (async () => {
      const params = new URLSearchParams({
        target_type: "tool_call",
        call_id: id,
        max_chars: "12000",
      })
      const seen = new Set<string>()
      let content = ""
      while (true) {
        const page = await activityPage<{
          content?: string
          total_chars?: number
          truncated?: boolean
          detail_cursor?: string
          incomplete?: boolean
          incomplete_reason?: string
        }>(selectedId, revision, "detail", params, ctrl.signal)
        if (ctrl.signal.aborted) return
        content += page.content ?? ""
        if (!page.truncated) {
          if (
            page.total_chars !== undefined &&
            content.length !== page.total_chars
          )
            throw new Error("详情不完整，请重新读取。")
          setDetail({
            id,
            content,
            loading: false,
            truncated: false,
            stale: page.stale,
            incomplete: page.incomplete,
            incompleteReason: page.incomplete_reason,
          })
          return
        }
        if (
          !page.detail_cursor ||
          seen.has(page.detail_cursor) ||
          !page.content
        )
          throw new Error("工具详情续读失败，请重试。")
        seen.add(page.detail_cursor)
        params.set("detail_cursor", page.detail_cursor)
        setDetail({
          ...initial,
          content:
            String(content.length) +
            " / " +
            (page.total_chars ?? "未知") +
            " 字符",
        })
      }
    })().catch((e) => {
      if (!ctrl.signal.aborted)
        setDetail({ ...initial, loading: false, error: String(e) })
    })
    return () => ctrl.abort()
  }, [callId, attempt, selectedId, revision])

  async function copyText(key: string, text: string) {
    try {
      setCopyIssue("")
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      setTimeout(() => setCopiedKey(""), 1500)
    } catch {
      setCopyIssue("复制失败，请检查剪贴板权限。")
    }
  }

  if (loading && !calls.length) {
    return (
      <div className="p-6 sm:p-8">
        <WorkbenchLoading label="正在同步 L3 工具调用列表…" rows={4} />
      </div>
    )
  }

  if (error) {
    return (
      <div className="p-6 sm:p-8">
        <Alert className="border-destructive/30 bg-destructive/5 text-destructive">
          <AlertTitle>无法读取 L3 工具详情</AlertTitle>
          <AlertDescription className="mt-1 flex items-center justify-between gap-2">
            <span>{error}</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setLoading(true)
                setError("")
                void loadCalls()
              }}
            >
              重试
            </Button>
          </AlertDescription>
        </Alert>
      </div>
    )
  }

  if (!calls.length) {
    return (
      <div className="p-6 sm:p-8">
        <WorkbenchEmptyState
          title="暂无工具调用记录"
          description="该会话没有产生任何工具调用。"
        />
      </div>
    )
  }

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 max-md:grid-rows-[minmax(7rem,34%)_minmax(0,1fr)] md:grid-cols-[300px_minmax(0,1fr)]">
      {/* 左侧调用列表 */}
      <aside className="flex min-h-0 flex-col border-b bg-muted/15 md:border-r md:border-b-0">
        <div className="flex items-center gap-2 border-b p-3">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="h-8 pl-8 text-xs"
              placeholder="筛选工具名或参数…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <Button
            type="button"
            size="xs"
            variant={onlyErrors ? "destructive" : "outline"}
            className="h-8 shrink-0 px-2.5"
            onClick={() => setOnlyErrors((v) => !v)}
          >
            仅错误
          </Button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-2">
          {filteredCalls.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">
              无匹配的工具调用
            </div>
          ) : (
            <ul className="space-y-1">
              {filteredCalls.map((call) => {
                const active = call.call_id === activeCall?.call_id
                return (
                  <li key={call.call_id}>
                    <button
                      type="button"
                      onClick={() => setSelectedCallId(call.call_id)}
                      className={cn(
                        "flex w-full cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors",
                        active
                          ? "bg-primary/10 text-foreground"
                          : "text-foreground/85 hover:bg-muted/60"
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5 font-mono text-xs font-medium">
                          <span
                            className={cn(
                              "size-1.5 shrink-0 rounded-full",
                              call.status === "error"
                                ? "bg-destructive"
                                : "bg-emerald-500"
                            )}
                          />
                          <span className="truncate">{call.tool_name}</span>
                        </span>
                        <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
                          #{call.turn_index}
                        </span>
                      </div>
                      <span className="truncate text-[11px] text-muted-foreground">
                        {call.input_summary || call.category}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </aside>

      {/* 右侧完整输入输出 */}
      <div className="min-h-0 overflow-auto p-5 sm:p-6">
        {!activeCall ? (
          <WorkbenchEmptyState title="请选择一次工具调用" />
        ) : (
          <div
            key={activeCall.call_id}
            className="mx-auto max-w-[48rem] space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
              <div className="flex min-w-0 items-center gap-2">
                <Wrench className="size-4 shrink-0 text-muted-foreground" />
                <h3 className="truncate font-mono text-sm font-semibold">
                  {activeCall.tool_name}
                </h3>
                <Badge variant="secondary" className="text-[11px]">
                  {activeCall.category}
                </Badge>
                <Badge
                  variant={
                    activeCall.status === "error" ? "destructive" : "outline"
                  }
                  className="text-[11px]"
                >
                  {activeCall.status === "error"
                    ? "失败"
                    : activeCall.status === "ok"
                      ? "成功"
                      : "已调用"}
                </Badge>
              </div>
              <span className="text-xs text-muted-foreground tabular-nums">
                第 {activeCall.turn_index} 轮 ·{" "}
                {formatBytes(activeCall.result_bytes)}
              </span>
            </div>

            {activeDetail?.stale && (
              <p role="status" className="text-xs">
                来源不可用或正在刷新，当前显示缓存。
              </p>
            )}
            {!allowTools ? (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                工具详情读取已关闭。
                <Button variant="outline" size="sm" onClick={onSettings}>
                  索引设置
                </Button>
              </div>
            ) : !activeDetail || activeDetail.loading ? (
              <WorkbenchLoading
                label={"正在读取完整调用参数与结果… " + (activeDetail?.content ?? "")}
                rows={3}
              />
            ) : activeDetail?.error ? (
              <Alert className="border-destructive/30 bg-destructive/5 text-destructive">
                <AlertCircle className="size-4" />
                <AlertDescription>
                  {activeDetail.error}
                  <Button size="sm" onClick={() => { setDetail(undefined); retry((v) => v + 1) }}>
                    重试
                  </Button>
                </AlertDescription>
              </Alert>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-muted-foreground">
                    调用参数与结果 {copyIssue}
                  </span>
                  {activeDetail?.content && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        void copyText(activeCall.call_id, activeDetail.content)
                      }
                    >
                      {copiedKey === activeCall.call_id ? (
                        <>
                          <Check className="mr-1 size-3" />
                          已复制
                        </>
                      ) : (
                        <>
                          <Copy className="mr-1 size-3" />
                          {activeDetail.incomplete
                            ? "复制可用内容"
                            : "复制全部"}
                        </>
                      )}
                    </Button>
                  )}
                </div>
                <pre className="overflow-auto rounded-xl border bg-muted/30 p-4 font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground">
                  {activeDetail?.content || "（无内容）"}
                </pre>
                {activeDetail?.incomplete && (
                  <p className="text-xs text-muted-foreground">
                    来源记录不完整，只能复制已取得的内容（
                    {activeDetail.incompleteReason || "partial"}）。
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
