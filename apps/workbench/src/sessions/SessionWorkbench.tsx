"use client"

import "./session-workbench.css"
import { useSessionEvents } from "./use-session-events"
import { useCallback, useEffect, useRef, useState } from "react"
import {
  ArrowLeft,
  Check,
  ChevronRight,
  EyeOff,
  Library,
  RefreshCw,
  Search,
  Settings2,
  Star,
  X,
} from "lucide-react"
import { Alert, AlertDescription } from "@/ui/alert"
import { Button } from "@/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/ui/empty"
import { Input } from "@/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
} from "@/ui/select"
import {
  WorkbenchEmptyState,
  WorkbenchLoading,
  WorkbenchSegmented,
  WorkbenchShell,
  type WorkbenchNavGroup,
} from "@/ui/workbench-shell"
import { cn } from "cn"
import type { LibraryEdit, LibraryItem, LibraryView } from "./library-types"
import {
  downloadSessions,
  sessionPath,
  archiveDay,
  displayTime,
  localUrl,
  readJson,
  requestParts,
  sourceLabels as labels,
} from "./library-client"
import { IndexSettings } from "./IndexSettings"
import { TranscriptReader } from "./TranscriptReader"

export function ExpiredSession({ id }: { id: string }) {
  const [message, setMessage] = useState("")
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>工作台已切换，原链接已失效</EmptyTitle>
        <EmptyDescription>
          可从 Moon 重新打开会话工作台，或在桌面浮窗的「最近会话」中查找。
        </EmptyDescription>
      </EmptyHeader>
      <code className="max-w-full break-all select-all">{id}</code>
      <div className="flex flex-wrap justify-center gap-2">
        <Button onClick={() => location.assign(new URL("/sessions", location.origin))}>返回会话库</Button>
        <Button
          variant="outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(id)
              setMessage("已复制会话 ID")
            } catch {
              setMessage("请手动复制上方 ID")
            }
          }}
        >
          复制会话 ID
        </Button>
      </div>
      <span role="status">{message}</span>
    </Empty>
  )
}
const defaults = {
  q: "",
  source: "",
  project: "",
  since: "",
  view: "all" as LibraryView,
}
type Filters = typeof defaults
type Result = {
  items: LibraryItem[]
  next: string | null
  generation: number
  policyVersion: number
  allowToolDetail: boolean
  indexing: boolean
  sync: {
    source: string
    lastScanAt: string
    lastSuccessAt?: string
    lastError: string
  }[]
}

const navGroups: WorkbenchNavGroup[] = [
  {
    label: "会话库",
    items: [
      { id: "all", title: "全部会话", icon: Library },
      { id: "starred", title: "收藏", icon: Star },
      { id: "hidden", title: "已隐藏", icon: EyeOff },
    ],
  },
  {
    label: "工作台",
    items: [{ id: "settings", title: "索引设置", icon: Settings2 }],
  },
]

function fromUrl() {
  const p = new URLSearchParams(location.search)
  return {
    q: p.get("q") || "",
    source: p.get("source") || "",
    project: p.get("project") || "",
    since: p.get("since") || "",
    view: (p.get("view") === "starred"
      ? "starred"
      : p.get("view") === "hidden"
        ? "hidden"
        : "all") as LibraryView,
  }
}

function filterParams(f: Filters) {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(f))
    if (v && !(k === "view" && v === "all")) p.set(k, v)
  return p
}

