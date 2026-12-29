"use client"
import {
  lazy,
  memo,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { Button } from "@/ui/button"
import { WorkbenchSegmented, WorkbenchStatusDot } from "@/ui/workbench-shell"
import {
  MoreHorizontal,
  ChevronRight,
  Copy,
  Pin,
  Search,
  X,
} from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/ui/dropdown-menu"
import { Input } from "@/ui/input"
import { WorkbenchLoading } from "@/ui/workbench-shell"
import { renderTranscriptMarkdown } from "@/workbench/markdown-renderer"
import type { LibraryEdit, TranscriptPage, LibraryItem } from "./library-types"
import {
  sessionPath,
  requestParts,
  displayTime,
  localUrl,
  readJson,
  sourceLabels,
} from "./library-client"
const Activity = lazy(() =>
  import("./SessionActivity").then((m) => ({ default: m.SessionActivity }))
)
const Body = memo(function Body({
  text,
  query = "",
}: {
  text: string
  query?: string
}) {
  const root = useRef<HTMLDivElement>(null)
  const html = useMemo(
    () => ({ __html: renderTranscriptMarkdown(text) }),
    [text]
  )
  useEffect(() => {
    const el = root.current
    if (!el) return
    const buttons = Array.from(el.querySelectorAll("pre"), (pre) => {
      const button = document.createElement("button")
      button.type = "button"
      button.className = "text-xs text-muted-foreground"
      button.textContent = "复制代码"
      button.onclick = async () => {
        try {
          await navigator.clipboard.writeText(pre.textContent || "")
          button.textContent = "已复制"
        } catch {
          button.textContent = "复制失败"
        }
      }
      pre.before(button)
      return button
    })
    const marks: HTMLElement[] = []
    if (query) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      const nodes: Text[] = []
      while (walker.nextNode()) {
        const node = walker.currentNode as Text
        if (!node.parentElement?.closest("button")) nodes.push(node)
      }
      const needle = query.toLocaleLowerCase()
      for (const node of nodes) {
        const original = node.data,
          lower = original.toLocaleLowerCase()
        let idx = lower.indexOf(needle)
        if (idx < 0) continue
        const fragment = document.createDocumentFragment()
        let from = 0
        while (idx >= 0) {
          fragment.append(original.slice(from, idx))
          const mark = document.createElement("mark")
          mark.textContent = original.slice(idx, idx + needle.length)
          marks.push(mark)
          fragment.append(mark)
          from = idx + needle.length
          idx = lower.indexOf(needle, from)
        }
        fragment.append(original.slice(from))
        node.replaceWith(fragment)
      }
    }
    return () => {
      buttons.forEach((b) => b.remove())
      marks.forEach((m) => m.replaceWith(m.textContent || ""))
      el.normalize()
    }
  }, [html, query])
  return (
    <div
      ref={root}
      className="v2-comment-md min-w-0 text-[15px] leading-7 wrap-anywhere"
      dangerouslySetInnerHTML={html}
    />
  )
})

function ProcessReplies({
  count,
  initiallyOpen,
  children,
}: {
  count: number
  initiallyOpen: boolean
  children: () => React.ReactNode
}) {
  const [open, setOpen] = useState(initiallyOpen)
  return (
    <details
      className="session-progress"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="reader-disclosure">
        <ChevronRight aria-hidden />
        过程回复 · {count} 条
      </summary>
      {open && children()}
    </details>
  )
}

