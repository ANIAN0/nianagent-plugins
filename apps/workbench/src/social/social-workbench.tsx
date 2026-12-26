"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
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
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/ui/empty"
import { Separator } from "@/ui/separator"
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/ui/sheet"
import { Skeleton } from "@/ui/skeleton"
import { TransferDialog } from "./transfers"
import { Favorites } from "./favorites"
import { Publishing } from "./publishing"
import { PostsView } from "./posts-view"
import { SubscriptionsView } from "./subscriptions-view"
import { AccountsView, JobsView } from "./jobs-accounts-view"
import { notifyToast } from "@/workbench/plugin-client"
import {
  AddAccountDialog,
  PostDetailSheet,
  RootsDialog,
  SubscriptionDialog,
  UnsubscribeAlertDialog,
} from "./dialogs"
import {
  accountNeedsAttention,
  canDownloadPost,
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
  const [deliveryId, setDeliveryId] = useState<string>()
  const [view, setView] = useState<ViewId>(
    deliveryId === undefined ? "posts" : "publishing"
  )
  useEffect(() => {
    let last = ""
    function syncTarget() {
      if (new URLSearchParams(location.search).has("handoff"))
        setView("publishing")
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
  useEffect(() => {
    postFilterRef.current = {
      sourceId: selectedSourceId,
      state: postStateFilter,
      q: postQuery,
    }
  }, [selectedSourceId, postStateFilter, postQuery])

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
            <PostsView
              posts={posts}
              filteredPosts={filteredPosts}
              accounts={accounts}
              visibleSubs={visibleSubs}
              author={author}
              searchInput={searchInput}
              setSearchInput={setSearchInput}
              setPostQuery={setPostQuery}
              postStateFilter={postStateFilter}
              setPostStateFilter={setPostStateFilter}
              filterPosts={filterPosts}
              pageStarts={pageStarts}
              hasOlder={hasOlder}
              changePage={changePage}
              pageIds={pageIds}
              pageSelected={pageSelected}
              selected={selected}
              setSelected={setSelected}
              hasPostFilters={hasPostFilters}
              clearPostFilters={clearPostFilters}
              download={download}
              openMedia={openMedia}
              copyArchivePath={copyArchivePath}
              setDetailPostId={setDetailPostId}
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
            <JobsView
              jobTab={jobTab}
              setJobTab={(next) => {
                setJobOffset(0)
                setFilteredJobs([])
                setJobTab(next)
              }}
              jobCounts={jobCounts}
              attentionJobsCount={attentionJobsCount}
              activeJobsCount={activeJobsCount}
              jobOffset={jobOffset}
              setJobOffset={setJobOffset}
              refreshing={refreshing}
              filteredJobs={filteredJobs}
              subs={subs}
              runAction={runAction}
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