export function SessionWorkbench({
  initialSessionId = "",
}: {
  initialSessionId?: string
}) {
  const [filters, setFilters] = useState(defaults)
  const [ready, setReady] = useState(false)
  const [selected, select] = useState(initialSessionId)
  const [anchor, setAnchor] = useState(1)
  const [filterOpen, setFilterOpen] = useState(false)
  const [result, setResult] = useState<Result>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [rev, refresh] = useState(0)
  const [settings, setSettings] = useState(false)
  const filtered = Boolean(
    filters.q || filters.project || filters.since || filters.source
  )
  const activeFilterCount = [
    filters.project,
    filters.source,
    filters.since,
  ].filter(Boolean).length

  const [bulkError, setBulkError] = useState("")
  const [batch, setBatch] = useState(false)
  const [checked, check] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const request = useRef<AbortController | null>(null)
  const selection = useRef(initialSessionId)

  const pages = useRef(1)
  const returnId = useRef("")
  const [policyEpoch, resetPolicy] = useState(0)
  const [exportProgress, progress] = useState("")
  const exporting = useRef<AbortController | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const restoreScroll = useRef(0)
  const lastRow = useRef<HTMLButtonElement | null>(null)
  const searchBox = useRef<HTMLInputElement>(null)
  const listHeading = useRef<HTMLHeadingElement>(null)
  const activeFilters = useRef(filters)

  useEffect(() => {
    activeFilters.current = filters
  }, [filters])

  const invalidate = useCallback((reason?: string) => {
    exporting.current?.abort()
    request.current?.abort()
    setResult(undefined)
    check([])
    resetPolicy((n) => n + 1)
    if (reason) setError(reason)
    else refresh((n) => n + 1)
  }, [])
  const reloadList = useCallback(() => refresh((n) => n + 1), [])
  const { status, streamError, changeSeq } = useSessionEvents(
    selection,
    invalidate,
    reloadList
  )
  useEffect(() => () => exporting.current?.abort(), [policyEpoch])
  const policyChanged = !!result && status?.policyVersion !== undefined &&
    status.policyVersion > result.policyVersion
  const [observed, setObserved] = useState({ status, generation: result?.generation })
  if (policyChanged) {
    setResult(undefined)
    check([])
    resetPolicy((n) => n + 1)
    refresh((n) => n + 1)
  } else if (observed.status !== status || observed.generation !== result?.generation) {
    setObserved({ status, generation: result?.generation })
    if (status && result && status.generation > result.generation) refresh((n) => n + 1)
  }
  useEffect(() => {
    if (selected || settings || !result || !scroll.current) return
    const node = scroll.current
    if (restoreScroll.current) {
      node.scrollTop = restoreScroll.current
      restoreScroll.current = 0
    }
    if (returnId.current) {
      const row = Array.from(
        node.querySelectorAll<HTMLButtonElement>("button[data-session]")
      ).find((button) => button.dataset.session === returnId.current)
      if (row) {
        row.focus({ preventScroll: true })
        row.scrollIntoView({ block: "nearest" })
      }
      returnId.current = ""
    }
  }, [selected, settings, result])
  function focusList() {
    requestAnimationFrame(() => {
      const row = lastRow.current
      if (scroll.current?.querySelector("button[data-session]:focus")) return
      if (row?.isConnected) row.focus({ preventScroll: true })
      else listHeading.current?.focus({ preventScroll: true })
    })
  }

  function navigate(id: string, n: number, f: Filters, replace = false) {
    if (id && scroll.current) {
      restoreScroll.current = scroll.current.scrollTop
      returnId.current = id
    }
    const params = filterParams(f)
    if (n > 1) params.set("message", String(n))
    const dest = localUrl(id ? sessionPath(id) : "/sessions", params)
    if (dest !== location.pathname + location.search) {
      if (!replace)
        history.replaceState(
          {
            ...history.state,
            libraryScroll: scroll.current?.scrollTop ?? restoreScroll.current,
            libraryPages: pages.current,
          },
          ""
        )
      if (replace) history.replaceState(history.state, "", dest)
      else
        history.pushState(
          {
            libraryScroll: scroll.current?.scrollTop ?? restoreScroll.current,
            libraryPages: pages.current,
          },
          "",
          dest
        )
    }
    selection.current = id
    select(id)
    setAnchor(n)
  }

  useEffect(() => {
    const restore = () => {
      if (selection.current) returnId.current = selection.current
      let id = ""
      try {
        id = decodeURIComponent(location.pathname.split("/")[2] || "")
      } catch {
        setError("会话链接格式错误。")
        return
      }
      setSettings(false)
      selection.current = id
      select(id)
      setAnchor(
        Math.max(
          1,
          Number(new URLSearchParams(location.search).get("message")) || 1
        )
      )
      const next = fromUrl()
      if (
        filterParams(activeFilters.current).toString() !==
        filterParams(next).toString()
      ) {
        setResult(undefined)
        setLoading(true)
        setFilters(next)
      }
      if (!id && lastRow.current) focusList()
      restoreScroll.current = history.state?.libraryScroll || 0
      pages.current = history.state?.libraryPages || 1
      check([])
      setReady(true)
    }
    restore()
    window.addEventListener("popstate", restore)
    return () => window.removeEventListener("popstate", restore)
  }, [])

  function filter(patch: Partial<Filters>) {
    request.current?.abort()
    setLoading(true)
    setError("")
    const f = { ...filters, ...patch }
    pages.current = 1
    returnId.current = ""
    restoreScroll.current = 0
    navigate("", 1, f, true)
    setBulkError("")
    setFilters(f)
    check([])
    setResult(undefined)
  }

  useEffect(() => {
    if (!ready) return
    request.current?.abort()
    const c = new AbortController()
    request.current = c
    async function load() {
      setLoading(true)
      setError("")
      try {
        const params = filterParams(filters)
        const data = await readJson<Result>(
          localUrl("/api/sessions/library", params),
          { signal: c.signal }
        )
        if (c.signal.aborted) return
        for (let i = 1; i < pages.current && data.next; i++) {
          params.set("cursor", data.next)
          const part = await readJson<Result>(
            localUrl("/api/sessions/library", params),
            { signal: c.signal }
          )
          if (c.signal.aborted) return
          data.items.push(...part.items)
          data.next = part.next
        }
        setResult(data)
        check((current) =>
          current.filter((id) => data.items.some((item) => item.id === id))
        )
      } catch (e) {
        if (!c.signal.aborted) setError(String(e))
      } finally {
        if (!c.signal.aborted) setLoading(false)
      }
    }
    const timer = setTimeout(
      () => void load(),
      filters.q || filters.project ? 180 : 0
    )
    return () => {
      clearTimeout(timer)
      c.abort()
    }
  }, [ready, filters, rev])

  async function more() {
    if (!result?.next || loading) return
    setError("")
    const signal = request.current?.signal
    const params = filterParams(filters)
    params.set("cursor", result.next)
    setLoading(true)
    try {
      const data = await readJson<Result>(
        localUrl("/api/sessions/library", params),
        { signal }
      )
      if (!signal?.aborted) {
        pages.current++
        setResult({ ...data, items: [...result.items, ...data.items] })
      }
    } catch (e) {
      if (!signal?.aborted) setError(String(e))
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }

  async function update(ids: string[], change: LibraryEdit) {
    const listRequest = request.current
    await readJson(localUrl("/api/sessions/library"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids, change }),
    })
    if (change.field === "pin") return
    if (listRequest === request.current)
      setResult(
        (old) =>
          old && {
            ...old,
            items: old.items.flatMap((item) => {
              if (!ids.includes(item.id)) return [item]
              if (change.field === "alias") return [item]
              if (
                (change.field === "hidden" &&
                  change.value !== (filters.view === "hidden")) ||
                (change.field === "starred" &&
                  filters.view === "starred" &&
                  !change.value)
              )
                return []
              return [{ ...item, [change.field]: Number(change.value) }]
            }),
          }
      )
    if (
      (change.field === "hidden" ||
        (change.field === "starred" && filters.view === "starred")) &&
      listRequest === request.current &&
      !listRequest?.signal.aborted &&
      ids.includes(selection.current)
    ) {
      navigate("", 1, filters, true)
    }
    refresh((v) => v + 1)
  }

  async function bulk(action: "md" | "starred" | "hidden") {
    if (!checked.length || saving) return
    setBulkError("")
    setSaving(true)
    try {
      if (action === "md") {
        const controller = new AbortController()
        exporting.current = controller
        await downloadSessions(checked, controller.signal, progress)
      } else
        await update(checked, {
          field: action,
          value:
            action === "starred"
              ? filters.view !== "starred"
              : filters.view !== "hidden",
        })
      check([])
    } catch (e) {
      setBulkError(
        e instanceof DOMException && e.name === "AbortError"
          ? "导出已取消"
          : String(e)
      )
    } finally {
      exporting.current = null
      progress("")
      setSaving(false)
    }
  }

  const viewTitle =
    filters.view === "all"
      ? "全部会话"
      : filters.view === "starred"
        ? "收藏"
        : "已隐藏"

  // Group items by day for clean card-grouped rendering
  const dayGroups: { day: string; items: LibraryItem[] }[] = []
  for (const item of result?.items ?? []) {
    const day = archiveDay(item.updated)
    const last = dayGroups.at(-1)
    if (last && last.day === day) last.items.push(item)
    else dayGroups.push({ day, items: [item] })
  }

  return (
    <WorkbenchShell
      title="会话工作台"
      navGroups={navGroups}
      activeNavId={settings ? "settings" : filters.view}
      onSelectNav={(id) => {
        if (id === "settings") {
          setSettings(true)
          return
        }
        setSettings(false)
        filter({ view: id as LibraryView })
      }}
      topbarLeft={
        selected && !settings ? (
          <Button
            type="button"
            variant="ghost"
            className="h-8 gap-1.5 px-2.5 text-xs"
            onClick={() => {
              navigate("", 1, filters)
              focusList()
            }}
          >
            <ArrowLeft className="size-3.5" />
            返回会话库
          </Button>
        ) : settings ? (
          <Button
            type="button"
            variant="ghost"
            className="h-8 gap-1.5 px-2.5 text-xs"
            onClick={() => setSettings(false)}
          >
            <ArrowLeft className="size-3.5" />
            返回
          </Button>
        ) : null
      }
      topbarActions={
        !selected && !settings ? (
          <>
            <Button
              type="button"
              variant="outline"
              className="h-8 gap-1.5 px-3 text-xs"
              disabled={loading}
              aria-busy={loading}
              aria-label="刷新"
              onClick={() => refresh((v) => v + 1)}
            >
              <RefreshCw
                className={cn(
                  "size-3.5",
                  loading && "motion-safe:animate-spin"
                )}
              />
              <span className="max-sm:hidden">刷新</span>
            </Button>
            <Button
              type="button"
              variant={batch ? "secondary" : "outline"}
              className="h-8 px-3 text-xs"
              disabled={saving || (!batch && !result?.items.length)}
              onClick={() => {
                setBulkError("")
                setBatch(!batch)
                check([])
              }}
            >
              {batch ? "结束多选" : "多选"}
            </Button>
          </>
        ) : null
      }
    >
      {streamError && (
        <p role="status" className="px-4 py-1 text-xs">
          {streamError}
        </p>
      )}
      {exportProgress && (
        <div role="status" className="flex items-center gap-2 px-4 text-xs">
          {exportProgress}
          <Button
            size="xs"
            variant="outline"
            onClick={() => exporting.current?.abort()}
          >
            取消导出
          </Button>
        </div>
      )}
      {/* 会话列表 */}
      {!selected && !settings && (
        <main ref={scroll} className="wb-main overflow-y-auto">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <h1
              ref={listHeading}
              tabIndex={-1}
              className="text-xl font-semibold tracking-tight text-foreground outline-none"
            >
              {viewTitle}
            </h1>
            <WorkbenchSegmented
              ariaLabel="按来源筛选"
              value={filters.source || "all"}
              onChange={(v) => filter({ source: v === "all" ? "" : v })}
              options={[
                { value: "all", label: "全部来源" },
                ...Object.entries(labels).map(([value, label]) => ({
                  value,
                  label,
                })),
              ]}
            />
          </div>

          {/* 搜索与扩展筛选栏 */}
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <div className="relative max-w-md min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={searchBox}
                className="h-8 pr-8 pl-8 text-xs"
                placeholder="搜索标题、项目、预览或已索引对话…"
                aria-label="搜索全部会话"
                value={filters.q}
                onChange={(e) => filter({ q: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && filters.q) filter({ q: "" })
                }}
              />
              {filters.q && (
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  className="absolute top-1/2 right-1.5 -translate-y-1/2"
                  title="清除搜索"
                  aria-label="清除搜索"
                  onClick={() => {
                    filter({ q: "" })
                    searchBox.current?.focus()
                  }}
                >
                  <X className="size-3.5" />
                </Button>
              )}
            </div>

            <Button
              type="button"
              variant={filterOpen ? "secondary" : "outline"}
              className="h-8 gap-1.5 px-3 text-xs"
              aria-expanded={filterOpen}
              aria-controls="session-filters"
              onClick={() => setFilterOpen((v) => !v)}
            >
              <ChevronRight
                aria-hidden
                className={cn(
                  "size-3.5 transition-transform",
                  filterOpen && "rotate-90"
                )}
              />
              更多条件
              {activeFilterCount > 0 && (
                <span className="inline-flex size-4 items-center justify-center rounded-full bg-primary/15 text-[10px] font-semibold text-primary tabular-nums">
                  {activeFilterCount}
                </span>
              )}
            </Button>

            {filtered && (
              <Button
                type="button"
                variant="ghost"
                className="h-8 px-2.5 text-xs text-muted-foreground"
                onClick={() => filter({ ...defaults, view: filters.view })}
              >
                清除筛选
              </Button>
            )}
          </div>

          {/* 展开筛选区 */}
          {filterOpen && (
            <div
              id="session-filters"
              className="mb-5 grid gap-3 rounded-xl border bg-muted/25 p-3.5 sm:grid-cols-3"
            >
              <div className="grid gap-1.5">
                <label
                  htmlFor="session-source-filter"
                  className="text-xs font-medium text-muted-foreground"
                >
                  来源
                </label>
                <Select
                  value={filters.source || "all"}
                  onValueChange={(v) =>
                    filter({ source: v === "all" ? "" : v })
                  }
                >
                  <SelectTrigger
                    id="session-source-filter"
                    className="h-8 w-full bg-card text-xs"
                  >
                    {labels[filters.source] || "所有来源"}
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="all">所有来源</SelectItem>
                      {Object.entries(labels).map(([key, name]) => (
                        <SelectItem key={key} value={key}>
                          {name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
              <label className="grid gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  项目或目录
                </span>
                <Input
                  className="h-8 bg-card text-xs"
                  placeholder="输入项目名或路径"
                  aria-label="项目或目录"
                  value={filters.project}
                  onChange={(e) => filter({ project: e.target.value })}
                />
              </label>
              <label className="grid gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  更新自
                </span>
                <Input
                  type="date"
                  className="h-8 bg-card text-xs"
                  value={filters.since}
                  onChange={(e) => filter({ since: e.target.value })}
                />
              </label>
            </div>
          )}

          {filters.q && (
            <p className="mb-2 text-xs text-muted-foreground">
              检索标题、项目、近期预览和已索引正文。未读取的历史会话可能只有预览。
            </p>
          )}
          {result?.indexing && !!result.items.length && (
            <p role="status" className="mb-2 text-xs">
              正在同步会话索引…
            </p>
          )}
          {result &&
            !result.indexing &&
            result.sync.some((s) => s.lastError) && (
              <p role="alert" className="mb-2 text-xs text-destructive">
                部分来源未同步，请在索引设置中查看并重试。
              </p>
            )}
          {/* 批量操作条 */}
          {batch && (
            <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-primary/25 bg-primary/5 px-3.5 py-2 text-xs">
              <span role="status" className="mr-1 font-medium text-foreground">
                {checked.length
                  ? `已选 ${checked.length}${checked.length === 200 ? "（已达上限）" : ""} 项`
                  : "请选择要操作的会话"}
              </span>
              {(["starred", "hidden", "md"] as const).map((a, i) => (
                <Button
                  key={a}
                  type="button"
                  variant="outline"
                  className="h-7 bg-card px-2.5 text-xs"
                  disabled={!checked.length || saving}
                  onClick={() => void bulk(a)}
                >
                  {
                    [
                      filters.view === "starred" ? "取消收藏" : "收藏",
                      filters.view === "hidden" ? "恢复" : "隐藏",
                      "导出 Markdown",
                    ][i]
                  }
                </Button>
              ))}
            </div>
          )}

          {batch && bulkError && (
            <Alert className="mb-4 border-destructive/30 bg-destructive/5 text-destructive">
              <AlertDescription className="wrap-anywhere">
                {bulkError}
              </AlertDescription>
            </Alert>
          )}

          {error && (
            <Alert className="mb-4 border-destructive/30 bg-destructive/5 text-destructive">
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span className="wrap-anywhere">{error}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => refresh((v) => v + 1)}
                >
                  重新读取列表
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {loading && !result && (
            <WorkbenchLoading label="正在读取会话索引…" rows={5} />
          )}

          {result && !result.items.length && (
            <WorkbenchEmptyState
              title={
                result.indexing
                  ? "正在索引会话…"
                  : filtered
                    ? "没有符合条件的会话"
                    : filters.view === "starred"
                      ? "还没有收藏的会话"
                      : filters.view === "hidden"
                        ? "没有已隐藏的会话"
                        : "会话库为空"
              }
              description={
                result.indexing
                  ? "索引完成后会自动刷新列表。"
                  : filtered
                    ? "尝试调整搜索关键词或筛选条件。"
                    : filters.view === "all"
                      ? "前往「索引设置」配置要扫描的本地会话来源。"
                      : undefined
              }
              action={
                !result.indexing &&
                (filtered ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-8 px-3 text-xs"
                    onClick={() => filter({ ...defaults, view: filters.view })}
                  >
                    清除筛选
                  </Button>
                ) : filters.view === "all" ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-8 px-3 text-xs"
                    onClick={() => setSettings(true)}
                  >
                    管理索引来源
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-8 px-3 text-xs"
                    onClick={() => filter({ view: "all" })}
                  >
                    查看全部会话
                  </Button>
                ))
              }
            />
          )}

          {dayGroups.length > 0 && (
            <div className="space-y-6">
              {dayGroups.map(({ day, items }) => (
                <section key={day}>
                  <h2 className="mb-2 px-1 text-xs font-medium text-muted-foreground tabular-nums">
                    {day}
                  </h2>
                  <div className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border bg-card">
                    {items.map((s) => {
                      const excerpt = requestParts(s.preview).request
                      const showExcerpt =
                        Boolean(excerpt) &&
                        excerpt !== s.title &&
                        !s.title.startsWith(excerpt)
                      const isChecked = checked.includes(s.id)
                      const isActive = !batch && s.id === selected
                      return (
                        <button
                          data-session={s.id}
                          key={s.id}
                          type="button"
                          disabled={
                            batch &&
                            (saving || (checked.length >= 200 && !isChecked))
                          }
                          aria-pressed={batch ? isChecked : undefined}
                          aria-current={isActive ? "page" : undefined}
                          onClick={(event) => {
                            if (batch) {
                              check((ids) =>
                                ids.includes(s.id)
                                  ? ids.filter((id) => id !== s.id)
                                  : [...ids, s.id]
                              )
                              return
                            }
                            lastRow.current = event.currentTarget
                            navigate(s.id, s.hit || 1, filters)
                          }}
                          className={cn(
                            "flex w-full cursor-pointer flex-col gap-1.5 px-4 py-3 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:flex-row sm:items-center sm:justify-between sm:gap-5",
                            isChecked ? "bg-primary/5" : "hover:bg-muted/40"
                          )}
                        >
                          <span className="flex min-w-0 flex-1 flex-col gap-0.5 overflow-hidden">
                            <span
                              title={s.title}
                              className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-foreground"
                            >
                              {batch && (
                                <span
                                  aria-hidden
                                  className={cn(
                                    "inline-grid size-4 shrink-0 place-items-center rounded border bg-card",
                                    isChecked
                                      ? "border-primary bg-primary text-primary-foreground"
                                      : "border-input"
                                  )}
                                >
                                  {isChecked && <Check className="size-3" />}
                                </span>
                              )}
                              {s.starred ? (
                                <Star className="size-3.5 shrink-0 fill-status-warning text-status-warning" />
                              ) : null}
                              <span className="min-w-0 truncate">
                                {s.title}
                              </span>
                            </span>
                            {showExcerpt && (
                              <span className="min-w-0 truncate text-xs text-muted-foreground">
                                {excerpt}
                              </span>
                            )}
                          </span>
                          <span className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground tabular-nums sm:w-[230px] sm:justify-end">
                            <span className="inline-flex h-5 items-center rounded-md bg-muted px-2 text-[11px] font-medium text-foreground/80">
                              {labels[s.source] || s.source}
                            </span>
                            {s.project && (
                              <span
                                title={s.project}
                                className="max-w-[100px] truncate text-right"
                              >
                                {s.project}
                              </span>
                            )}
                            <time
                              dateTime={s.updated}
                              title={new Date(s.updated).toLocaleString(
                                "zh-CN"
                              )}
                              className="w-11 shrink-0 text-right"
                            >
                              {displayTime(s.updated).split(" ").at(-1)}
                            </time>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}

          {result?.next && (
            <div className="mt-6 flex justify-center">
              <Button
                type="button"
                variant="outline"
                className="h-8 px-4 text-xs"
                disabled={loading}
                onClick={() => void more()}
              >
                {loading ? "正在加载…" : "加载更多会话"}
              </Button>
            </div>
          )}
        </main>
      )}

      {selected &&
        !settings &&
        !result &&
        (error ? (
          <div role="alert" className="p-4">
            {error}
            <Button onClick={() => refresh((n) => n + 1)}>重新读取</Button>
          </div>
        ) : (
          <WorkbenchLoading label="正在读取会话…" rows={4} />
        ))}
      {/* 会话详情阅读器 */}
      {selected && !settings && result && (
        <div className="flex min-h-0 flex-1 flex-col">
          <TranscriptReader
            key={selected + ":" + anchor + ":" + policyEpoch}
            changeSeq={changeSeq}
            allowTools={result.allowToolDetail}
            hit={result.items.find(
              (item) => item.id === selected && item.hit === anchor
            )}
            query={filters.q}
            onSettings={() => setSettings(true)}
            id={selected}
            anchor={anchor}
            onBack={() => {
              navigate("", 1, filters)
              focusList()
            }}
            onEdit={(id, change) => update([id], change)}
          />
        </div>
      )}

      {/* 索引设置 */}
      {settings && (
        <IndexSettings
          sync={result?.sync ?? []}
          indexing={Boolean(result?.indexing || status?.indexing)}
          onClose={() => setSettings(false)}
          onScan={() => refresh((v) => v + 1)}
          onSaved={() => filter({})}
        />
      )}
    </WorkbenchShell>
  )
}
