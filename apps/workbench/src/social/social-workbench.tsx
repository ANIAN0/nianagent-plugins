"use client"
import { readPageContext } from "@/workbench/page-context"

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  Archive,
  AlertCircle,
  Bookmark,
  FolderOpen,
  Inbox,
  ListChecks,
  Menu,
  Newspaper,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  UserCheck,
  Users,
  X,
} from "lucide-react"
import { Button } from "@/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/ui/empty"
import { Separator } from "@/ui/separator"
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/ui/sheet"
import { Skeleton } from "@/ui/skeleton"
import { TransferDialog } from "./transfers"
import { ViewStateProvider, useViewState, viewKey } from "./view-state"
import { Favorites } from "./favorites"
import { Publishing } from "./publishing"
import { PostsView, type PostStateFilter } from "./posts-view"
import {
  ArchiveRoots,
  ArchiveView,
  JobPosts,
  RelatedJobs,
} from "./archive-view"
import type { PostActions } from "./post-list"
import { SubscriptionsView } from "./subscriptions-view"
import {
  BatchImpact,
  BatchesView,
  type Batch,
  type BatchIssue,
  type BatchPage,
} from "./batches-view"
import { AccountsView } from "./jobs-accounts-view"
import { notifyToast } from "@/workbench/plugin-client"
import {
  AddAccountDialog,
  RootsDialog,
  SubscriptionDialog,
  UnsubscribeAlertDialog,
} from "./dialogs"
import {
  accountNeedsAttention,
  api,
  PLATFORM_LABEL,
  type Account,
  type Job,
  type Overview,
  type Post,
  type Root,
  type Subscription,
  type ViewId,
} from "./types"

export function SocialWorkbench() {
  return (
    <ViewStateProvider>
      <Workbench />
    </ViewStateProvider>
  )
}

