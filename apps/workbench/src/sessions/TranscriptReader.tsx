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
import {
  WorkbenchSegmented,
  WorkbenchStatusDot,
} from "@/ui/workbench-shell"
import { cn } from "cn"
import {
  MoreHorizontal,
  ChevronRight,
  Copy,
  Pin,
} from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuSeparator,
} from "@/ui/dropdown-menu"
import { Input } from "@/ui/input"
import { renderTranscriptMarkdown } from "@/workbench/markdown-renderer"
import type { LibraryEdit, TranscriptPage } from "./library-types"
import {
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
}: {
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
  const [find, setFind] = useState("")
  const [search, setSearch] = useState("")
  const [rev, refresh] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  const [completion, setCompletion] = useState({ key: "", error: "" })
  const [notice, setNotice] = useState("")
  const [toolsOpen, setToolsOpen] = useState(false)
  const [activity, setActivity] = useState(false)
  const [writing, setWriting] = useState(false)
  const [edit, setEdit] = useState(false)
  const [alias, setAlias] = useState("")
  const [follow, setFollow] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const req = useRef<AbortController | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const end = useRef(false)
  const requestKey = JSON.stringify([id, start, anchor, search, rev, expanded])
  const busy = completion.key !== requestKey || loadingMore
  const error = completion.key === requestKey ? completion.error : ""
  const path = "/api/sessions/library"
  function exportUrl(format: string) {
    return localUrl(
      path,
      new URLSearchParams({
        id,
        export: format,
        mode: expanded ? "all" : "focus",
      })
    )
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
      mode: expanded ? "all" : "focus",
    })
    if (end.current) params.set("latest", "1")
    void readJson<TranscriptPage>(localUrl(path, params), { signal: c.signal })
      .then((p) => {
        if (c.signal.aborted) return
        setPage(p)
        setLoadingMore(false)
        setCompletion({ key: requestKey, error: "" })
        requestAnimationFrame(() => {
          if (!c.signal.aborted && scroll.current)
            scroll.current.scrollTop = end.current
              ? scroll.current.scrollHeight
              : 0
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
  }, [id, path, start, search, requestKey, expanded])
  useEffect(() => {
    if (!follow) return
    const t = setInterval(() => {
      if (!document.hidden) {
        end.current = true
        refresh((v) => v + 1)
      }
    }, 12000)
    return () => clearInterval(t)
  }, [follow])
  function jump(n: number) {
    const url = new URL(location.href)
    url.searchParams.set("message", String(n))
    history.replaceState(history.state, "", url)
    end.current = false
    setFollow(false)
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
            mode: expanded ? "all" : "focus",
            find: search,
          })
        ),
        { signal: c.signal }
      )
      if (!c.signal.aborted)
        setPage({ ...p, messages: [...page.messages, ...p.messages] })
    } catch (e) {
      if (!c.signal.aborted) setCompletion({ key: requestKey, error: String(e) })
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
    const { context, request } =
      m.role === "user"
        ? requestParts(m.text)
        : { context: "", request: m.text }
    return (
      <article
        key={m.ordinal}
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
                expanded ||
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
        ) : m.activity ? (
          <span className="text-sm text-muted-foreground">
            <Button size="sm" variant="link" onClick={() => setActivity(true)}>
              查看执行过程
            </Button>
          </span>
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
      <header className="session-masthead border-b bg-card px-5 py-4 sm:px-7">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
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

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <WorkbenchSegmented
              ariaLabel="会话视图切换"
              value={activity ? "activity" : "transcript"}
              onChange={(v) => setActivity(v === "activity")}
              options={[
                { value: "transcript", label: "对话" },
                { value: "activity", label: "执行详情" },
              ]}
            />
            {!activity && (
              <Button
                type="button"
                variant={toolsOpen ? "secondary" : "outline"}
                className="h-8 gap-1.5 px-3 text-xs"
                aria-expanded={toolsOpen}
                onClick={() => setToolsOpen((v) => !v)}
              >
                <ChevronRight
                  aria-hidden
                  className={cn(
                    "size-3.5 transition-transform",
                    toolsOpen && "rotate-90"
                  )}
                />
                查找与导航
              </Button>
            )}
            {s && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      size="icon"
                      variant="outline"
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
                    render={<a download href={exportUrl("md")} />}
                  >
                    导出 Markdown
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    render={<a download href={exportUrl("html")} />}
                  >
                    导出离线 HTML
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() =>
                      void copy(
                        location.origin + "/sessions/" + encodeURIComponent(id)
                      )
                    }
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
      {activity ? (
        <Suspense fallback={<p className="p-4">正在读取执行详情…</p>}>
          <Activity
            selectedId={id}
            onRead={(n) => {
              setActivity(false)
              jump(n)
            }}
          />
        </Suspense>
      ) : (
        <>
          {toolsOpen && (
            <div className="flex flex-wrap items-center gap-2 border-b bg-card px-4 py-2 text-xs md:px-6">
              <Input
                autoFocus
                className="h-8 w-40 max-w-full"
                placeholder="在对话中查找"
                aria-label="在对话中查找"
                value={find}
                onChange={(e) => setFind(e.target.value)}
              />
              {search && page && (
                <>
                  <span>{page.matches.length} 条匹配消息</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy || !page.matches.length}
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
                    size="sm"
                    variant="ghost"
                    disabled={busy || !page.matches.length}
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
              <select
                aria-label="按提问跳转"
                disabled={!page?.prompts.length}
                className="h-8 max-w-48 min-w-0 rounded-lg border bg-card px-2"
                value=""
                onChange={(e) => jump(Number(e.target.value))}
              >
                <option value="">按提问跳转</option>
                {page?.prompts.map((p, i) => (
                  <option key={p.ordinal} value={p.ordinal}>
                    {i + 1}. {requestParts(p.label).request || "查看提问"}
                  </option>
                ))}
              </select>
              {!!page?.pins.length && (
                <select
                  className="h-8 max-w-40 rounded-lg border bg-card px-2"
                  aria-label="已固定消息"
                  value=""
                  onChange={(e) => jump(Number(e.target.value))}
                >
                  <option value="">已固定消息</option>
                  {page.pins.map((n) => (
                    <option value={n} key={n}>
                      消息 #{n}
                    </option>
                  ))}
                </select>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="outline" />}>
                  阅读选项
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuCheckboxItem
                    value="expanded"
                    checked={expanded}
                    onCheckedChange={(value) => setExpanded(value === true)}
                  >
                    显示过程记录
                  </DropdownMenuCheckboxItem>
                  <DropdownMenuCheckboxItem
                    value="follow"
                    checked={follow}
                    onCheckedChange={(value) => {
                      const active = value === true
                      setFollow(active)
                      end.current = active
                      if (active) refresh((v) => v + 1)
                    }}
                  >
                    跟随最新
                  </DropdownMenuCheckboxItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
          {error && (
            <div role="alert" className="p-3 text-sm">
              {error}{" "}
              <Button
                size="sm"
                variant="outline"
                onClick={() => refresh((v) => v + 1)}
              >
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
                    !expanded &&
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
                    onClick={() => setActivity(true)}
                  >
                    查看执行过程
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
