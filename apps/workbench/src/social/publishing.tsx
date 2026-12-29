"use client"

import { useIncoming } from "@/workbench/transfer-actions"
import { useCallback, useEffect, useRef, useState } from "react"
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Plus,
  Send,
} from "lucide-react"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Skeleton } from "@/ui/skeleton"
import { notifyToast } from "@/workbench/plugin-client"
import { PLATFORM_LABEL, type Root } from "./types"
import {
  AccountTools,
  localTime,
  post,
  PublicationEditor,
  selectClass,
  type Target,
  type Queue,
  type Work,
} from "./publication-editor"

type Delivery = Target & {
  workId?: string
  workRevision?: number
  receipt?: string
  evidence?: string
  checkAt?: string
  startedAt?: string
  id: string
  planId: string
  name: string
  revision: number
  state: string
  link?: string
  publishedAt?: string
  events: { state: string; message: string; at: string }[]
}
type Page = Queue & { items: Delivery[]; works: Work[] }
const states: Record<string, string> = {
  rejected: "未通过或已撤销",
  queued: "已排期",
  ready: "预检通过",
  verifying: "核对中",
  preparing: "预检中",
  running: "执行中",
  awaiting_qr: "等待管理员扫码",
  missed: "已错过",
  failed: "未提交",
  manual: "待手动发布",
  needs_review: "待核对",
  scheduled_remote: "平台已排期",
  prepared: "已填写检查",
  checked: "填写检查已结束",
  submitted: "已提交",
  published: "已发布",
  cancelled: "已取消",
}
const attention = [
  "missed",
  "failed",
  "manual",
  "needs_review",
  "submitted",
  "prepared",
  "awaiting_qr",
]
const day = (p: Delivery) => localTime(new Date(p.publishAt)).slice(0, 10)
const needsAction = (p: Delivery, now: number) =>
  attention.includes(p.state) ||
  (p.state === "scheduled_remote" && Date.parse(p.publishAt) <= now)