function Workbench() {
  const [deliveryId, setDeliveryId] = useState<string>()
  const [view, setView] = useState<ViewId>(
    deliveryId === undefined ? "posts" : "publishing"
  )
  useEffect(() => {
    let last: string | undefined
    function syncTarget() {
      if (new URLSearchParams(location.search).has("handoff"))
        setView("publishing")
      const delivery = readPageContext()?.deliveryId
      const id = typeof delivery === "string" ? delivery : undefined
      if (id === last) return
      last = id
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

  const [selectedSourceId, setSelectedSourceId] = useState("")
  const source = viewKey("posts", selectedSourceId)
  const [searchInput, setSearchInput] = useViewState(source, "search", "")
  const [filters, setFilters] = useViewState(source, "filters", {
    state: "" as PostStateFilter,
    q: "",
    opened: "",
  })
  const { state: postStateFilter, q: postQuery, opened } = filters
  const scope = viewKey(source, filters)
  const [pageStarts, changePage] = useViewState<string[]>(scope, "pages", [])
  const [selected, setSelected] = useViewState<string[]>(scope, "selected", [])
  const params = new URLSearchParams({ limit: "21" })
  const before = pageStarts.at(-1)
  if (before) params.set("before", before)
  if (opened) params.set("opened", opened)
  else if (!postStateFilter && !postQuery) params.set("feed", "stable")
  if (selectedSourceId) params.set("sourceId", selectedSourceId)
  if (postStateFilter) params.set("state", postStateFilter)
  if (postQuery) params.set("q", postQuery)
  const postPath = "/v1/posts?" + params.toString()
  const [page, setPage] = useState<{
    path: string
    posts: Post[]
    hasOlder: boolean
    count: number
    through: number
  }>()
  const currentPage = page?.path === postPath ? page : undefined
  const posts = currentPage?.posts ?? []
  const [failedPath, setFailedPath] = useState("")

  const [jobOffset, setJobOffset] = useState(0)
  const [jobCounts, setJobCounts] = useState({
    all: 0,
    attention: 0,
    active: 0,
    done: 0,
  })
  const [batches, setBatches] = useState<Batch[]>([])
  const [issues, setIssues] = useState<BatchIssue[]>([])
  const [batchDetail, setBatchDetail] = useState<string>()
  const [batchPosts, setBatchPosts] = useState<Batch>()
  const [stale, setStale] = useState(false)
  type Resource = ViewId | "overview" | "roots"
  const loaded = useRef(new Set<Resource>())
  const [missing, setMissing] = useState<Resource[]>([])
  const unavailable =
    missing.includes(view) ||
    (missing.includes("accounts") && view === "favorites") ||
    (missing.includes("accounts") &&
      (view === "subscriptions" || (view === "posts" && !posts.length))) ||
    (missing.includes("subscriptions") && view === "posts" && !posts.length) ||
    (missing.includes("roots") && view === "publishing")
  const rootWarning = useRef("")
  const loadSeq = useRef(0)
  const fetching = useRef(0)
  const staleFlag = useRef(false)
  const [jobs, setJobs] = useState<Job[]>([])

  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  const [archiveRoot, setArchiveRoot] = useState("")
  const [related, setRelated] = useState<Post>()
  const [jobPosts, setJobPosts] = useState<Job>()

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

  const postRequest = useRef(0)
  const activePath = useRef(postPath)
  const [opening, setOpening] = useState(false)

  // Refreshes and late mutation receipts must always read the current page.
  const loadPosts = useCallback(async (wake = true) => {
    const requestId = ++postRequest.current
    const path = activePath.current
    try {
      const result = await api<{
        posts: Post[]
        newCount?: number
        through?: number
      }>(path, undefined, wake)
      if (requestId !== postRequest.current) return
      setPage({
        path,
        posts: (result.posts ?? []).slice(0, 20),
        hasOlder: (result.posts?.length ?? 0) > 20,
        count: result.newCount ?? 0,
        through: result.through ?? 0,
      })
      setFailedPath("")
    } catch (error) {
      if (requestId !== postRequest.current) return
      setFailedPath(path)
      throw error
    }
  }, [])

  useLayoutEffect(() => {
    if (activePath.current === postPath) return
    activePath.current = postPath
    void loadPosts().catch(() => {})
  }, [postPath, loadPosts])

  async function openUpdates() {
    if (opening || !currentPage?.through) return
    setOpening(true)
    try {
      const result = await api<{ opened: string }>("/v1/posts/read", {
        method: "POST",
        body: JSON.stringify({
          sourceId: selectedSourceId,
          through: currentPage.through,
        }),
      })
      if (activePath.current === postPath) {
        setFilters({ ...filters, opened: result.opened })
      }
    } catch (e) {
      notifyToast(e instanceof Error ? e.message : "无法读取新增动态", {
        tone: "error",
      })
    } finally {
      setOpening(false)
    }
  }

  function filterPosts(next: { state?: PostStateFilter; q?: string }) {
    if (next.q !== undefined) setSearchInput(next.q)
    setFilters({
      state: next.state ?? postStateFilter,
      q: next.q?.trim() ?? postQuery,
      opened: "",
    })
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
            api<BatchPage>(
              "/v1/batches?live=1&limit=20&filter=" +
                jobTab +
                "&offset=" +
                jobOffset,
              undefined,
              wake
            ),
            (v) => {
              setJobs(v.live ?? [])
              setJobCounts(v.counts)
              setBatches(v.batches ?? [])
              setIssues(v.issues ?? [])
              if (jobOffset && jobOffset >= v.counts[jobTab]) setJobOffset(0)
            }
          ),
          load("posts", loadPosts(wake), () => {}),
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
      view !== "posts" &&
      view !== "jobs" &&
      !stale &&
      !hasActiveJobs &&
      !jobs.some((job) => job.state === "waiting")
    )
      return
    const timer = window.setInterval(
      () => {
        if (
          !stale &&
          !hasActiveJobs &&
          !jobs.some((j) => j.state === "waiting")
        ) {
          if (!document.hidden && !fetching.current) {
            if (view === "jobs") void loadAll("poll")
            else void loadPosts(false).catch(() => {})
          }
          return
        }
        void loadAll("poll")
      },
      stale
        ? 5000
        : hasActiveJobs
          ? 2500
          : jobs.some((j) => j.state === "waiting")
            ? 10000
            : 30000
    )
    return () => window.clearInterval(timer)
  }, [hasActiveJobs, jobs, loadAll, loadPosts, stale, view])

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

  const activeSourceLabel = useMemo(() => {
    if (!selectedSourceId) return ""
    const hit = visibleSubs.find((s) => s.sourceId === selectedSourceId)
    return hit?.source?.name || hit?.source?.remoteUid || selectedSourceId
  }, [selectedSourceId, visibleSubs])

  const runAction = async (fn: () => Promise<unknown>, okMessage?: string) => {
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
    const folder = !assetId && !p.rootId?.startsWith("lib_")
    void runAction(
      () =>
        api(
          `/v1/posts/${p.id}/open-media${folder ? "?folder=1" : assetId ? "?assetId=" + encodeURIComponent(assetId) : ""}`,
          { method: "POST" }
        ),
      folder ? "已请求打开作品目录" : "已请求在独立媒体库打开"
    )
  }

  const activeBySubscription = useMemo(() => {
    const result = new Map<string, Job[]>()
    for (const j of jobs) {
      if (
        !j.subscriptionId ||
        ![
          "queued",
          "running",
          "waiting",
          "paused",
          "blocked",
          "failed",
        ].includes(j.state)
      )
        continue
      const group = result.get(j.subscriptionId) ?? []
      group.push(j)
      result.set(j.subscriptionId, group)
    }
    return result
  }, [jobs])
  const impact = (sub: Subscription | null) => {
    const group = sub && activeBySubscription.get(sub.id)
    return group ? (
      <div className="space-y-1">
        <BatchImpact jobs={group} onBatch={setBatchDetail} />
        {(subDialogOpen || unsubTarget) && (
          <p className="text-xs text-muted-foreground">
            已有任务沿用原账号和保存位置。规则不再匹配时，相关任务会停止。
          </p>
        )}
      </div>
    ) : null
  }
  const author = visibleSubs.find((s) => s.sourceId === selectedSourceId)
  const actions: PostActions = {
    accounts,
    roots,
    jobs,
    runAction,
    onMedia: openMedia,
    onCopy: copyArchivePath,
    onRelated: setRelated,
    onAccount: setAccountDialog,
    onBatch: setBatchDetail,
    onRoots: () => setRootsDialogOpen(true),
    refresh: () => loadAll("refresh"),
  }

  const selectAuthor = (sourceId: string) => {
    setSelectedSourceId(sourceId)
    setView("posts")
    setMobileNavOpen(false)
  }

  const clearPostFilters = () => filterPosts({ state: "", q: "" })

  const hasPostFilters = Boolean(postStateFilter || postQuery)

  const renderSidebarContent = () => (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto overscroll-contain">
      <nav aria-label="主导航" className="flex flex-col gap-0.5 p-2.5">
        {(
          [
            { id: "posts", label: "动态", icon: Newspaper },
            { id: "favorites", label: "收藏", icon: Bookmark },
            { id: "archive", label: "本地归档", icon: Archive },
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

      {view === "archive" ? (
        <ArchiveRoots
          roots={roots}
          selected={archiveRoot}
          onSelect={(id) => {
            setArchiveRoot(id)
            setMobileNavOpen(false)
          }}
        />
      ) : (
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
      )}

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
    archive: "本地归档",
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
            {view === "archive" && (
              <Button size="sm" variant="outline" onClick={actions.onRoots}>
                <FolderOpen />
                管理目录
              </Button>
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
          ) : view === "archive" ? (
            <ArchiveView
              key={archiveRoot}
              actions={actions}
              location={{ id: archiveRoot, select: setArchiveRoot }}
            />
          ) : view === "favorites" ? (
            <Favorites
              {...actions}
              onLimits={(account) => setTransfer({ account })}
              onAccounts={() => setView("accounts")}
            />
          ) : view === "posts" ? (
            <PostsView
              scope={scope}
              pending={!currentPage}
              failed={failedPath === postPath}
              updates={currentPage?.count ?? 0}
              opening={opening}
              onUpdates={() => void openUpdates()}
              opened={!!opened}
              onEdit={(sub) => {
                setEditingSub(sub)
                setSubDialogOpen(true)
              }}
              onHistory={(subscription) => setTransfer({ subscription })}
              posts={posts}
              filteredPosts={filteredPosts}
              accounts={accounts}
              visibleSubs={visibleSubs}
              author={author}
              searchInput={searchInput}
              setSearchInput={setSearchInput}
              postStateFilter={postStateFilter}
              filterPosts={filterPosts}
              pageStarts={pageStarts}
              hasOlder={!!currentPage?.hasOlder}
              changePage={changePage}
              actions={actions}
              selected={selected}
              setSelected={setSelected}
              hasPostFilters={hasPostFilters}
              clearPostFilters={clearPostFilters}
              setAccountDialog={setAccountDialog}
              openNewSubDialog={() => {
                setEditingSub(null)
                setSubDialogOpen(true)
              }}
              setView={setView}
              runAction={runAction}
            />
          ) : view === "subscriptions" ? (
            <SubscriptionsView
              impact={impact}
              visibleSubs={visibleSubs}
              roots={roots}
              accountById={accountById}
              selectAuthor={selectAuthor}
              onOpenRoots={() => setRootsDialogOpen(true)}
              onNewSubscription={() => {
                setEditingSub(null)
                setSubDialogOpen(true)
              }}
              onEditSubscription={(s) => {
                setEditingSub(s)
                setSubDialogOpen(true)
              }}
              onBackfillSubscription={(s) => setTransfer({ subscription: s })}
              onUnsubscribe={setUnsubTarget}
              runAction={runAction}
            />
          ) : view === "jobs" ? (
            <BatchesView
              batches={batches}
              issues={issues}
              onBatch={setBatchDetail}
              onPosts={setBatchPosts}
              onStart={() => setView("favorites")}
              onHistory={(subscription) => setTransfer({ subscription })}
              actions={actions}
              jobTab={jobTab}
              setJobTab={(next) => {
                setJobOffset(0)
                if (next !== jobTab || jobOffset) setBatches([])
                setJobTab(next)
              }}
              jobCounts={jobCounts}
              jobOffset={jobOffset}
              setJobOffset={setJobOffset}
              refreshing={refreshing}
              subs={subs}
            />
          ) : (
            <AccountsView
              availablePlatforms={availablePlatforms}
              accounts={accounts}
              subCountByAccount={subCountByAccount}
              setAccountDialog={setAccountDialog}
              onEditLimits={(a) => setTransfer({ account: a })}
              runAction={runAction}
            />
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
        impact={impact(editingSub)}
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

      {batchPosts && (
        <JobPosts
          batch={batchPosts}
          actions={actions}
          close={() => setBatchPosts(undefined)}
        />
      )}
      {batchDetail && (
        <RelatedJobs
          batchId={batchDetail}
          actions={actions}
          subs={subs}
          close={() => setBatchDetail(undefined)}
          onPosts={related ? undefined : setJobPosts}
          issues={issues}
        />
      )}
      {jobPosts && (
        <JobPosts
          job={jobPosts}
          actions={actions}
          close={() => setJobPosts(undefined)}
        />
      )}
      {related && (
        <RelatedJobs
          issues={issues}
          onBatch={batchDetail ? undefined : setBatchDetail}
          post={related}
          actions={actions}
          subs={subs}
          close={() => setRelated(undefined)}
        />
      )}
      <UnsubscribeAlertDialog
        impact={impact(unsubTarget)}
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
