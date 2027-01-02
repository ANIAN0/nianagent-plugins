import { useEffect, useState } from "react"
import { FolderOpen } from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Skeleton } from "@/ui/skeleton"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/ui/sheet"
import {
  BatchIssues,
  type BatchIssue,
  useBatchControl,
  batchTitle,
  type Batch,
} from "./batches-view"
import { JobsView, type JobTab } from "./jobs-accounts-view"
import { useListScroll, useViewState, viewKey } from "./view-state"
import { PostList, type PostActions } from "./post-list"
import {
  api,
  PLATFORM_LABEL,
  JOB_KIND_LABEL,
  type Post,
  type Root,
  type Job,
  type Subscription,
} from "./types"

const initial = { q: "", rootId: "", platform: "", kind: "", state: "" }
const select =
  "h-8 max-w-48 min-w-0 rounded-md border bg-background px-2 text-xs"

export function ArchiveRoots({
  roots,
  selected,
  onSelect,
}: {
  roots: Root[]
  selected: string
  onSelect: (id: string) => void
}) {
  const locations = [
    { id: "", label: "全部目录", path: "" },
    ...roots.map((r) => ({
      id: r.id,
      label: (r.name || r.path) + (r.state === "online" ? "" : "（不可用）"),
      path: r.path,
    })),
  ]
  return (
    <div className="flex flex-1 flex-col gap-1 p-2.5">
      <div className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">
        保存位置
      </div>
      {locations.map((r) => (
        <button
          key={r.id}
          type="button"
          aria-pressed={selected === r.id}
          title={r.path || r.label}
          className="flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-xs text-muted-foreground hover:bg-muted/60 aria-pressed:bg-muted aria-pressed:font-medium aria-pressed:text-foreground"
          onClick={() => onSelect(r.id)}
        >
          <FolderOpen className="size-3.5 shrink-0" />
          <span className="truncate">{r.label}</span>
        </button>
      ))}
    </div>
  )
}

export function ArchiveView({
  actions,
  job,
  batchId,
  location,
}: {
  location?: { id: string; select: (id: string) => void }
  actions: PostActions
  batchId?: string
  job?: Job
}) {
  const source = viewKey("archive", location?.id, job?.id, batchId)
  const [filters, setFilters] = useViewState(source, "filters", initial)
  const [search, setSearch] = useViewState(source, "search", "")
  const scope = viewKey(source, filters)
  const [pages, setPages] = useViewState<string[]>(scope, "pages", [])
  const [selected, setSelected] = useViewState<string[]>(scope, "selected", [])
  const [retry, setRetry] = useState(0)
  const [data, setData] = useState<{ path: string; posts: Post[] }>()
  const [issue, setIssue] = useState("")
  const path =
    (job || batchId ? "/v1/posts?" : "/v1/archives?") +
    new URLSearchParams({
      ...filters,
      rootId: location?.id ?? filters.rootId,
      jobId: job?.id ?? "",
      batchId: batchId ?? "",
      limit: "21",
      before: pages.at(-1) ?? "",
    })
  useEffect(() => {
    const controller = new AbortController()
    api<{ posts: Post[] }>(path, { signal: controller.signal })
      .then((v) => {
        if (controller.signal.aborted) return
        setData({ path, posts: v.posts || [] })
        setIssue("")
      })
      .catch((e) => {
        if (!controller.signal.aborted) setIssue(e.message || "无法读取作品")
      })
    return () => controller.abort()
  }, [path, actions.jobs, retry])
  const results = data?.path === path ? data.posts : undefined
  const posts = results?.slice(0, 20) ?? []
  const scrollRef = useListScroll(path, !!results)
  function filter(patch: Partial<typeof initial>) {
    setIssue("")
    setFilters({ ...filters, ...patch })
  }
  const filtered = Object.values(filters).some(Boolean)
  function clear() {
    setSearch("")
    filter(initial)
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex max-h-[45dvh] flex-wrap items-center gap-2 overflow-auto border-b px-4 py-2">
        <form
          className="flex min-w-40 flex-1 gap-1"
          onSubmit={(e) => {
            e.preventDefault()
            filter({ q: search.trim() })
          }}
        >
          <Input
            placeholder="搜索标题、正文、作者或 ID"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-8 min-w-0 text-xs"
          />
          <Button size="xs" variant="outline" type="submit">
            搜索
          </Button>
        </form>
        <select
          className={select}
          aria-label="作品平台"
          value={filters.platform}
          onChange={(e) => filter({ platform: e.target.value })}
        >
          <option value="">全部平台</option>
          {["weibo", "x", "douyin", "bilibili"].map((p) => (
            <option value={p} key={p}>
              {PLATFORM_LABEL[p]}
            </option>
          ))}
        </select>
        <select
          className={select}
          aria-label="媒体类型"
          value={filters.kind}
          onChange={(e) => filter({ kind: e.target.value })}
        >
          <option value="">全部类型</option>
          <option value="image">图片</option>
          <option value="video">视频</option>
          <option value="gif">GIF</option>
        </select>
        <select
          className={select}
          aria-label="保存状态"
          value={filters.state}
          onChange={(e) => filter({ state: e.target.value })}
        >
          <option value="">全部状态</option>
          <option value="saved">已保存</option>
          <option value="partial">部分保存</option>
          <option value="review">待核对</option>
        </select>
        <select
          className={select + (location ? " md:hidden" : "")}
          aria-label="归档目录"
          value={location?.id ?? filters.rootId}
          onChange={(e) =>
            location
              ? location.select(e.target.value)
              : filter({ rootId: e.target.value })
          }
        >
          <option value="">全部目录</option>
          {actions.roots.map((r) => (
            <option key={r.id} value={r.id}>
              {r.path}
            </option>
          ))}
        </select>
        {filtered && (
          <Button variant="ghost" size="xs" onClick={clear}>
            清除筛选
          </Button>
        )}
        {!!pages.length && (
          <Button
            variant="outline"
            size="xs"
            onClick={() => setPages(pages.slice(0, -1))}
          >
            上一页
          </Button>
        )}
        {results && results.length > 20 && (
          <Button
            variant="outline"
            size="xs"
            onClick={() => setPages([...pages, posts[posts.length - 1].id])}
          >
            下一页
          </Button>
        )}
      </div>
      {issue && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 p-4 text-xs text-destructive"
        >
          {issue}
          <Button
            variant="outline"
            size="xs"
            onClick={() => setRetry((v) => v + 1)}
          >
            重试
          </Button>
        </div>
      )}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {!results ? (
          !issue && <Skeleton className="m-4 h-28" />
        ) : posts.length || selected.length ? (
          <PostList
            key={scope}
            scope={scope}
            {...actions}
            archive
            posts={posts}
            selected={selected}
            setSelected={setSelected}
          />
        ) : (
          <div className="p-10 text-center text-sm text-muted-foreground">
            {filtered
              ? "没有匹配的作品"
              : pages.length
                ? "当前页没有更多作品"
                : job || batchId
                  ? "此任务暂无关联作品"
                  : "暂无本地归档。从动态或收藏下载原件后，可在这里找到。"}
          </div>
        )}
      </div>
    </div>
  )
}