function DeliveryRow({
  p,
  queue,
  reload,
  targeted,
  now,
}: {
  p: Delivery
  queue: Page
  reload: () => void
  now: number
  targeted: boolean
}) {
  const row = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (targeted && row.current) {
      row.current.open = true
      row.current.scrollIntoView({ block: "center" })
      const acknowledge = () => {
        if (document.hidden || !row.current?.open) return
        document.removeEventListener("visibilitychange", acknowledge)
        void post("/deliveries/" + encodeURIComponent(p.id) + "/viewed", {
          expectedRevision: p.revision,
        }).catch(() => notifyToast("已定位发布记录，未确认提醒回执。请刷新后核对。"))
      }
      document.addEventListener("visibilitychange", acknowledge)
      acknowledge()
      return () => document.removeEventListener("visibilitychange", acknowledge)
    }
  }, [targeted, p.id, p.revision])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [link, setLink] = useState("")
  const [at, setAt] = useState("")
  const [newTime, setNewTime] = useState("")
  const event = p.events[p.events.length - 1]
  async function act(action: string) {
    if (
      action === "rejected" &&
      !window.confirm(
        "确认已在平台核实未通过或已撤销？此操作只记录结果，不撤销平台任务。"
      )
    )
      return
    if (
      action === "retry" &&
      !window.confirm(
        "确认使用当前登录的账号 " +
          p.alias +
          (p.mode === "native"
            ? " 重新提交平台排期？"
            : Date.parse(p.publishAt) > Date.now()
              ? " 恢复原定时间执行？"
              : " 立即执行此目标？") +
          (p.intent === "broadcast" ? "本次将向订阅用户群发。" : "")
      )
    )
      return
    setBusy(true)
    setError("")
    try {
      await post("/deliveries/" + p.id + "/control", {
        action,
        expectedRevision: p.revision,
        link,
        publishAt:
          action === "reschedule" ? new Date(newTime).toISOString() : undefined,
        publishedAt:
          action === "record" && at ? new Date(at).toISOString() : undefined,
      })
      reload()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <details ref={row} className="group min-w-0 border-t text-sm">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 py-3 hover:bg-muted/40">
        <ChevronRight className="size-4 shrink-0 text-muted-foreground group-open:rotate-90" />
        <span className="w-20 shrink-0">{PLATFORM_LABEL[p.platform]}</span>
        <span className="min-w-24 flex-1 truncate" title={p.title}>
          {p.title}
        </span>
        <time className="text-xs text-muted-foreground tabular-nums">
          {localTime(new Date(p.publishAt)).replace("T", " ")}
        </time>
        <Badge
          variant={needsAction(p, now) ? "outline" : "secondary"}
          className={needsAction(p, now) ? "text-amber-700 dark:text-amber-400" : ""}
        >
          {states[p.state]}
        </Badge>
      </summary>
      <div className="space-y-3 pb-4 pl-2 sm:pl-6">
        <p className="font-medium break-all">
          {p.title} · {p.alias} ·{" "}
          {p.mode === "manual"
            ? "人工提醒"
            : p.mode === "native"
              ? "平台定时"
              : "本机执行"}
        </p>
        {p.body && <p className="break-all whitespace-pre-wrap">{p.body}</p>}
        <p className="text-xs break-all text-muted-foreground">
          {[p.author, p.digest, p.tags, ...p.files, p.cover]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="xs"
            onClick={() =>
              navigator.clipboard
                .writeText(
                  [p.title, p.body, p.tags].filter(Boolean).join("\n\n")
                )
                .then(
                  () => notifyToast("已复制成稿"),
                  () => setError("复制失败，请手动选择正文")
                )
            }
          >
            复制成稿
          </Button>
          {[
            "queued",
            "preparing",
            "ready",
            "manual",
            "failed",
            "missed",
          ].includes(p.state) && (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => act("cancel")}
            >
              取消本地任务
            </Button>
          )}
          {["failed", "missed"].includes(p.state) &&
            (p.mode !== "native" ||
              Date.parse(p.publishAt) > now + 7200000) && (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => act("retry")}
              >
                重试
              </Button>
            )}
          {p.state === "prepared" && (
            <Button
              size="xs"
              disabled={busy}
              onClick={() => act("finish_check")}
            >
              结束检查（未发表）
            </Button>
          )}
          {[
            "submitted",
            "needs_review",
            "scheduled_remote",
            "verifying",
          ].includes(p.state) && (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => act("rejected")}
            >
              已核实未通过或已撤销
            </Button>
          )}
          {p.mode === "native" &&
            p.state === "needs_review" &&
            Date.parse(p.publishAt) > now && (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => act("scheduled")}
              >
                已核实平台排期
              </Button>
            )}
        </div>
        {((p.mode !== "native" &&
          ["queued", "ready", "preparing"].includes(p.state)) ||
          ["missed", "failed"].includes(p.state)) && (
          <div className="flex flex-wrap gap-2">
            <Input
              type="datetime-local"
              className="w-auto max-w-full"
              aria-label="调整发布时间"
              value={newTime}
              onChange={(e) => setNewTime(e.target.value)}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!newTime || busy}
              onClick={() => act("reschedule")}
            >
              {p.mode === "native" ? "改为本机定时" : "调整排期"}
            </Button>
          </div>
        )}
        {p.state === "failed" && p.mode !== "manual" && (
          <AccountTools
            queue={queue}
            reload={reload}
            platform={p.platform}
            alias={p.alias}
          />
        )}
        {p.startedAt && (
          <p className="text-xs text-muted-foreground">
            开始执行 {new Date(p.startedAt).toLocaleString()}
          </p>
        )}
        {p.receipt && !p.link && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <a
              href={p.receipt}
              target="_blank"
              rel="noopener noreferrer"
              className="underline"
            >
              查看回执链接
            </a>
            {p.state === "verifying" && p.checkAt && (
              <span>下次核对 {new Date(p.checkAt).toLocaleString()}</span>
            )}
            {p.state === "needs_review" &&
              Date.parse(p.publishAt) <= now && (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => act("reconcile")}
                >
                  重新核对
                </Button>
              )}
          </div>
        )}
        {p.link && (
          <a
            className="break-all text-primary underline"
            target="_blank"
            rel="noopener noreferrer"
            href={p.link}
          >
            查看作品 ·{" "}
            {p.evidence === "public_page" ? "公开页已核实" : "人工确认"}{" "}
            {p.publishedAt && new Date(p.publishedAt).toLocaleString()}
          </a>
        )}
        {[
          "manual",
          "submitted",
          "needs_review",
          "scheduled_remote",
          "prepared",
          "checked",
          "missed",
          "verifying",
        ].includes(p.state) && (
          <div className="flex flex-wrap gap-2">
            <Input
              className="min-w-36 flex-1"
              placeholder="已发布作品的 https 链接"
              value={link}
              onChange={(e) => setLink(e.target.value)}
            />
            <Input
              type="datetime-local"
              aria-label="实际发布时间"
              className="w-auto max-w-full"
              value={at}
              onChange={(e) => setAt(e.target.value)}
            />
            {(!p.receipt || p.evidence === "user_link") &&
              ["submitted", "needs_review", "scheduled_remote"].includes(
                p.state
              ) &&
              Date.parse(p.publishAt) <= now && (
                <Button
                  variant="outline"
                  disabled={busy || !link}
                  onClick={() => act("reconcile")}
                >
                  核对公开链接
                </Button>
              )}
            <Button
              disabled={busy || !link || !at}
              onClick={() => act("record")}
            >
              确认已发布
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <ol className="space-y-1 text-xs text-muted-foreground">
          {p.events.map((e, i) => (
            <li key={i} className={e === event ? "text-foreground" : ""}>
              {new Date(e.at).toLocaleString()} · {e.message}
            </li>
          ))}
        </ol>
      </div>
    </details>
  )
}