export function TranscriptReader({
  id,
  anchor,
  onEdit,
  hit,
  query,
  allowTools,
  changeSeq,
  onSettings,
}: {
  hit?: LibraryItem
  query: string
  allowTools: boolean
  changeSeq: number
  onSettings: () => void
  id: string
  anchor: number
  onBack?: () => void
  onEdit: (id: string, change: LibraryEdit) => Promise<void>
}) {
  const [page, setPage] = useState<TranscriptPage>()
  const [start, setStart] = useState(anchor)
  const titleRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true })
  }, [id])
  const [initialHit] = useState(() =>
    hit?.hit ? { revision: hit.revision, query } : undefined
  )
  const [find, setFind] = useState(initialHit?.query ?? "")
  const [seen, setSeen] = useState(changeSeq)
  const [fresh, force] = useState(false)
  const [expected, expect] = useState("")
  function reload() {
    expect("")
    setNotice("")
    setSelectedCallId("")
    setLayer("L1")
    force(true)
    refresh((n) => n + 1)
  }
  const [search, setSearch] = useState(initialHit?.query ?? "")
  const [rev, refresh] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  const [completion, setCompletion] = useState({ key: "", error: "" })
  const [notice, setNotice] = useState("")
  const [layer, setLayer] = useState<"L1" | "L2" | "L3">("L1")
  const [selectedCallId, setSelectedCallId] = useState("")
  const [writing, setWriting] = useState(false)
  const [edit, setEdit] = useState(false)
  const [alias, setAlias] = useState("")
  const req = useRef<AbortController | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const end = useRef(false)
  const latestSeq = useRef(changeSeq)
  useEffect(() => {
    latestSeq.current = changeSeq
  }, [changeSeq])
  const requestKey = JSON.stringify([id, start, anchor, search, rev])
  const busy = completion.key !== requestKey || loadingMore
  const searching = find.trim() !== search || completion.key !== requestKey
  const error = completion.key === requestKey ? completion.error : ""
  const path = "/api/sessions/library"
  const [downloading, setDownloading] = useState(false)
  async function download(format: "md" | "html") {
    if (!page || downloading) return
    setDownloading(true)
    try {
      const url = localUrl(
        path,
        new URLSearchParams({
          id,
          export: format,
          mode: "focus",
          revision: page.revision,
        })
      )
      const response = await fetch(url, { cache: "no-store" })
      if (!response.ok)
        throw new Error((await response.json()).error || "导出失败")
      const href = URL.createObjectURL(await response.blob())
      const link = document.createElement("a")
      link.href = href
      link.download = id.replace(/[^\w.-]/g, "-") + "." + format
      link.click()
      setTimeout(() => URL.revokeObjectURL(href), 30000)
    } catch (e) {
      setNotice(String(e))
    } finally {
      setDownloading(false)
    }
  }
  useEffect(() => () => req.current?.abort(), [])
  useEffect(() => {
    const t = setTimeout(() => setSearch(find.trim()), 200)
    return () => clearTimeout(t)
  }, [find])
  useEffect(() => {
    req.current?.abort()
    const c = new AbortController()
    req.current = c
    const params = new URLSearchParams({
      id,
      start: String(start),
      find: search,
      mode: "focus",
    })
    const seq = latestSeq.current
    if (fresh) params.set("refresh", "1")
    if (expected) params.set("revision", expected)
    if (initialHit && anchor === start && search === initialHit.query) {
      params.set("hitQuery", search)
      params.set("hitRevision", initialHit.revision ?? "")
    }
    if (end.current) params.set("latest", "1")
    void readJson<TranscriptPage>(localUrl(path, params), { signal: c.signal })
      .then(async (p) => {
        if (c.signal.aborted) return
        if (p.missingHit)
          setNotice("原搜索位置已变化，未找到相同正文，已从头打开。")
        const target = p.relocated ?? start
        if (p.relocated && p.relocated !== start) {
          const url = new URL(location.href)
          url.searchParams.set("message", String(target))
          history.replaceState(history.state, "", url)
          expect(p.revision)
          setStart(target)
          return
        }
        const match = p.messages.find((m) => p.matches.includes(m.ordinal))
        if (match?.clipped) {
          const data = await readJson<{ text: string }>(
            localUrl(
              path,
              new URLSearchParams({
                id,
                body: String(match.ordinal),
                revision: p.revision,
              })
            ),
            { signal: c.signal }
          )
          if (c.signal.aborted) return
          match.text = data.text
          match.clipped = 0
        }
        setPage(p)
        setSeen(seq)
        setLoadingMore(false)
        setCompletion({ key: requestKey, error: "" })
        requestAnimationFrame(() => {
          if (c.signal.aborted || !scroll.current) return
          const node = scroll.current
          node.scrollTop = end.current ? node.scrollHeight : 0
          if (match)
            requestAnimationFrame(() => {
              if (!c.signal.aborted)
                node
                  .querySelector('[data-message="' + match.ordinal + '"] mark')
                  ?.scrollIntoView({ block: "center" })
            })
        })
      })
      .catch((e) => {
        if (!c.signal.aborted) {
          setLoadingMore(false)
          setCompletion({ key: requestKey, error: e.message })
        }
      })
    return () => {
      c.abort()
      req.current?.abort()
    }
  }, [id, path, start, search, requestKey, expected, initialHit, anchor, fresh])
  function jump(n: number) {
    expect(page?.revision ?? "")
    const url = new URL(location.href)
    url.searchParams.set("message", String(n))
    history.replaceState(history.state, "", url)
    end.current = false
    setStart(n)
    refresh((v) => v + 1)
  }
  async function more() {
    if (!page?.next || busy) return
    const c = new AbortController()
    req.current?.abort()
    req.current = c
    setLoadingMore(true)
    try {
      const p = await readJson<TranscriptPage>(
        localUrl(
          path,
          new URLSearchParams({
            id,
            start: String(page.next),
            revision: page.revision,
            mode: "focus",
            find: search,
          })
        ),
        { signal: c.signal }
      )
      if (!c.signal.aborted)
        setPage((current) =>
          current?.revision === p.revision
            ? {
                ...p,
                pins: current.pins,
                messages: [...current.messages, ...p.messages],
              }
            : current
        )
    } catch (e) {
      if (!c.signal.aborted)
        setCompletion({ key: requestKey, error: String(e) })
    } finally {
      if (!c.signal.aborted) setLoadingMore(false)
    }
  }
  async function change(op: LibraryEdit) {
    if (writing) return
    setWriting(true)
    try {
      await onEdit(id, op)
      if (op.field === "pin")
        setPage(
          (p) =>
            p && {
              ...p,
              messages: p.messages.map((m) =>
                m.ordinal === op.ordinal
                  ? { ...m, pinned: Number(op.value) }
                  : m
              ),
              pins: op.value
                ? [...new Set([...p.pins, op.ordinal])]
                : p.pins.filter((n) => n !== op.ordinal),
            }
        )
      else if (op.field === "alias") {
        setEdit(false)
        refresh((v) => v + 1)
      } else refresh((v) => v + 1)
    } catch (e) {
      setNotice(String(e))
    } finally {
      setWriting(false)
    }
  }
  async function copy(s: string) {
    try {
      await navigator.clipboard.writeText(s)
      setNotice("已复制")
    } catch {
      setNotice("复制失败，请检查剪贴板权限。")
    }
  }
  async function fullBody(ordinal: number, copyOnly = false) {
    if (!page) return
    try {
      const { text } = await readJson<{ text: string }>(
        localUrl(
          path,
          new URLSearchParams({
            id,
            body: String(ordinal),
            revision: page.revision,
          })
        )
      )
      if (copyOnly) await copy(text)
      else
        setPage((p) =>
          p?.revision === page.revision
            ? {
                ...p,
                messages: p.messages.map((m) =>
                  m.ordinal === ordinal ? { ...m, text, clipped: 0 } : m
                ),
              }
            : p
        )
    } catch (e) {
      setNotice(String(e))
    }
  }
  function renderMessage(page: TranscriptPage, i: number) {
    const m = page.messages[i]
    if (m.activity || !m.text.trim()) return null
    const { context, request } =
      m.role === "user"
        ? requestParts(m.text)
        : { context: "", request: m.text }
    return (
      <article
        key={m.ordinal}
        data-message={m.ordinal}
        data-role={m.role}
        className={
          "mb-4 rounded-lg px-4 py-3 " +
          (m.role === "user" ? "bg-muted/45" : "bg-card") +
          (search && page.matches.includes(m.ordinal)
            ? " ring-2 ring-primary/50"
            : "")
        }
      >
        <div className="reader-byline">
          <strong>{m.role === "user" ? "提问" : "回复"}</strong>
          {(i === 0 || page.messages[i - 1].turn !== m.turn) && (
            <span>第 {m.turn} 轮</span>
          )}
          <time className="text-muted-foreground" dateTime={m.timestamp}>
            {displayTime(m.timestamp)}
          </time>
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto"
            aria-label="复制消息"
            title="复制消息"
            onClick={() =>
              void (m.clipped ? fullBody(m.ordinal, true) : copy(m.text))
            }
          >
            <Copy />
          </Button>
          <Button
            size="xs"
            variant={m.pinned ? "secondary" : "ghost"}
            disabled={writing}
            title={m.pinned ? "取消固定" : "固定消息"}
            aria-label={m.pinned ? "取消固定" : "固定消息"}
            aria-pressed={!!m.pinned}
            onClick={() =>
              void change({
                field: "pin",
                ordinal: m.ordinal,
                revision: page.revision,
                value: !m.pinned,
              })
            }
          >
            <Pin />
          </Button>
        </div>
        {context ? (
          <>
            {request && <Body text={request} query={search} />}
            <details
              open={
                (!!search &&
                  context.toLowerCase().includes(search.toLowerCase())) ||
                undefined
              }
              className="mt-2"
            >
              <summary className="reader-disclosure">
                <ChevronRight aria-hidden />
                附带的会话上下文
              </summary>
              <Body text={context} query={search} />
            </details>
          </>
        ) : (
          <Body text={m.text} query={search} />
        )}
        {!!m.clipped && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void fullBody(m.ordinal)}
          >
            展开完整正文
          </Button>
        )}
        {!!m.tools?.length && (
          <ul className="mt-2 border-l pl-3 text-xs text-muted-foreground">
            {m.tools.map((tool, index) => (
              <li key={index}>
                {tool.name} ·{" "}
                {tool.status === "error"
                  ? "失败"
                  : tool.status === "ok"
                    ? "完成"
                    : "已调用"}
              </li>
            ))}
          </ul>
        )}
      </article>
    )
  }
  const s = page?.session
  return (
    <section className="session-reader flex min-h-0 min-w-0 flex-1 flex-col bg-card">
      <header className="session-masthead shrink-0 border-b bg-card px-3 py-2 sm:px-7 sm:py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 grow basis-64">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2
                ref={titleRef}
                tabIndex={-1}
                className="line-clamp-2 text-lg leading-tight font-semibold tracking-tight wrap-anywhere text-foreground outline-none sm:text-xl"
                title={s?.title}
              >
                {s?.title || (error ? "无法读取会话" : "正在读取对话…")}
              </h2>
              {s?.partial ? (
                <WorkbenchStatusDot
                  tone="warning"
                  label={`部分历史 · ${page?.partialReason || "已截断"}`}
                />
              ) : null}
            </div>
            <div
              className="mt-1 truncate text-xs text-muted-foreground"
              title={s?.project}
            >
              {s
                ? [
                    sourceLabels[s.source] || s.source,
                    s.project,
                    displayTime(s.updated),
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : "会话"}
            </div>
          </div>

          <div className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:flex sm:w-auto sm:max-w-full sm:flex-wrap">
            <WorkbenchSegmented
              className={
                (layer === "L1" ? "max-sm:col-span-full " : "") +
                "min-w-0 max-sm:justify-between max-sm:overflow-x-auto max-sm:[&>button]:flex-1 max-sm:[&>button]:px-1"
              }
              ariaLabel="会话层级切换"
              value={layer}
              onChange={(v) => {
                if (v !== "L3") setSelectedCallId("")
                setLayer(v as "L1" | "L2" | "L3")
              }}
              options={[
                { value: "L1", label: "L1 对话" },
                { value: "L2", label: "L2 执行记录" },
                { value: "L3", label: "L3 工具详情" },
              ]}
            />
            {layer === "L1" && (
              <div className="relative min-w-0 sm:w-52">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  className="h-8 pr-7 pl-8 text-xs"
                  placeholder="在对话中查找…"
                  aria-label="在对话中查找"
                  value={find}
                  onChange={(e) => setFind(e.target.value)}
                />
                {find && (
                  <button
                    type="button"
                    aria-label="清除查找"
                    onClick={() => setFind("")}
                    className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>
            )}
            {s && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      size="icon"
                      variant="outline"
                      className="max-sm:col-start-2"
                      aria-label="更多会话操作"
                      title="更多会话操作"
                    />
                  }
                >
                  <MoreHorizontal className="size-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onClick={() => {
                      setAlias(s.alias)
                      setEdit(true)
                    }}
                  >
                    设置别名
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() =>
                      void change({ field: "starred", value: !s.starred })
                    }
                  >
                    {s.starred ? "取消收藏" : "收藏会话"}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() =>
                      void change({ field: "hidden", value: !s.hidden })
                    }
                  >
                    {s.hidden ? "恢复会话" : "从列表隐藏"}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={downloading}
                    onClick={() => void download("md")}
                  >
                    导出 Markdown
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={downloading}
                    onClick={() => void download("html")}
                  >
                    导出离线 HTML
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => void copy(location.origin + sessionPath(id))}
                  >
                    复制会话链接
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => void copy(id)}>
                    复制 ID
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() =>
                      void copy(
                        "请通过 session-workbench 读取会话 " +
                          id +
                          " 的大纲与结论"
                      )
                    }
                  >
                    复制交接短句
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
        {edit && (
          <form
            className="mt-3 flex items-end gap-2 border-t pt-3"
            onSubmit={(e) => {
              e.preventDefault()
              void change({ field: "alias", value: alias })
            }}
          >
            <label className="grid min-w-0 flex-1 gap-1 text-xs">
              会话别名
              <Input
                autoFocus
                disabled={writing}
                aria-label="会话别名"
                maxLength={120}
                className="h-8 text-xs"
                value={alias}
                onChange={(e) => setAlias(e.target.value)}
              />
            </label>
            <Button
              disabled={writing}
              type="submit"
              className="h-8 px-3 text-xs"
            >
              {writing ? "正在保存…" : "保存"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="h-8 px-3 text-xs"
              disabled={writing}
              onClick={() => setEdit(false)}
            >
              取消
            </Button>
          </form>
        )}
      </header>
      {(page?.stale ||
        changeSeq !== seen ||
        layer !== "L1" ||
        notice.includes("刷新")) && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 border-b px-4 py-1 text-xs"
        >
          {page?.stale
            ? page.staleRefreshing
              ? "正在刷新，当前显示缓存"
              : "来源读取失败，当前显示缓存"
            : changeSeq !== seen
              ? "会话有更新"
              : ""}
          <Button size="xs" variant="outline" disabled={busy} onClick={reload}>
            刷新对话
          </Button>
        </div>
      )}
      {downloading && (
        <div className="px-4 py-1 text-xs" role="status">
          正在准备导出…
        </div>
      )}
      {notice && (
        <div className="flex items-center justify-between gap-2 bg-muted px-4 py-1 text-sm">
          <span role="status" className="wrap-anywhere">
            {notice}
          </span>
          <Button variant="ghost" size="sm" onClick={() => setNotice("")}>
            关闭
          </Button>
        </div>
      )}
      {layer !== "L1" && page ? (
        <Suspense
          fallback={
            <div className="p-6 sm:p-8">
              <WorkbenchLoading label={`正在加载 ${layer}…`} rows={4} />
            </div>
          }
        >
          <Activity
            selectedId={id}
            key={page.revision}
            revision={page.revision}
            mode={layer}
            allowTools={allowTools}
            onSettings={onSettings}
            initialCallId={selectedCallId}
            onSelectCall={(callId) => {
              setSelectedCallId(callId)
              setLayer("L3")
            }}
            onRead={(n) => {
              setLayer("L1")
              jump(n)
            }}
          />
        </Suspense>
      ) : (
        <>
          {!!page?.pins.length && (
            <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b px-4 py-1 text-xs whitespace-nowrap">
              <Pin className="size-3 shrink-0" />
              已固定
              {page.pins.map((n) => (
                <Button
                  key={n}
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => {
                    setFind("")
                    setSearch("")
                    jump(n)
                  }}
                >
                  消息 {n}
                </Button>
              ))}
            </div>
          )}
          {find.trim() && page && (!error || searching) && (
            <div className="flex items-center gap-2 border-b bg-muted/25 px-5 py-1.5 text-xs text-muted-foreground sm:px-7">
              <span role="status">
                {searching ? "正在查找…" : `${page.matches.length} 条匹配消息`}
              </span>
              {!searching && page.matches.length > 0 && (
                <>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      jump(
                        page.matches.filter((n) => n < start).at(-1) ??
                          page.matches.at(-1)!
                      )
                    }
                  >
                    上一条
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      jump(
                        page.matches.find((n) => n > start) ?? page.matches[0]
                      )
                    }
                  >
                    下一条
                  </Button>
                </>
              )}
            </div>
          )}
          {error && (
            <div role="alert" className="p-3 text-sm">
              {error}{" "}
              <Button size="sm" variant="outline" onClick={reload}>
                重新读取
              </Button>
            </div>
          )}
          <div
            ref={scroll}
            className="min-h-0 flex-1 overflow-auto px-5 py-6 sm:px-8 sm:py-8"
            aria-busy={busy}
          >
            <div className="session-paper mx-auto max-w-[48rem]">
              {start > 1 && (
                <Button variant="ghost" size="sm" onClick={() => jump(1)}>
                  从头阅读
                </Button>
              )}
              {!page && !error && (
                <div role="status" className="reader-placeholder">
                  <span className="sr-only">正在读取对话正文</span>
                  <div aria-hidden />
                  <div aria-hidden />
                  <div aria-hidden />
                </div>
              )}
              {page &&
                page.messages.map((m, i) => {
                  if (
                    !search &&
                    m.role === "assistant" &&
                    page.messages[i + 1]?.role === "assistant" &&
                    page.messages[i + 1]?.turn === m.turn
                  ) {
                    if (
                      i > 0 &&
                      page.messages[i - 1].role === "assistant" &&
                      page.messages[i - 1].turn === m.turn
                    )
                      return null
                    let last = i + 1
                    while (
                      page.messages[last + 1]?.role === "assistant" &&
                      page.messages[last + 1]?.turn === m.turn
                    )
                      last++
                    return (
                      <ProcessReplies
                        key={m.ordinal}
                        count={last - i}
                        initiallyOpen={start === m.ordinal && start > 1}
                      >
                        {() =>
                          page.messages
                            .slice(i, last)
                            .map((_, offset) => renderMessage(page, i + offset))
                        }
                      </ProcessReplies>
                    )
                  }
                  return renderMessage(page, i)
                })}
              {page && !page.messages.length && (
                <p className="text-sm text-muted-foreground">
                  此处暂无问答正文。
                  <Button
                    size="sm"
                    variant="link"
                    onClick={() => setLayer("L2")}
                  >
                    查看 L2 执行记录
                  </Button>
                </p>
              )}
              {page?.messages.at(-1)?.role === "user" && !page?.next && (
                <p className="text-sm text-muted-foreground">
                  尚无已索引的助手回复
                </p>
              )}
              {page?.next && (
                <Button
                  disabled={busy}
                  onClick={() => void more()}
                  variant="outline"
                >
                  {busy ? "正在读取…" : "继续阅读"}
                </Button>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  )
}