type JobPage = { jobs: Job[]; counts: Record<JobTab, number> }
export function RelatedJobs({
  post,
  batchId,
  issues,
  onBatch,
  onPosts,
  actions,
  subs,
  close,
}: {
  post?: Post
  batchId?: string
  issues: BatchIssue[]
  onBatch?: (id: string) => void
  onPosts?: (job: Job) => void
  actions: PostActions
  subs: Subscription[]
  close: () => void
}) {
  const { feedback, control, busy } = useBatchControl(actions)
  const [tab, setTab] = useState<JobTab>("all")
  const [offset, setOffset] = useState(0)
  const [data, setData] = useState<JobPage>()
  const [error, setError] = useState("")
  const [version, retry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    api<JobPage>(
      "/v1/jobs?limit=60&" +
        (batchId
          ? "batchId=" + encodeURIComponent(batchId)
          : "postId=" + encodeURIComponent(post?.id ?? "")) +
        "&filter=" +
        tab +
        "&offset=" +
        offset,
      { signal: controller.signal }
    )
      .then((v) => {
        if (!controller.signal.aborted) {
          if (offset && offset >= v.counts[tab]) {
            setOffset(0)
            return
          }
          setData(v)
          setError("")
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message || "无法读取任务")
      })
    return () => controller.abort()
  }, [post?.id, batchId, actions.jobs, tab, offset, version])
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <SheetContent className="w-full gap-0 p-0 sm:max-w-3xl">
        <SheetHeader className="border-b pr-10">
          <SheetTitle>{batchId ? "批次任务" : "相关任务"}</SheetTitle>
          <SheetDescription className="truncate">
            {post
              ? [
                  post.authorName || post.authorUid,
                  post.title || post.remotePostId,
                ].join(" · ")
              : batchId}
          </SheetDescription>
        </SheetHeader>
        {feedback}
        {data && (
          <div className="max-h-[30dvh] shrink-0 divide-y overflow-auto">
            <BatchIssues
              actions={actions}
              busy={busy}
              control={control}
              issues={issues.filter((i) =>
                batchId
                  ? i.batchIds.includes(batchId)
                  : data.jobs?.some((j) =>
                      i.batchIds.includes(j.batchId || j.id)
                    )
              )}
            />
          </div>
        )}
        {error ? (
          <div className="p-4 text-sm text-destructive">
            {error}{" "}
            <Button
              size="xs"
              variant="outline"
              onClick={() => retry((v) => v + 1)}
            >
              重试
            </Button>
          </div>
        ) : data ? (
          <div className="min-h-0 flex-1">
            <JobsView
              jobTab={tab}
              setJobTab={(v) => {
                if (v !== tab || offset) setData(undefined)
                setOffset(0)
                setTab(v)
              }}
              jobCounts={data.counts}
              onAccount={actions.onAccount}
              accounts={actions.accounts}
              onPosts={onPosts}
              onBatch={onBatch}
              jobOffset={offset}
              setJobOffset={setOffset}
              refreshing={false}
              filteredJobs={data.jobs ?? []}
              subs={subs}
              runAction={actions.runAction}
            />
          </div>
        ) : (
          <Skeleton className="m-4 h-28" />
        )}
      </SheetContent>
    </Sheet>
  )
}

export function JobPosts({
  job,
  batch,
  actions,
  close,
}: {
  job?: Job
  batch?: Batch
  actions: PostActions
  close: () => void
}) {
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <SheetContent className="w-full gap-0 p-0 sm:max-w-4xl">
        <SheetHeader className="border-b pr-10">
          <SheetTitle>
            {batch
              ? batchTitle(batch)
              : job && (JOB_KIND_LABEL[job.kind] || job.kind)}{" "}
            · 关联作品
          </SheetTitle>
          <SheetDescription className="truncate">
            {batch?.id || job?.summary || job?.id}
          </SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1">
          <ArchiveView job={job} batchId={batch?.id} actions={actions} />
        </div>
      </SheetContent>
    </Sheet>
  )
}