export function Publishing({
  deliveryId,
  roots,
  onRoots,
  refreshing,
}: {
  deliveryId?: string
  roots: Root[]
  onRoots: () => void
  refreshing: boolean
}) {
  const [now, setNow] = useState(Date.now)
  const [queue, setQueue] = useState<Page>()
  const incoming = useIncoming()
  const [editing, setEditing] = useState(false)
  const [library, setLibrary] = useState(false)
  const [work, setWork] = useState<Work>()
  const [search, setSearch] = useState("")
  const [filter, setFilter] = useState("all")
  const [date, setDate] = useState("")
  const [calendar, setCalendar] = useState(false)
  const [month, setMonth] = useState(() => new Date())
  const [error, setError] = useState("")
  const seq = useRef<symbol | null>(null)
  const cache = useRef<{
    pid: number
    items: Map<string, Delivery>
    works: Map<string, Work>
  }>({ pid: 0, items: new Map(), works: new Map() })
  const [listPage, move] = useState(0)
  const [previousDelivery, setPreviousDelivery] = useState(deliveryId)
  if (previousDelivery !== deliveryId) {
    setPreviousDelivery(deliveryId)
    if (deliveryId) {
      setFilter("all")
      setDate("")
      setLibrary(false)
      setCalendar(false)
    }
  }
  const previous = useRef(new Map<string, string>())
  const reload = useCallback(async () => {
    const id = Symbol()
    seq.current = id
    async function readChanges() {
      const state = cache.current
      const revisions = (rows: Map<string, { revision: number }>) =>
        Object.fromEntries([...rows].map(([k, v]) => [k, v.revision]))
      let data: Page & { more: boolean; pid: number }
      do {
        data = await post<Page & { more: boolean; pid: number }>("/changes", {
          pid: state.pid,
          items: revisions(state.items),
          works: revisions(state.works),
        })
        if (id !== seq.current) return
        if (state.pid !== data.pid) {
          state.pid = data.pid
          state.items.clear()
          state.works.clear()
          previous.current.clear()
        }
        for (const row of data.items) state.items.set(row.id, row)
        for (const row of data.works) state.works.set(row.id, row)
      } while (data.more)
      data.items = [...state.items.values()].sort(
        (a, b) =>
          Date.parse(a.publishAt) - Date.parse(b.publishAt) ||
          a.id.localeCompare(b.id)
      )
      data.works = [...state.works.values()].sort(
        (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
      )
      return data
    }
    return readChanges().then((data) => {
      if (!data || id !== seq.current) return
      const now = Date.now()
      setNow(now)
      for (const p of data.items) {
        const old = previous.current.get(p.id)
        if (old && old !== p.state && needsAction(p, now))
          notifyToast(p.title + " · " + p.events[p.events.length - 1].message)
        previous.current.set(p.id, p.state)
      }
      setQueue(data)
      setError("")
    }).catch((e) => {
      if (id === seq.current) setError((e as Error).message)
    }).finally(() => {
      if (seq.current === id) seq.current = null
    })
  }, [])
  useEffect(() => {
    if (!refreshing) void reload()
    const timer = setInterval(() => {
      if (!seq.current) void reload()
    }, 5000)
    return () => {
      clearInterval(timer)
      seq.current = null
    }
  }, [reload, refreshing])
  const all = queue?.items ?? []
  const shown = all.filter(
    (p) =>
      (!date || day(p) === date) &&
      (filter === "all" ||
        (filter === "action" && needsAction(p, now)) ||
        (filter === "pending" &&
          [
            "queued",
            "ready",
            "verifying",
            "preparing",
            "running",
            "scheduled_remote",
          ].includes(p.state)) ||
        p.state === filter)
  )
  const groups = new Map<string, Delivery[]>()
  for (const p of shown) {
    if (!groups.has(p.planId)) groups.set(p.planId, [])
    groups.get(p.planId)!.push(p)
  }
  const matching = (queue?.works ?? []).filter((v) =>
    [v.name, ...v.targets.map((t) => t.title)].some((s) =>
      s.toLowerCase().includes(search.trim().toLowerCase())
    )
  )
  const total = library ? matching.length : groups.size
  const page = Math.min(listPage, Math.max(0, Math.ceil(total / 20) - 1))
  const targetPlan = deliveryId
    ? all.find((p) => p.id === deliveryId)?.planId
    : undefined
  const targetIndex = targetPlan ? [...groups.keys()].indexOf(targetPlan) : -1
  const pageKey = JSON.stringify([filter, search, date, library])
  const [previousPage, setPreviousPage] = useState({ pageKey, deliveryId, targetIndex })
  if (previousPage.pageKey !== pageKey || previousPage.deliveryId !== deliveryId || previousPage.targetIndex !== targetIndex) {
    setPreviousPage({ pageKey, deliveryId, targetIndex })
    if (deliveryId && targetIndex >= 0) move(Math.floor(targetIndex / 20))
    else if (previousPage.pageKey !== pageKey) move(0)
  }
  const y = month.getFullYear(),
    m = month.getMonth()
  const counts = new Map<string, number>()
  for (const p of all)
    if (p.state !== "cancelled")
      counts.set(day(p), (counts.get(day(p)) || 0) + 1)
  return (
    <div className="min-w-0 space-y-4 px-4 pb-4">
      <div className="sticky top-0 z-10 -mx-4 flex flex-wrap items-center gap-2 border-b bg-card px-4 py-2">
        <Button
          variant={library ? "ghost" : "secondary"}
          onClick={() => setLibrary(false)}
        >
          发布计划
        </Button>
        <Button
          variant={library ? "secondary" : "ghost"}
          onClick={() => setLibrary(true)}
        >
          作品库 {queue?.works?.length}
        </Button>
        <Button
          className="ml-auto"
          disabled={!queue}
          onClick={() => {
            setWork(undefined)
            setEditing(true)
          }}
        >
          <Plus />
          {incoming ? "接收创作草稿" : "新建作品"}
        </Button>
      </div>
      {total > 20 && (
        <div className="flex items-center gap-2 text-xs">
          <Button
            variant="outline"
            size="xs"
            disabled={page === 0}
            onClick={() => move(page - 1)}
          >
            上一页
          </Button>
          {page + 1} / {Math.ceil(total / 20)}
          <Button
            variant="outline"
            size="xs"
            disabled={(page + 1) * 20 >= total}
            onClick={() => move(page + 1)}
          >
            下一页
          </Button>
        </div>
      )}
      {!library && (
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="筛选状态"
            className={selectClass + " max-w-32"}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="all">全部投递 {all.length}</option>
            <option value="pending">待发布</option>
            <option value="action">
              待处理 {all.filter((p) => needsAction(p, now)).length}
            </option>
            <option value="published">已发布</option>
            <option value="checked">填写检查已结束</option>
            <option value="rejected">未通过或已撤销</option>
            <option value="cancelled">已取消</option>
          </select>
          <Button
            variant={calendar ? "secondary" : "outline"}
            onClick={() => setCalendar(!calendar)}
          >
            <CalendarDays />
            日历
          </Button>
          {date && (
            <Button size="sm" variant="ghost" onClick={() => setDate("")}>
              {date} ×
            </Button>
          )}
        </div>
      )}
      {error && (
        <div role="alert" className="text-sm break-all text-destructive">
          {error}
          <Button variant="ghost" onClick={reload}>
            重试
          </Button>
        </div>
      )}
      {!library &&
        queue &&
        !error &&
        deliveryId &&
        !all.some((p) => p.id === deliveryId) && (
          <div
            role="status"
            className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
          >
            未找到通知对应的投递记录
            <Button variant="outline" size="sm" onClick={reload}>
              刷新计划
            </Button>
          </div>
        )}
      {!library && calendar && (
        <div className="rounded-xl border p-3">
          <div className="mb-2 flex items-center justify-between text-sm">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="上月"
              onClick={() => setMonth(new Date(y, m - 1, 1))}
            >
              <ChevronLeft />
            </Button>
            {y} 年 {m + 1} 月
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="下月"
              onClick={() => setMonth(new Date(y, m + 1, 1))}
            >
              <ChevronRight />
            </Button>
          </div>
          <div className="grid grid-cols-7 gap-1 text-center text-xs">
            {Array.from("一二三四五六日", (v) => (
              <span className="text-muted-foreground" key={v}>
                {v}
              </span>
            ))}
            {Array.from({ length: new Date(y, m + 1, 0).getDate() }, (_, i) => {
              const d = new Date(y, m, i + 1),
                key = localTime(d).slice(0, 10)
              return (
                <button
                  key={key}
                  type="button"
                  style={
                    i === 0
                      ? { gridColumnStart: ((d.getDay() + 6) % 7) + 1 }
                      : undefined
                  }
                  className={
                    "rounded-md p-2 " +
                    (date === key
                      ? "bg-primary text-primary-foreground"
                      : "hover:bg-muted")
                  }
                  onClick={() => {
                    setDate(key === date ? "" : key)
                    setFilter("all")
                  }}
                >
                  {i + 1}
                  {counts.has(key) && (
                    <span className="block font-semibold">
                      · {counts.get(key)}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </div>
      )}
      {!queue ? (
        !error && <Skeleton className="h-28 w-full" />
      ) : (
        <>
          {!queue.installed && (
            <AccountTools
              queue={queue}
              platform="douyin"
              alias="main"
              reload={reload}
            />
          )}
          {library && (
            <div className="space-y-3">
              <Input
                aria-label="搜索作品"
                placeholder="搜索作品名称或平台标题"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {(() => {
                const works = matching.slice(page * 20, page * 20 + 20)
                if (!works.length)
                  return (
                    <p className="py-12 text-center text-sm text-muted-foreground">
                      {search ? "没有匹配的作品" : "还没有保存的作品"}
                    </p>
                  )
                return works.map((v) => {
                  const deliveries = all.filter((p) => p.workId === v.id)
                  return (
                    <div
                      key={v.id}
                      className="flex flex-wrap items-center gap-3 rounded-xl border p-3"
                    >
                      <div className="min-w-36 flex-1 space-y-1">
                        <h3 className="text-sm font-medium break-all">
                          {v.name}
                        </h3>
                        <p className="text-xs text-muted-foreground">
                          {v.targets
                            .map((t) => PLATFORM_LABEL[t.platform])
                            .join(" · ")}{" "}
                          ·{" "}
                          {deliveries.length
                            ? deliveries.length + " 条投递"
                            : "未排期"}{" "}
                          · {new Date(v.updatedAt).toLocaleString()}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setWork(v)
                          setEditing(true)
                        }}
                      >
                        编辑与排期
                      </Button>
                    </div>
                  )
                })
              })()}
            </div>
          )}
          {!library && !shown.length && (
            <div className="flex flex-col items-center gap-3 py-16 text-sm text-muted-foreground">
              <Send className="size-6" />
              {all.length ? "没有匹配的投递" : "还没有发布计划"}
              {all.length > 0 && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setDate("")
                    setFilter("all")
                  }}
                >
                  清除筛选
                </Button>
              )}
            </div>
          )}
          {!library &&
            [...groups].slice(page * 20, page * 20 + 20).map(([key, items]) => (
              <section
                key={key}
                className="min-w-0 rounded-xl border px-3 sm:px-4"
              >
                <h3 className="py-3 text-sm font-medium break-all">
                  {items[0].name}
                </h3>
                {items.map((p) => (
                  <DeliveryRow
                    now={now}
                    key={p.id}
                    p={p}
                    queue={queue}
                    reload={reload}
                    targeted={p.id === deliveryId}
                  />
                ))}
              </section>
            ))}
          {editing && (
            <PublicationEditor
              work={work}
              previous={
                work
                  ? all.filter(
                      (p) =>
                        p.workId === work.id &&
                        ![
                          "cancelled",
                          "rejected",
                          "prepared",
                          "checked",
                        ].includes(p.state)
                    )
                  : []
              }
              queue={queue}
              roots={roots}
              onRoots={onRoots}
              onClose={() => setEditing(false)}
              reload={reload}
            />
          )}
        </>
      )}
    </div>
  )
}
