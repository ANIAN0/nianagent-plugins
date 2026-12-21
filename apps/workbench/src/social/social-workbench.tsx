"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  AlertCircle,
  Bookmark,
  Copy,
  Edit3,
  ExternalLink,
  FolderOpen,
  Inbox,
  ListChecks,
  LockKeyhole,
  Menu,
  MoreHorizontal,
  Newspaper,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  Square,
  Trash2,
  UserCheck,
  Users,
  X,
} from "lucide-react"
import { Badge } from "@/ui/badge"
import { Checkbox } from "@/ui/checkbox"
import { Button } from "@/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/ui/empty"
import { Input } from "@/ui/input"
import { Separator } from "@/ui/separator"
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/ui/sheet"
import { Skeleton } from "@/ui/skeleton"
import { Tabs, TabsList, TabsTrigger } from "@/ui/tabs"
import { TransferDialog } from "./transfers"
import { Favorites } from "./favorites"
import { Publishing } from "./publishing"
import { PublisherAccounts } from "./publisher-accounts"
import { notifyToast } from "@/workbench/plugin-client"
import {
  AddAccountDialog,
  PostDetailSheet,
  RootsDialog,
  MediaThumbnail,
  SubscriptionDialog,
  UnsubscribeAlertDialog,
} from "./dialogs"
import {
  accountNeedsAttention,
  canDownloadPost,
  api,
  formatInterval,
  formatTime,
  JOB_KIND_LABEL,
  PLATFORM_LABEL,
  STATE_LABEL,
  type Account,
  type Job,
  type Overview,
  type Post,
  type Root,
  type Subscription,
  type ViewId,
} from "./types"

function JobDetails({ job }: { job: Job }) {
  const progress = job.progress
  const waiting = job.state === "waiting"
  const quota = waiting && job.errorCode === "budget_wait"
  const showSummary =
    !progress ||
    ["failed", "blocked"].includes(job.state) ||
    (waiting && !quota) ||
    (!progress.scanned &&
      !progress.failed &&
      !progress.skipped &&
      !progress.pending &&
      !progress.downloaded &&
      !progress.restricted)
  return (
    <div className="mt-1.5 space-y-1 break-words text-muted-foreground">
      {progress && !showSummary && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
          <span>已下载 {progress.downloaded}</span>
          {progress.restricted > 0 && (
            <span className="inline-flex items-center gap-1">
              <LockKeyhole className="size-3" />
              充电专属 {progress.restricted}
            </span>
          )}
          {progress.failed > 0 && (
            <span className="text-destructive">失败 {progress.failed}</span>
          )}
          {progress.skipped > 0 && <span>已复用 {progress.skipped}</span>}
          {progress.pending > 0 && <span>待处理 {progress.pending}</span>}
        </div>
      )}
      {showSummary && <p>{job.summary || job.errorMessage}</p>}
      {!showSummary &&
        job.state === "partial" &&
        job.errorCode === "coverage_unknown" && (
          <p>已到可见范围末尾，历史完整性未知</p>
        )}
      {waiting && job.dueAt && (
        <p>
          {formatTime(job.dueAt)} {quota ? "自动继续" : "自动重试"}
        </p>
      )}
    </div>
  )
}

export function SocialWorkbench() {
  const [deliveryId, setDeliveryId] = useState<string>()
  useEffect(() => {
    let last = ""
    function syncTarget() {
      const target =
        new URLSearchParams(window.location.search).get("target") || ""
      if (target === last) return
      last = target
      const id = target.startsWith("publishing.") ? target.slice(11) : undefined
      setDeliveryId(id)
      if (id) setView("publishing")
    }
    syncTarget()
    window.addEventListener("popstate", syncTarget)
    window.addEventListener("focus", syncTarget)
    const timer = window.setInterval(syncTarget, 1500)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener("popstate", syncTarget)
      window.removeEventListener("focus", syncTarget)
    }
  }, [])
  const [view, setView] = useState<ViewId>(
    deliveryId === undefined ? "posts" : "publishing"
  )
  const [publicationAttention, setPublicationAttention] = useState(0)
  useEffect(() => {
    let live = true
    let previous: number | undefined
    async function refresh() {
      try {
        const { count } = await api<{ count: number }>(
          "/v1/publishing/attention",
          undefined,
          false
        )
        if (!live) return
        if (previous !== undefined && count > previous && view !== "publishing")
          notifyToast(`发布中心有 ${count} 个目标待处理`)
        previous = count
        setPublicationAttention(count)
      } catch {
        /* The engine can be asleep or running an earlier version. */
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 15000)
    return () => {
      live = false
      window.clearInterval(timer)
    }
  }, [view])
  const [mobileNavOpen, setMobileNavOpen] = useState(false)

  const [overview, setOverview] = useState<Overview | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [roots, setRoots] = useState<Root[]>([])
  const [subs, setSubs] = useState<Subscription[]>([])
  const [posts, setPosts] = useState<Post[]>([])
  const [jobOffset, setJobOffset] = useState(0)
  const [jobCounts, setJobCounts] = useState({
    all: 0,
    attention: 0,
    active: 0,
    done: 0,
  })
  const [filteredJobs, setFilteredJobs] = useState<Job[]>([])
  const [stale, setStale] = useState(false)
  type Resource = ViewId | "overview" | "roots"
  const loaded = useRef(new Set<Resource>())
  const [missing, setMissing] = useState<Resource[]>([])
  const unavailable =
    missing.includes(view) ||
    (missing.includes("accounts") &&
      (view === "subscriptions" || (view === "posts" && !posts.length))) ||
    (missing.includes("subscriptions") && view === "posts" && !posts.length) ||
    (missing.includes("roots") && (view === "publishing" || view === "favorites"))
  const rootWarning = useRef("")
  const loadSeq = useRef(0)
  const fetching = useRef(0)
  const staleFlag = useRef(false)
  const [jobs, setJobs] = useState<Job[]>([])

  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  // Post filters
  const [selectedSourceId, setSelectedSourceId] = useState("")
  const [postStateFilter, setPostStateFilter] = useState<
    "" | "complete" | "available" | "partial" | "restricted" | "text"
  >("")
  const [searchInput, setSearchInput] = useState("")
  const [postQuery, setPostQuery] = useState("")
  const [selected, setSelected] = useState<string[]>([])
  const [detailPostId, setDetailPostId] = useState<string | null>(null)

  // Job filter
  const [jobTab, setJobTab] = useState<"all" | "attention" | "active" | "done">(
    "all"
  )

  // Dialogs
  const [subDialogOpen, setSubDialogOpen] = useState(false)
  const [transfer, setTransfer] = useState<
    { subscription: Subscription } | { account: Account } | null
  >(null)
  const [editingSub, setEditingSub] = useState<Subscription | null>(null)
  const [rootsDialogOpen, setRootsDialogOpen] = useState(false)
  const [accountDialog, setAccountDialog] = useState<Account | "new" | null>(
    null
  )
  const [unsubTarget, setUnsubTarget] = useState<Subscription | null>(null)

  const [pageStarts, setPageStarts] = useState<string[]>([])
  const [hasOlder, setHasOlder] = useState(false)
  const pageRef = useRef<string[]>([])
  const postRequest = useRef(0)
  const postFilterRef = useRef({ sourceId: "", state: "", q: "" })
  postFilterRef.current = {
    sourceId: selectedSourceId,
    state: postStateFilter,
    q: postQuery,
  }

  const loadPosts = useCallback(
    async (
      override?: { sourceId?: string; state?: string; q?: string },
      wake = true
    ) => {
      if (override) setSelected([])
      const requestId = ++postRequest.current
      const f = postFilterRef.current
      const sId = override?.sourceId ?? f.sourceId
      const st = override?.state ?? f.state
      const q = override?.q ?? f.q
      const pages = override ? [] : pageRef.current
      const params = new URLSearchParams({ limit: "21" })
      const before = pages.at(-1)
      if (before) params.set("before", before)
      if (sId) params.set("sourceId", sId)
      if (st) params.set("state", st)
      if (q.trim()) params.set("q", q.trim())
      if (override) {
        setPosts([])
        setHasOlder(false)
        setPageStarts([])
        pageRef.current = []
        setDetailPostId(null)
      }
      const ps = await api<{ posts: Post[] }>(
        `/v1/posts?${params.toString()}`,
        undefined,
        wake
      )
      if (requestId === postRequest.current) {
        pageRef.current = pages
        setPageStarts(pages)
        setHasOlder((ps.posts?.length ?? 0) > 20)
        const page = (ps.posts ?? []).slice(0, 20)
        setPosts(page)
        setSelected((prev) =>
          prev.filter(
            (id) => !page.some((p) => p.id === id && !canDownloadPost(p))
          )
        )
      }
    },
    []
  )

  function filterPosts(next: {
    sourceId?: string
    state?: string
    q?: string
  }) {
    if (next.q !== undefined) setSearchInput(next.q)
    void loadPosts(next).catch((e) =>
      notifyToast(e.message || "作品加载失败，请刷新", { tone: "error" })
    )
  }
  const changePage = async (next: string[]) => {
    pageRef.current = next
    try {
      await loadPosts()
    } catch (err) {
      pageRef.current = pageStarts
      notifyToast(err instanceof Error ? err.message : "加载失败", {
        tone: "error",
      })
    }
  }

  const loadAll = useCallback(
    async (mode: "initial" | "refresh" | "poll" = "initial") => {
      if (mode === "poll" && fetching.current) return
      fetching.current++
      if (mode === "initial") setLoading(true)
      if (mode === "refresh") setRefreshing(true)
      try {
        const wake = mode !== "poll" || !!staleFlag.current
        const id = ++loadSeq.current
        const failed: Resource[] = []
        async function load<T>(
          label: Resource,
          promise: Promise<T>,
          update: (value: T) => void
        ) {
          try {
            const value = await promise
            if (id === loadSeq.current) {
              update(value)
              loaded.current.add(label)
            }
          } catch (e) {
            failed.push(label)
            console.warn("[Social] 加载失败", label, e)
          }
        }
        await Promise.all([
          load(
            "overview",
            api<Overview>("/v1/overview", undefined, wake),
            setOverview
          ),
          load(
            "accounts",
            api<{ accounts: Account[] }>("/v1/accounts", undefined, wake),
            (v) => setAccounts(v.accounts ?? [])
          ),
          load(
            "roots",
            api<{ roots: Root[]; warning?: string }>(
              "/v1/roots",
              undefined,
              wake
            ),
            (v) => {
              setRoots(v.roots ?? [])
              if (v.warning && v.warning !== rootWarning.current)
                notifyToast(v.warning, { tone: "error" })
              rootWarning.current = v.warning ?? ""
            }
          ),
          load(
            "subscriptions",
            api<{ subscriptions: Subscription[] }>(
              "/v1/subscriptions",
              undefined,
              wake
            ),
            (v) => setSubs(v.subscriptions ?? [])
          ),
          load(
            "jobs",
            api<{ jobs: Job[]; live: Job[]; counts: typeof jobCounts }>(
              "/v1/jobs?limit=60&filter=" + jobTab + "&offset=" + jobOffset,
              undefined,
              wake
            ),
            (v) => {
              setJobs(v.live ?? [])
              setJobCounts(v.counts)
              setFilteredJobs(v.jobs ?? [])
              if (jobOffset && jobOffset >= v.counts[jobTab]) setJobOffset(0)
            }
          ),
          load("posts", loadPosts(undefined, wake), () => {}),
        ])
        if (id !== loadSeq.current) return
        staleFlag.current = failed.length > 0
        setStale(staleFlag.current)
        setMissing(failed.filter((key) => !loaded.current.has(key)))
      } finally {
        fetching.current--
        if (mode === "initial") setLoading(false)
        if (mode === "refresh") setRefreshing(false)
      }
    },
    [loadPosts, jobOffset, jobTab]
  )

  useEffect(() => {
    void loadAll(loadSeq.current ? "refresh" : "initial")
  }, [loadAll])

  const hasActiveJobs = useMemo(
    () => jobs.some((j) => j.state === "queued" || j.state === "running"),
    [jobs]
  )

  useEffect(() => {
    if (
      !stale &&
      !hasActiveJobs &&
      !jobs.some((job) => job.state === "waiting")
    )
      return
    const timer = window.setInterval(
      () => {
        void loadAll("poll")
      },
      stale ? 5000 : hasActiveJobs ? 2500 : 15000
    )
    return () => window.clearInterval(timer)
  }, [hasActiveJobs, jobs, loadAll, stale])

  const availablePlatforms =
    overview?.platforms.filter(
      (platform) =>
        platform.auth && platform.resolveSource && !platform.riskFrozen
    ) ?? []

  const visibleSubs = useMemo(
    () => subs.filter((s) => s.state !== "unsubscribed"),
    [subs]
  )

  const accountById = useMemo(() => {
    const map: Record<string, Account> = {}
    for (const a of accounts) map[a.id] = a
    return map
  }, [accounts])

  const subCountByAccount = useMemo(() => {
    const map: Record<string, number> = {}
    for (const s of visibleSubs) {
      map[s.accountId] = (map[s.accountId] ?? 0) + 1
    }
    return map
  }, [visibleSubs])

  const groupedAuthors = useMemo(() => {
    const groups: Record<string, Subscription[]> = {}
    for (const s of visibleSubs) {
      const p = s.source?.platform || "weibo"
      if (!groups[p]) groups[p] = []
      groups[p].push(s)
    }
    return Object.entries(groups)
  }, [visibleSubs])

  const attentionJobsCount = jobCounts.attention
  const activeJobsCount = jobCounts.active
  const attentionAccountsCount = useMemo(
    () => accounts.filter((a) => accountNeedsAttention(a.state)).length,
    [accounts]
  )

  const filteredPosts = useMemo(() => {
    return posts.filter(
      (p) =>
        (!selectedSourceId || p.sourceId === selectedSourceId) &&
        (postStateFilter !== "text" || p.assetsTotal === 0)
    )
  }, [posts, postStateFilter, selectedSourceId])

  const detailPost = useMemo(
    () =>
      detailPostId ? (posts.find((p) => p.id === detailPostId) ?? null) : null,
    [detailPostId, posts]
  )

  const activeSourceLabel = useMemo(() => {
    if (!selectedSourceId) return ""
    const hit = visibleSubs.find((s) => s.sourceId === selectedSourceId)
    return hit?.source?.name || hit?.source?.remoteUid || selectedSourceId
  }, [selectedSourceId, visibleSubs])

  const runAction = async (fn: () => Promise<void>, okMessage?: string) => {
    try {
      await fn()
      if (okMessage) notifyToast(okMessage)
      await loadAll("refresh")
    } catch (e) {
      const msg = e instanceof Error ? e.message : "操作失败"
      notifyToast(msg, { tone: "error" })
      void loadAll("poll")
    }
  }

  const copyArchivePath = async (p: Post) => {
    if (!p.archiveRelDir) return
    const rootPath = p.rootId
      ? roots.find((r) => r.id === p.rootId)?.path
      : undefined
    const sep = rootPath?.includes("\\") ? "\\" : "/"
    const full = rootPath
      ? `${rootPath.replace(/[\\/]+$/, "")}${sep}${p.archiveRelDir.replaceAll("/", sep)}`
      : p.archiveRelDir
    try {
      await navigator.clipboard.writeText(full)
      notifyToast("已复制归档路径")
    } catch {
      notifyToast("复制失败，请在详情抽屉查看路径", { tone: "error" })
    }
  }

  const openMedia = (p: Post, assetId?: string) => {
    void runAction(
      () =>
        api(
          `/v1/posts/${p.id}/open-media${assetId ? "?assetId=" + encodeURIComponent(assetId) : ""}`,
          { method: "POST" }
        ),
      "已请求在独立媒体库打开"
    )
  }

  const author = visibleSubs.find((s) => s.sourceId === selectedSourceId)
  const pageIds = filteredPosts.filter(canDownloadPost).map((p) => p.id)
  const pageSelected = pageIds.every((id) => selected.includes(id))
  const download = (items: { postId: string; assetIds?: string[] }[]) => {
    void runAction(async () => {
      await api("/v1/posts/download", {
        method: "POST",
        body: JSON.stringify({ items }),
      })
      setSelected((prev) =>
        prev.filter((id) => !items.some((item) => item.postId === id))
      )
      setDetailPostId(null)
    }, "已加入下载队列")
  }

  const selectAuthor = (sourceId: string) => {
    setSelectedSourceId(sourceId)
    setView("posts")
    setMobileNavOpen(false)
    filterPosts({ sourceId })
  }

  const clearPostFilters = () => {
    setSelectedSourceId("")
    setPostStateFilter("")
    setPostQuery("")
    filterPosts({ sourceId: "", state: "", q: "" })
  }

  const hasPostFilters = Boolean(
    selectedSourceId || postStateFilter || postQuery.trim()
  )

  const renderSidebarContent = () => (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto overscroll-contain">
      <nav aria-label="主导航" className="flex flex-col gap-0.5 p-2.5">
        {(
          [
            { id: "posts", label: "动态", icon: Newspaper },
            { id: "favorites", label: "收藏", icon: Bookmark },
            {
              id: "publishing",
              label: "发布中心",
              icon: Send,
              count: publicationAttention || undefined,
              alert: publicationAttention > 0,
            },
            {
              id: "subscriptions",
              label: "订阅",
              icon: Users,
              count: visibleSubs.length || undefined,
            },
            {
              id: "jobs",
              label: "任务",
              icon: ListChecks,
              count: activeJobsCount + attentionJobsCount || undefined,
              alert: attentionJobsCount > 0,
            },
            {
              id: "accounts",
              label: "账号",
              icon: UserCheck,
              dot: attentionAccountsCount > 0,
            },
          ] as {
            id: ViewId
            label: string
            icon: typeof Newspaper
            count?: number
            alert?: boolean
            dot?: boolean
          }[]
        ).map(({ id, label, icon: Icon, count, alert, dot }) => {
          const active = view === id
          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                setView(id)
                setMobileNavOpen(false)
              }}
              className={`flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-sm transition-colors ${
                active
                  ? "bg-card font-medium text-foreground shadow-xs ring-1 ring-border/60"
                  : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
              }`}
            >
              <Icon className="size-4 shrink-0" />
              <span className="truncate">{label}</span>
              {count !== undefined && (
                <span
                  className={`ml-auto rounded-full px-1.5 text-[11px] leading-4 tabular-nums ${
                    alert
                      ? "bg-destructive/15 text-destructive"
                      : "bg-muted text-muted-foreground"
                  }`}
                >
                  {count}
                </span>
              )}
              {dot && !count && (
                <span className="ml-auto size-2 rounded-full bg-destructive" />
              )}
            </button>
          )
        })}
      </nav>

      <Separator />

      <div className="flex flex-1 flex-col gap-1 p-2.5">
        <div className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">
          关注作者
        </div>
        <button
          type="button"
          onClick={() => selectAuthor("")}
          className={`flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-xs transition-colors ${
            view === "posts" && !selectedSourceId
              ? "bg-muted font-medium text-foreground"
              : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
          }`}
        >
          <Inbox className="size-3.5 shrink-0" />
          <span className="truncate">全部作者</span>
        </button>

        {groupedAuthors.map(([platform, list]) => (
          <div key={platform} className="mt-2 flex flex-col gap-0.5">
            <div className="px-2 py-0.5 text-[11px] text-muted-foreground">
              {PLATFORM_LABEL[platform] || platform}
            </div>
            {list.map((s) => {
              const acc = accountById[s.accountId]
              const dotClass = accountNeedsAttention(acc?.state)
                ? "bg-destructive"
                : s.coverageGap
                  ? "bg-amber-500"
                  : s.state === "paused"
                    ? "bg-muted-foreground/40"
                    : "bg-emerald-500/70"
              const isSelected =
                view === "posts" && selectedSourceId === s.sourceId
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => selectAuthor(s.sourceId)}
                  className={`flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-xs transition-colors ${
                    isSelected
                      ? "bg-muted font-medium text-foreground"
                      : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                  }`}
                >
                  <span
                    className={`size-1.5 shrink-0 rounded-full ${dotClass}`}
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {s.source?.name || s.source?.remoteUid}
                  </span>
                </button>
              )
            })}
          </div>
        ))}

        {visibleSubs.length === 0 && !loading && (
          <p className="px-2 py-2 text-xs text-muted-foreground">
            {overview && !missing.includes("subscriptions")
              ? "暂无订阅"
              : loading || refreshing
                ? "加载中…"
                : "订阅未加载"}
          </p>
        )}
      </div>

      {(attentionAccountsCount > 0 ||
        (overview && !overview.galleryDlAvailable)) && (
        <>
          <Separator />
          <div className="flex flex-col gap-1 p-2.5">
            {attentionAccountsCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setView("accounts")
                  setMobileNavOpen(false)
                }}
                className="flex items-center gap-2 rounded-lg bg-destructive/10 px-2.5 py-1.5 text-left text-xs text-destructive hover:bg-destructive/15"
              >
                <AlertCircle className="size-3.5 shrink-0" />
                <span className="truncate">
                  {attentionAccountsCount} 个账号待处理
                </span>
              </button>
            )}
            {overview && !overview.galleryDlAvailable && (
              <button
                type="button"
                onClick={() => {
                  setView("accounts")
                  setMobileNavOpen(false)
                }}
                className="flex items-center gap-2 rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-left text-xs text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
              >
                <ShieldAlert className="size-3.5 shrink-0" />
                <span className="truncate">未检测到 gallery-dl</span>
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )

  const viewTitle: Record<ViewId, string> = {
    posts: activeSourceLabel ? activeSourceLabel : "动态",
    favorites: "收藏",
    publishing: "发布中心",
    subscriptions: "订阅",
    jobs: "任务",
    accounts: "账号",
  }

  return (
    <div className="relative flex h-full min-h-0 w-full overflow-hidden rounded-xl border border-border bg-card">
      <aside className="hidden w-56 shrink-0 border-r border-border bg-muted/20 md:block">
        {renderSidebarContent()}
      </aside>

      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent side="left" className="w-64 p-0">
          <SheetHeader className="border-b border-border px-4 py-3">
            <SheetTitle>导航</SheetTitle>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-hidden">
            {renderSidebarContent()}
          </div>
        </SheetContent>
      </Sheet>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              variant="ghost"
              size="icon-sm"
              className="md:hidden"
              aria-label="打开导航"
              onClick={() => setMobileNavOpen(true)}
            >
              <Menu />
            </Button>
            <h2 className="truncate text-sm font-semibold text-foreground">
              {viewTitle[view]}
            </h2>
            {view === "posts" && activeSourceLabel && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => selectAuthor("")}
              >
                <X className="size-3" />
                全部
              </Button>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {view === "subscriptions" && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setRootsDialogOpen(true)}
                >
                  <FolderOpen className="size-3.5" />
                  目录
                </Button>
                <Button
                  size="sm"
                  onClick={() => {
                    setEditingSub(null)
                    setSubDialogOpen(true)
                  }}
                >
                  <Plus className="size-3.5" />
                  新增订阅
                </Button>
              </>
            )}
            {view === "accounts" && (
              <Button size="sm" onClick={() => setAccountDialog("new")}>
                <Plus className="size-3.5" />
                绑定账号
              </Button>
            )}
            {stale && !unavailable && (
              <span role="status" className="text-xs text-muted-foreground">
                正在重试
              </span>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={stale ? "重试刷新" : "刷新"}
              disabled={refreshing}
              onClick={() => void loadAll("refresh")}
            >
              <RefreshCw
                className={`size-3.5 ${refreshing ? "animate-spin" : ""}`}
              />
            </Button>
          </div>
        </header>

        <div
          key={view}
          className="relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
        >
          {overview &&
            !unavailable &&
            !loading &&
            !accounts.length &&
            view === "subscriptions" && (
              <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs">
                绑定采集账号后即可订阅作者。
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => setAccountDialog("new")}
                >
                  绑定账号
                </Button>
              </div>
            )}
          {unavailable ? (
            <Empty className="h-full">
              <EmptyHeader>
                <EmptyTitle>暂时无法连接社交服务</EmptyTitle>
                <EmptyDescription>正在自动重试</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button
                  size="sm"
                  disabled={refreshing}
                  onClick={() => void loadAll("refresh")}
                >
                  立即重试
                </Button>
              </EmptyContent>
            </Empty>
          ) : loading ? (
            <div className="flex flex-col gap-3 p-4">
              {Array.from({ length: 5 }).map((_, i) => (
                <div
                  key={i}
                  className="flex flex-col gap-2 rounded-lg border border-border/60 p-3"
                >
                  <div className="flex items-center justify-between gap-4">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-4 w-16" />
                  </div>
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-3 w-2/3" />
                </div>
              ))}
            </div>
          ) : view === "publishing" ? (
            <Publishing
              deliveryId={deliveryId}
              roots={roots}
              onRoots={() => setRootsDialogOpen(true)}
              refreshing={refreshing}
            />
          ) : view === "favorites" ? (
            <Favorites
              onLimits={(account) => setTransfer({ account })}
              onJobs={() => {
                setJobOffset(0)
                setJobTab("all")
                setView("jobs")
              }}
              accounts={accounts}
              roots={roots}
              jobs={jobs}
              refresh={() => loadAll("poll")}
              onAccounts={() => setView("accounts")}
              onRoots={() => setRootsDialogOpen(true)}
              onMedia={openMedia}
              onCopy={copyArchivePath}
            />
          ) : view === "posts" ? (
            <div className="flex h-full min-h-0 flex-col">
              <div className="flex max-h-[45dvh] shrink-0 flex-wrap items-center gap-2 overflow-y-auto border-b bg-card px-4 py-2">
                <div className="relative min-w-40 flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        setPostQuery(searchInput)
                        filterPosts({ q: searchInput })
                      }
                    }}
                    placeholder="搜索正文、作者或 ID"
                    className="h-7 pl-8 text-xs"
                  />
                </div>
                <Tabs
                  className="min-w-0 max-w-full"
                  value={postStateFilter || "all"}
                  onValueChange={(next) => {
                    const mapped =
                      next === "all"
                        ? ""
                        : (next as
                            | "complete"
                            | "available"
                            | "partial"
                            | "restricted"
                            | "text")
                    setPostStateFilter(mapped)
                    filterPosts({ state: mapped })
                  }}
                >
                  <TabsList className="h-auto! max-w-full flex-wrap [&_[role=tab]]:h-7">
                    <TabsTrigger value="all" className="text-xs">
                      全部
                    </TabsTrigger>
                    <TabsTrigger value="complete" className="text-xs">
                      已下载
                    </TabsTrigger>
                    <TabsTrigger value="available" className="text-xs">
                      可下载
                    </TabsTrigger>
                    <TabsTrigger value="partial" className="text-xs">
                      部分下载
                    </TabsTrigger>
                    <TabsTrigger value="restricted" className="text-xs">
                      受限
                    </TabsTrigger>
                    <TabsTrigger value="text" className="text-xs">
                      纯文字
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
                {pageStarts.length > 0 && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => void changePage(pageStarts.slice(0, -1))}
                  >
                    上一页
                  </Button>
                )}
                {hasOlder && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      void changePage([
                        ...pageStarts,
                        posts[posts.length - 1].id,
                      ])
                    }
                  >
                    更早作品
                  </Button>
                )}
                {author?.state === "active" && !hasOlder && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      void runAction(
                        () =>
                          api(`/v1/subscriptions/${author.id}/browse`, {
                            method: "POST",
                          }),
                        "已排队加载历史作品，不下载附件"
                      )
                    }
                  >
                    加载作者历史
                  </Button>
                )}
                {pageIds.length > 0 && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      setSelected((prev) =>
                        pageSelected
                          ? prev.filter((id) => !pageIds.includes(id))
                          : Array.from(new Set([...prev, ...pageIds])).slice(
                              0,
                              200
                            )
                      )
                    }
                  >
                    {pageSelected ? "取消本页" : "全选本页"}
                  </Button>
                )}
                {selected.length > 0 && (
                  <>
                    <Button
                      size="xs"
                      onClick={() =>
                        download(selected.map((postId) => ({ postId })))
                      }
                    >
                      下载所选 ({selected.length}，本页{" "}
                      {pageIds.filter((id) => selected.includes(id)).length})
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => setSelected([])}
                    >
                      取消选择
                    </Button>
                  </>
                )}
                {hasPostFilters && (
                  <Button variant="ghost" size="xs" onClick={clearPostFilters}>
                    清除
                  </Button>
                )}
              </div>

              {filteredPosts.length === 0 ? (
                <div className="flex min-h-0 flex-1 overflow-y-auto p-6">
                  {accounts.length === 0 ? (
                    <Empty>
                      <EmptyHeader>
                        <EmptyMedia variant="icon">
                          <UserCheck />
                        </EmptyMedia>
                        <EmptyTitle>尚未绑定账号</EmptyTitle>
                        <EmptyDescription>
                          绑定平台账号后，即可添加需要跟踪的作者。
                        </EmptyDescription>
                      </EmptyHeader>
                      <EmptyContent>
                        <Button
                          size="sm"
                          onClick={() => setAccountDialog("new")}
                        >
                          绑定账号
                        </Button>
                      </EmptyContent>
                    </Empty>
                  ) : visibleSubs.length === 0 ? (
                    <Empty>
                      <EmptyHeader>
                        <EmptyMedia variant="icon">
                          <Users />
                        </EmptyMedia>
                        <EmptyTitle>尚未添加订阅</EmptyTitle>
                        <EmptyDescription>
                          粘贴作者主页后即可持续跟踪并归档到本地目录。
                        </EmptyDescription>
                      </EmptyHeader>
                      <EmptyContent>
                        <Button
                          size="sm"
                          onClick={() => {
                            setEditingSub(null)
                            setSubDialogOpen(true)
                          }}
                        >
                          新增订阅
                        </Button>
                      </EmptyContent>
                    </Empty>
                  ) : (
                    <Empty>
                      <EmptyHeader>
                        <EmptyMedia variant="icon">
                          <Newspaper />
                        </EmptyMedia>
                        <EmptyTitle>
                          {hasPostFilters ? "没有匹配的作品" : "暂无作品记录"}
                        </EmptyTitle>
                        <EmptyDescription>
                          {hasPostFilters
                            ? "尝试调整筛选条件或清除搜索词。"
                            : "可在「订阅」中点击「立即同步」拉取最新内容。"}
                        </EmptyDescription>
                      </EmptyHeader>
                      <EmptyContent>
                        {hasPostFilters ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={clearPostFilters}
                          >
                            清除筛选
                          </Button>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setView("subscriptions")}
                          >
                            前往订阅
                          </Button>
                        )}
                      </EmptyContent>
                    </Empty>
                  )}
                </div>
              ) : (
                <div className="relative min-h-0 flex-1 divide-y divide-border overflow-y-auto overscroll-contain">
                  {filteredPosts.map((p) => {
                    const cover =
                      p.assets?.find(
                        (a) =>
                          a.state === "done" && p.rootId?.startsWith("lib_")
                      ) ?? p.assets?.[0]
                    const canDownload = canDownloadPost(p)
                    const restricted = p.assetsRestricted ?? 0
                    const multi = p.assetsTotal > 1
                    const complete =
                      p.assetsTotal > 0 && p.assetsCompleted === p.assetsTotal
                    return (
                      <article
                        key={p.id}
                        className="group relative flex flex-col gap-1.5 px-4 py-3 transition-colors hover:bg-muted/40"
                      >
                        <div className="grid grid-cols-[1rem_3.5rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1 sm:grid-cols-[1rem_3.5rem_minmax(0,1fr)_auto] sm:gap-x-3">
                          <div className="relative self-center">
                            {canDownload && (
                              <Checkbox
                                aria-label={`选择作品 ${p.id}`}
                                checked={selected.includes(p.id)}
                                disabled={
                                  selected.length >= 200 &&
                                  !selected.includes(p.id)
                                }
                                onCheckedChange={(v) =>
                                  setSelected((prev) =>
                                    v
                                      ? [...prev, p.id]
                                      : prev.filter((id) => id !== p.id)
                                  )
                                }
                              />
                            )}
                          </div>
                          <div className="row-span-2 sm:row-span-1">
                            {cover && (
                              <button
                                onClick={() => setDetailPostId(p.id)}
                                className="shrink-0"
                              >
                                <MediaThumbnail post={p} assetId={cover.id} />
                              </button>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => setDetailPostId(p.id)}
                            className="flex min-w-0 flex-1 flex-col gap-1 text-left"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-sm font-medium text-foreground">
                                {p.authorName || p.authorUid}
                              </span>
                              <span className="text-xs text-muted-foreground">
                                {formatTime(p.publishedAt)}
                              </span>
                              {p.pinned && (
                                <Badge variant="secondary">置顶</Badge>
                              )}
                              {restricted > 0 && (
                                <Badge variant="outline">
                                  <LockKeyhole className="size-3" />
                                  充电专属{multi ? " " + restricted : ""}
                                </Badge>
                              )}
                              {p.assetsFailed > 0 && (
                                <Badge variant="destructive">
                                  {multi
                                    ? "失败 " + p.assetsFailed
                                    : "下载失败"}
                                </Badge>
                              )}
                              {complete ? (
                                <Badge variant="secondary">已下载</Badge>
                              ) : multi ? (
                                <span className="text-xs tabular-nums text-muted-foreground">
                                  已下载 {p.assetsCompleted}/{p.assetsTotal}
                                </span>
                              ) : p.assets?.[0]?.state === "downloading" ? (
                                <Badge variant="outline">下载中</Badge>
                              ) : null}
                            </div>
                            <p className="line-clamp-2 text-xs leading-5 break-words whitespace-pre-wrap text-foreground/85">
                              {p.text ||
                                p.title ||
                                (!p.assetsTotal ? "无正文内容" : null)}
                            </p>
                          </button>
                          <div className="col-start-3 flex flex-wrap items-center gap-1.5 sm:col-start-4 sm:self-center">
                            {canDownload && (
                              <Button
                                size="xs"
                                onClick={() => download([{ postId: p.id }])}
                              >
                                {p.assetsFailed > 0 ? "重试" : "下载"}
                              </Button>
                            )}
                            {p.archiveRelDir && p.assetsCompleted > 0 && (
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                title="在媒体库打开"
                                aria-label="在媒体库打开"
                                onClick={() => openMedia(p)}
                              >
                                <FolderOpen className="size-3.5" />
                              </Button>
                            )}
                            <DropdownMenu>
                              <DropdownMenuTrigger
                                render={
                                  <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label="更多操作"
                                  >
                                    <MoreHorizontal className="size-3.5" />
                                  </Button>
                                }
                              />
                              <DropdownMenuContent align="end">
                                <DropdownMenuGroup>
                                  <DropdownMenuItem
                                    onClick={() => setDetailPostId(p.id)}
                                  >
                                    查看明细
                                  </DropdownMenuItem>
                                  {p.url && (
                                    <DropdownMenuItem
                                      onClick={() =>
                                        window.open(
                                          p.url,
                                          "_blank",
                                          "noopener,noreferrer"
                                        )
                                      }
                                    >
                                      <ExternalLink />
                                      打开原文
                                    </DropdownMenuItem>
                                  )}
                                  {p.archiveRelDir && p.assetsCompleted > 0 && (
                                    <DropdownMenuItem
                                      onClick={() =>
                                        void runAction(
                                          () =>
                                            api(
                                              "/v1/posts/" +
                                                p.id +
                                                "/check-archive",
                                              { method: "POST" }
                                            ),
                                          "已核对现有附件与清单"
                                        )
                                      }
                                    >
                                      <ListChecks />
                                      检查并修复清单
                                    </DropdownMenuItem>
                                  )}
                                  {p.archiveRelDir && p.assetsCompleted > 0 && (
                                    <DropdownMenuItem
                                      onClick={() => void copyArchivePath(p)}
                                    >
                                      <Copy />
                                      复制归档路径
                                    </DropdownMenuItem>
                                  )}
                                </DropdownMenuGroup>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </div>
                      </article>
                    )
                  })}
                </div>
              )}
            </div>
          ) : view === "subscriptions" ? (
            visibleSubs.length === 0 ? (
              <div className="flex h-full p-6">
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <Users />
                    </EmptyMedia>
                    <EmptyTitle>暂无订阅规则</EmptyTitle>
                    <EmptyDescription>
                      添加作者后，可按周期自动发现并归档到本地目录。
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setRootsDialogOpen(true)}
                      >
                        管理目录
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => {
                          setEditingSub(null)
                          setSubDialogOpen(true)
                        }}
                      >
                        新增订阅
                      </Button>
                    </div>
                  </EmptyContent>
                </Empty>
              </div>
            ) : (
              <div className="divide-y divide-border">
                {visibleSubs.map((s) => {
                  const rootPath =
                    roots.find((r) => r.id === s.rootId)?.path || s.rootPath
                  const acc = accountById[s.accountId]
                  const accAlert = accountNeedsAttention(acc?.state)
                  return (
                    <div
                      key={s.id}
                      className="flex flex-col gap-1.5 px-4 py-3 transition-colors hover:bg-muted/40"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => selectAuthor(s.sourceId)}
                              className="truncate text-sm font-medium text-foreground hover:underline"
                            >
                              {s.source?.name || s.source?.remoteUid}
                            </button>
                            <Badge variant="outline">
                              {PLATFORM_LABEL[s.source?.platform || ""] ||
                                s.source?.platform}
                            </Badge>
                            <Badge
                              variant={
                                s.state === "active" ? "secondary" : "outline"
                              }
                            >
                              {STATE_LABEL[s.state] || s.state}
                            </Badge>
                            <Badge variant="outline">
                              {s.mode === "archive" ? "自动下载" : "仅关注"}
                            </Badge>
                            {accAlert && (
                              <Badge variant="destructive">
                                账号{STATE_LABEL[acc.state] || acc.state}
                              </Badge>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                            <span>{formatInterval(s.intervalMinutes)}</span>
                            <span>上次成功：{formatTime(s.lastSuccessAt)}</span>
                            <span>下次：{formatTime(s.nextRunAt)}</span>
                            <span className="truncate">
                              账号：
                              {s.accountName || acc?.loginUid || s.accountId}
                            </span>
                            {rootPath && (
                              <span className="truncate font-mono text-[11px]">
                                {rootPath}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() =>
                              void runAction(
                                () =>
                                  api(`/v1/subscriptions/${s.id}/sync`, {
                                    method: "POST",
                                  }),
                                "已入队同步任务"
                              )
                            }
                          >
                            <RefreshCw className="size-3" />
                            立即同步
                          </Button>
                          <DropdownMenu>
                            <DropdownMenuTrigger
                              render={
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label="更多操作"
                                >
                                  <MoreHorizontal className="size-3.5" />
                                </Button>
                              }
                            />
                            <DropdownMenuContent align="end">
                              <DropdownMenuGroup>
                                <DropdownMenuItem
                                  onClick={() => {
                                    setEditingSub(s)
                                    setSubDialogOpen(true)
                                  }}
                                >
                                  <Edit3 />
                                  编辑规则
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  disabled={s.state !== "active"}
                                  onClick={() =>
                                    setTransfer({
                                      subscription: {
                                        ...s,
                                        accountName:
                                          s.accountName || acc?.loginUid,
                                      },
                                    })
                                  }
                                >
                                  <RotateCcw />
                                  补采历史
                                </DropdownMenuItem>
                                {s.state === "active" ? (
                                  <DropdownMenuItem
                                    onClick={() =>
                                      void runAction(() =>
                                        api(`/v1/subscriptions/${s.id}/state`, {
                                          method: "POST",
                                          body: JSON.stringify({
                                            action: "pause",
                                          }),
                                        })
                                      )
                                    }
                                  >
                                    <Pause />
                                    暂停
                                  </DropdownMenuItem>
                                ) : (
                                  <DropdownMenuItem
                                    onClick={() =>
                                      void runAction(() =>
                                        api(`/v1/subscriptions/${s.id}/state`, {
                                          method: "POST",
                                          body: JSON.stringify({
                                            action: "resume",
                                          }),
                                        })
                                      )
                                    }
                                  >
                                    <Play />
                                    恢复
                                  </DropdownMenuItem>
                                )}
                              </DropdownMenuGroup>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                variant="destructive"
                                onClick={() => setUnsubTarget(s)}
                              >
                                <Trash2 />
                                退订
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </div>
                      {s.coverageGap && (
                        <p className="rounded-md bg-amber-500/10 px-2.5 py-1 text-xs text-amber-700 dark:text-amber-300">
                          覆盖缺口：{s.coverageGap}
                        </p>
                      )}
                    </div>
                  )
                })}
              </div>
            )
          ) : view === "jobs" ? (
            <div className="flex h-full min-h-0 flex-col">
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-card px-4 py-2">
                <Tabs
                  className="min-w-0 max-w-full"
                  value={jobTab}
                  onValueChange={(next) => {
                    setJobOffset(0)
                    setFilteredJobs([])
                    setJobTab(next as typeof jobTab)
                  }}
                >
                  <TabsList className="h-auto! max-w-full flex-wrap [&_[role=tab]]:h-7">
                    <TabsTrigger value="all" className="text-xs">
                      全部 ({jobCounts.all})
                    </TabsTrigger>
                    <TabsTrigger value="attention" className="text-xs">
                      需处理 ({attentionJobsCount})
                    </TabsTrigger>
                    <TabsTrigger value="active" className="text-xs">
                      进行中 ({activeJobsCount})
                    </TabsTrigger>
                    <TabsTrigger value="done" className="text-xs">
                      已完成
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
                {jobCounts[jobTab] > 60 && (
                  <div className="flex items-center gap-2 text-xs">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={refreshing || jobOffset === 0}
                      onClick={() => setJobOffset((v) => Math.max(v - 60, 0))}
                    >
                      上一页
                    </Button>
                    {jobOffset + 1}–{Math.min(jobOffset + 60, jobCounts[jobTab])}{" "}
                    / {jobCounts[jobTab]}
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={refreshing || jobOffset + 60 >= jobCounts[jobTab]}
                      onClick={() => setJobOffset((v) => v + 60)}
                    >
                      下一页
                    </Button>
                  </div>
                )}
              </div>
              {filteredJobs.length === 0 ? (
                <div className="flex min-h-0 flex-1 overflow-y-auto p-6">
                  <Empty>
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <ListChecks />
                      </EmptyMedia>
                      <EmptyTitle>当前分类暂无任务</EmptyTitle>
                    </EmptyHeader>
                  </Empty>
                </div>
              ) : (
                <div className="relative min-h-0 flex-1 divide-y divide-border overflow-y-auto overscroll-contain">
                  {filteredJobs.map((j) => {
                    const isRunning =
                      j.state === "queued" || j.state === "running"
                    const managed = j.businessKey?.startsWith("transfer:")
                    const author = subs.find(
                      (sub) => sub.id === j.subscriptionId
                    )?.source
                    const control = (action: string) =>
                      void runAction(() =>
                        api(`/v1/jobs/${j.id}/control`, {
                          method: "POST",
                          body: JSON.stringify({ action }),
                        })
                      )
                    const canRetry =
                      (managed && j.state === "failed") ||
                      (!managed &&
                        !isRunning &&
                        j.state !== "succeeded" &&
                        (j.kind === "sync_incremental" ||
                          j.kind === "sync_backfill" ||
                          j.kind === "download_post"))
                    return (
                      <div
                        key={j.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                      >
                        <div className="min-w-0 basis-56 grow">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="max-w-full break-words text-sm font-medium text-foreground">
                              {author &&
                                (author.name || author.remoteUid) + " · "}
                              {JOB_KIND_LABEL[j.kind] || j.kind}
                            </span>
                            <Badge
                              variant={
                                j.state === "succeeded"
                                  ? "secondary"
                                  : j.state === "failed" ||
                                      j.state === "blocked"
                                    ? "destructive"
                                    : "outline"
                              }
                            >
                              {j.state === "waiting" &&
                              j.errorCode === "budget_wait"
                                ? "等待额度恢复"
                                : j.state === "succeeded" && j.progress?.restricted
                                  ? "已完成，含受限内容"
                                  : STATE_LABEL[j.state] || j.state}
                            </Badge>
                            {j.attempt > 0 && (
                              <span className="text-muted-foreground">
                                第 {j.attempt + 1} 次
                              </span>
                            )}
                          </div>
                          <JobDetails job={j} />
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {j.state !== "waiting" && (
                            <span className="mr-1 text-muted-foreground tabular-nums">
                              {formatTime(j.updatedAt)}
                            </span>
                          )}
                          {managed && (isRunning || j.state === "waiting") && (
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => control("pause")}
                            >
                              <Pause />
                              暂停
                            </Button>
                          )}
                          {managed &&
                            (j.state === "paused" || j.state === "blocked") && (
                              <Button
                                size="xs"
                                onClick={() => control("resume")}
                              >
                                <Play />
                                继续
                              </Button>
                            )}
                          {(isRunning ||
                            (managed &&
                              ["paused", "waiting", "blocked"].includes(
                                j.state
                              ))) && (
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() =>
                                void runAction(
                                  () =>
                                    api(`/v1/jobs/${j.id}/control`, {
                                      method: "POST",
                                      body: JSON.stringify({
                                        action: "cancel",
                                      }),
                                    }),
                                  "已发送取消指令"
                                )
                              }
                            >
                              <Square className="size-3" />
                              取消
                            </Button>
                          )}
                          {canRetry && (
                            <Button
                              size="xs"
                              onClick={() =>
                                void runAction(
                                  () =>
                                    api(`/v1/jobs/${j.id}/control`, {
                                      method: "POST",
                                      body: JSON.stringify({ action: "retry" }),
                                    }),
                                  "已重新入队"
                                )
                              }
                            >
                              <RotateCcw className="size-3" />
                              重试
                            </Button>
                          )}
                          {!managed && j.state === "blocked" && (
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() =>
                                void runAction(
                                  () =>
                                    api(`/v1/jobs/${j.id}/control`, {
                                      method: "POST",
                                      body: JSON.stringify({
                                        action: "reconcile",
                                      }),
                                    }),
                                  "已完成核对"
                                )
                              }
                            >
                              核对
                            </Button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-4 p-4">
              <PublisherAccounts />
              <h3 className="text-sm font-medium">采集账号</h3>
              {availablePlatforms.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs">
                  {availablePlatforms.map((pl) => (
                    <div
                      key={pl.platform}
                      className="inline-flex items-center gap-1.5 pr-2"
                    >
                      <span className="font-medium text-foreground">
                        {pl.displayName}
                      </span>
                      {pl.listFeed && pl.downloadAsset ? (
                        <Badge variant="secondary">可用</Badge>
                      ) : (
                        <Badge variant="outline" title={pl.statusNote}>
                          采集不可用
                        </Badge>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {accounts.length === 0 ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <UserCheck />
                    </EmptyMedia>
                    <EmptyTitle>尚未绑定账号</EmptyTitle>
                    <EmptyDescription>
                      从 OpenCLI 连接的浏览器绑定平台账号。
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button size="sm" onClick={() => setAccountDialog("new")}>
                      绑定账号
                    </Button>
                  </EmptyContent>
                </Empty>
              ) : (
                <div className="divide-y divide-border overflow-hidden rounded-xl border border-border">
                  {accounts.map((a) => (
                    <div
                      key={a.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/40"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-medium text-foreground">
                            {a.displayName || a.loginUid}
                          </span>
                          <Badge variant="outline">
                            {PLATFORM_LABEL[a.platform] || a.platform}
                          </Badge>
                          <Badge
                            variant={
                              a.state === "ready"
                                ? "secondary"
                                : accountNeedsAttention(a.state)
                                  ? "destructive"
                                  : "outline"
                            }
                          >
                            {STATE_LABEL[a.state] || a.state}
                          </Badge>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                          <span className="font-mono">UID {a.loginUid}</span>
                          <span>
                            关联 {subCountByAccount[a.id] ?? 0} 个订阅
                          </span>
                          <span>最近核验：{formatTime(a.lastVerifiedAt)}</span>
                          {a.blockedUntil && (
                            <span className="text-destructive">
                              冷却至：{formatTime(a.blockedUntil)}
                            </span>
                          )}
                        </div>
                        {a.lastError && (
                          <p className="mt-1 text-xs break-all text-destructive">
                            {a.lastError}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => setTransfer({ account: a })}
                        >
                          采集频率
                        </Button>
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            void runAction(
                              () =>
                                api(`/v1/accounts/${a.id}/check`, {
                                  method: "POST",
                                }),
                              "已完成身份核验"
                            )
                          }
                        >
                          核验
                        </Button>
                        {availablePlatforms.some(
                          (pl) => pl.platform === a.platform
                        ) &&
                          a.state !== "risk_paused" && (
                            <Button
                              size="xs"
                              onClick={() => setAccountDialog(a)}
                            >
                              更新登录态
                            </Button>
                          )}
                        {a.state === "risk_paused" && (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() =>
                              void runAction(
                                () =>
                                  api(`/v1/accounts/${a.id}/state`, {
                                    method: "POST",
                                    body: JSON.stringify({
                                      action: "acknowledgeRisk",
                                    }),
                                  }),
                                "已标记待核验"
                              )
                            }
                          >
                            确认风险
                          </Button>
                        )}
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label="更多操作"
                              >
                                <MoreHorizontal className="size-3.5" />
                              </Button>
                            }
                          />
                          <DropdownMenuContent align="end">
                            <DropdownMenuGroup>
                              {a.state === "disabled" ? (
                                <DropdownMenuItem
                                  onClick={() =>
                                    void runAction(() =>
                                      api(`/v1/accounts/${a.id}/state`, {
                                        method: "POST",
                                        body: JSON.stringify({
                                          action: "enable",
                                        }),
                                      })
                                    )
                                  }
                                >
                                  <Play />
                                  启用
                                </DropdownMenuItem>
                              ) : (
                                a.state !== "disconnected" && (
                                  <DropdownMenuItem
                                    onClick={() =>
                                      void runAction(() =>
                                        api(`/v1/accounts/${a.id}/state`, {
                                          method: "POST",
                                          body: JSON.stringify({
                                            action: "disable",
                                          }),
                                        })
                                      )
                                    }
                                  >
                                    <Pause />
                                    禁用
                                  </DropdownMenuItem>
                                )
                              )}
                            </DropdownMenuGroup>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              variant="destructive"
                              onClick={() =>
                                void runAction(
                                  () =>
                                    api(`/v1/accounts/${a.id}/state`, {
                                      method: "POST",
                                      body: JSON.stringify({
                                        action: "disconnect",
                                      }),
                                    }),
                                  "已断开授权并清理凭据"
                                )
                              }
                            >
                              断开授权
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {transfer && (
        <TransferDialog
          target={transfer}
          close={() => setTransfer(null)}
          saved={(history) => {
            setTransfer(null)
            if (history) {
              setJobOffset(0)
              setView("jobs")
              setJobTab("all")
            }
            notifyToast(history ? "已创建历史回填任务" : "已保存账号采集频率")
            void loadAll("refresh")
          }}
        />
      )}
      <SubscriptionDialog
        platforms={availablePlatforms}
        open={subDialogOpen}
        onOpenChange={setSubDialogOpen}
        editing={editingSub}
        defaultRootId={subs.find((sub) => sub.mode === "archive")?.rootId}
        accounts={accounts}
        roots={roots}
        onOpenRoots={() => setRootsDialogOpen(true)}
        onSaved={(msg) => {
          notifyToast(msg)
          void loadAll("poll")
        }}
        onError={(msg) => notifyToast(msg, { tone: "error" })}
      />

      <RootsDialog
        open={rootsDialogOpen}
        onOpenChange={setRootsDialogOpen}
        roots={roots}
        onChanged={(msg) => {
          notifyToast(msg)
          void loadAll("poll")
        }}
        onError={(msg) => notifyToast(msg, { tone: "error" })}
      />

      <AddAccountDialog
        platforms={availablePlatforms}
        open={accountDialog !== null}
        onOpenChange={(open) => {
          if (!open) setAccountDialog(null)
        }}
        account={accountDialog === "new" ? null : accountDialog}
        onDone={(msg) => {
          notifyToast(msg)
          void loadAll("poll")
        }}
        onError={(msg) => notifyToast(msg, { tone: "error" })}
      />

      <PostDetailSheet
        key={detailPostId || "closed"}
        post={detailPost}
        roots={roots}
        onClose={() => setDetailPostId(null)}
        onOpenMedia={openMedia}
        onCopyPath={(p) => void copyArchivePath(p)}
        onDownload={(p, assetIds) => download([{ postId: p.id, assetIds }])}
        onCheckAccess={(p) =>
          void runAction(
            () =>
              api("/v1/posts/" + p.id + "/retry-assets?checkAccess=1", {
                method: "POST",
              }),
            "已排队重新下载充电专属视频"
          )
        }
      />

      <UnsubscribeAlertDialog
        target={unsubTarget}
        onOpenChange={(open) => {
          if (!open) setUnsubTarget(null)
        }}
        onConfirm={(sub) => {
          setUnsubTarget(null)
          void runAction(
            () => api(`/v1/subscriptions/${sub.id}`, { method: "DELETE" }),
            "已退订（本地归档文件已保留）"
          )
        }}
      />
    </div>
  )
}
