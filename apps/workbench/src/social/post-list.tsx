import type { Dispatch, SetStateAction } from "react"
import { useViewState } from "./view-state"
import {
  Copy,
  ExternalLink,
  FolderOpen,
  ListChecks,
  MoreHorizontal,
} from "lucide-react"
import { Button } from "@/ui/button"
import { Badge } from "@/ui/badge"
import { Checkbox } from "@/ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu"
import { MediaThumbnail, PostDetailSheet } from "./dialogs"
import { useArchiveTransfer } from "./use-archive-transfer"
import { useDownloadSelection } from "./download-selection"
import {
  api,
  archiveLabel,
  canDownloadPost,
  formatTime,
  PLATFORM_LABEL,
  STATE_LABEL,
  type Account,
  type Job,
  type Post,
  type Root,
} from "./types"

export type PostActions = {
  accounts: Account[]
  roots: Root[]
  jobs: Job[]
  onMedia: (p: Post, assetId?: string) => void
  onCopy: (p: Post) => void
  onRoots: () => void
  onAccount: (a: Account) => void
  onBatch: (id: string) => void
  onRelated: (p: Post) => void
  refresh: () => Promise<void>
  runAction: (fn: () => Promise<unknown>, okMessage?: string) => Promise<void>
}

type Props = PostActions & {
  scope: string
  posts: Post[]
  selected: string[]
  setSelected: Dispatch<SetStateAction<string[]>>
  favoriteAccount?: string
  defaultRoot?: string
  rememberRoot?: (root: string) => void
  readOnly?: boolean
  archive?: boolean
  remove?: (post: Post) => void
  removalLocked?: boolean
}

export function PostList({
  scope,
  posts,
  accounts,
  roots,
  jobs,
  selected,
  setSelected,
  favoriteAccount,
  defaultRoot,
  rememberRoot,
  readOnly,
  archive,
  remove,
  removalLocked,
  onMedia,
  onCopy,
  onRoots,
  onRelated,
  onAccount,
  refresh,
  runAction,
}: Props) {
  const [drawer, setDrawer] = useViewState(scope, "detail", {
    id: "",
    assets: [] as string[],
  })
  const detail = drawer.id
  const setDetail = (id: string) => setDrawer({ id, assets: [] })
  const transfer = useArchiveTransfer()
  const { busy, download, dialog } = useDownloadSelection({
    accounts,
    roots,
    favoriteAccount,
    defaultRoot,
    onRoots,
    onAccount,
    onAccepted: (items, rootId) => {
      const whole = new Set(items.filter((i) => !i.assetIds).map((i) => i.postId))
      if (whole.size) setSelected((prev) => prev.filter((id) => !whole.has(id)))
      setDrawer((current) => {
        const accepted = items.find((i) => i.postId === current.id)
        if (!accepted || !current.assets.length) return current
        return {
          ...current,
          assets: accepted.assetIds
            ? current.assets.filter((id) => !accepted.assetIds?.includes(id))
            : [],
        }
      })
      if (rootId) rememberRoot?.(rootId)
      void refresh()
    },
  })
  const repair = (post: Post) =>
    void runAction(
      () => api("/v1/posts/" + post.id + "/check-archive", { method: "POST" }),
      "已核对原件及归档"
    )
  const pageIds = readOnly ? [] : posts.filter(canDownloadPost).map((p) => p.id)
  const all = pageIds.every((id) => selected.includes(id))
  const overLimit = new Set([...selected, ...pageIds]).size > 200
  const current = posts.find((p) => p.id === detail)
  const index = current ? posts.indexOf(current) : -1
  return (
    <>
      {transfer.status}
      {!readOnly && (!!pageIds.length || !!selected.length) && (
        <div
          className={
            (favoriteAccount ? "" : "sticky top-0 z-10 ") +
            "flex flex-wrap items-center gap-2 border-b bg-card px-4 py-2"
          }
        >
          {!!pageIds.length && (
            <Button
              size="xs"
              variant="outline"
              disabled={busy || overLimit}
              onClick={() =>
                setSelected((prev) =>
                  all
                    ? prev.filter((id) => !pageIds.includes(id))
                    : Array.from(new Set([...prev, ...pageIds]))
                )
              }
            >
              {all ? "取消本页" : "全选本页"}
            </Button>
          )}
          {!!selected.length && (
            <>
              <Button
                disabled={busy}
                size="xs"
                onClick={() =>
                  download(
                    selected.map((postId) => ({ postId })),
                    false
                  )
                }
              >
                下载所选 ({selected.length}，本页{" "}
                {posts.filter((post) => selected.includes(post.id)).length})
              </Button>
              <Button
                disabled={busy}
                size="xs"
                variant="ghost"
                onClick={() => setSelected([])}
              >
                清空选择
              </Button>
              {(selected.length >= 200 || overLimit) && (
                <span className="text-xs text-muted-foreground">
                  每批最多 200 篇
                  {selected.length < 200 &&
                    `，还可逐篇选择 ${200 - selected.length} 篇`}
                </span>
              )}
            </>
          )}
        </div>
      )}
      <div className="divide-y">
        {posts.map((p) => {
          const root = roots.find((r) => r.id === p.rootId)
          const library = p.rootId?.startsWith("lib_")
          const cover =
            p.assets?.find((a) => a.state === "done" && library) ??
            p.assets?.[0]
          const canDownload = !readOnly && canDownloadPost(p)
          const active = jobs.find((j) => j.id === p.activeJobId)
          const issue = archiveLabel(p, roots)
          const complete =
            p.assetsTotal > 0 && p.assetsCompleted === p.assetsTotal
          const transferable =
            complete &&
            library &&
            root?.state === "online" &&
            !issue &&
            p.manifestState === "complete"
          return (
            <article
              key={p.id}
              className="grid grid-cols-[1rem_3.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-4 py-3 hover:bg-muted/40 lg:grid-cols-[1rem_3.5rem_minmax(0,1fr)_auto]"
            >
              <div>
                {(canDownload || (!readOnly && selected.includes(p.id))) && (
                  <Checkbox
                    aria-label={"选择作品 " + p.remotePostId}
                    checked={selected.includes(p.id)}
                    disabled={
                      busy ||
                      (selected.length >= 200 && !selected.includes(p.id))
                    }
                    onCheckedChange={(v) =>
                      setSelected((prev) =>
                        v ? [...prev, p.id] : prev.filter((id) => id !== p.id)
                      )
                    }
                  />
                )}
              </div>
              <button
                type="button"
                aria-label="预览作品"
                onClick={() => setDetail(p.id)}
                className="flex size-14 items-center justify-center rounded-md bg-muted text-xs text-muted-foreground"
              >
                {cover && (!archive || (library && cover.state === "done")) ? (
                  <MediaThumbnail
                    post={p}
                    assetId={cover.id}
                    favoriteAccount={favoriteAccount}
                  />
                ) : cover?.kind === "video" ? (
                  "视频"
                ) : cover ? (
                  "图片"
                ) : (
                  "正文"
                )}
              </button>
              <button
                type="button"
                className="flex min-w-0 flex-col gap-1 text-left"
                onClick={() => setDetail(p.id)}
              >
                <span className="flex w-full flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="max-w-full truncate text-sm font-medium text-foreground">
                    {p.authorName || p.authorUid}
                  </span>
                  {PLATFORM_LABEL[p.platform] || p.platform} ·{" "}
                  {archive && p.archiveRelDir
                    ? p.savedAt
                      ? formatTime(p.savedAt) + " 保存"
                      : "保存时间未知"
                    : formatTime(p.publishedAt)}
                  {p.pinned && <Badge variant="secondary">置顶</Badge>}
                  {!!p.assetsRestricted && (
                    <Badge variant="outline">
                      充电专属 {p.assetsRestricted}
                    </Badge>
                  )}
                  {complete ? (
                    <Badge variant="secondary">
                      {root?.state === "offline" ? "上次已存" : "已保存"}
                    </Badge>
                  ) : (
                    p.assetsTotal > 0 && (
                      <span>
                        已存 {p.assetsCompleted}/{p.assetsTotal}
                      </span>
                    )
                  )}
                  {issue && <span className="text-destructive">{issue}</span>}
                </span>
                <span className="line-clamp-2 max-w-full text-xs break-all whitespace-pre-wrap">
                  {p.text || p.title || "无正文"}
                </span>
                {archive && p.archiveRelDir && (
                  <span className="w-full truncate text-xs text-muted-foreground">
                    {root?.name || root?.path || p.rootId} · {p.archiveRelDir}
                  </span>
                )}
              </button>
              <div className="col-start-3 flex flex-wrap items-center gap-1 lg:col-start-4">
                {p.activeJobId && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => onRelated(p)}
                  >
                    {active
                      ? STATE_LABEL[active.state] || "查看进度"
                      : "查看进度"}
                  </Button>
                )}
                {canDownload && (
                  <Button
                    size="xs"
                    disabled={busy}
                    onClick={() => download([{ postId: p.id }])}
                  >
                    {p.assetsFailed > 0
                      ? "补下载"
                      : p.assetsCompleted
                        ? "下载其余"
                        : "下载"}
                  </Button>
                )}
                {p.archiveRelDir && p.assetsCompleted > 0 && (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    title={library ? "在媒体库打开" : "打开作品目录"}
                    aria-label={library ? "在媒体库打开" : "打开作品目录"}
                    onClick={() => onMedia(p)}
                  >
                    <FolderOpen />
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
                        <MoreHorizontal />
                      </Button>
                    }
                  />
                  <DropdownMenuContent align="end">
                    <DropdownMenuGroup>
                      <DropdownMenuItem onClick={() => setDetail(p.id)}>
                        查看明细
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => onRelated(p)}>
                        <ListChecks />
                        相关任务
                      </DropdownMenuItem>
                      {canDownload && !p.rootId && (
                        <DropdownMenuItem
                          disabled={busy}
                          onClick={() => download([{ postId: p.id }], false)}
                        >
                          下载到…
                        </DropdownMenuItem>
                      )}
                      {p.url && (
                        <DropdownMenuItem
                          onClick={() =>
                            window.open(p.url, "_blank", "noopener,noreferrer")
                          }
                        >
                          <ExternalLink />
                          打开原文
                        </DropdownMenuItem>
                      )}
                      {transferable && transfer.menuItems(p)}
                      {complete && !library && (
                        <DropdownMenuItem disabled>
                          发送素材需使用已登记的媒体库
                        </DropdownMenuItem>
                      )}
                      {p.archiveRelDir && (
                        <>
                          <DropdownMenuItem onClick={() => repair(p)}>
                            {p.archiveIssue === "index"
                              ? "重建索引"
                              : "检查并修复归档"}
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => onCopy(p)}>
                            <Copy />
                            复制归档路径
                          </DropdownMenuItem>
                        </>
                      )}
                      {remove && (
                        <DropdownMenuItem
                          disabled={removalLocked}
                          onClick={() => remove(p)}
                        >
                          取消平台收藏
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </article>
          )
        })}
      </div>
      <PostDetailSheet
        key={detail}
        chosen={drawer.assets}
        setChosen={(assets) => setDrawer({ id: detail, assets })}
        post={current ?? null}
        roots={roots}
        favoriteAccount={favoriteAccount}
        readOnly={readOnly || busy}
        onClose={() => setDetail("")}
        onOpenMedia={onMedia}
        onCopyPath={onCopy}
        onJobs={onRelated}
        onRepair={repair}
        previous={index > 0 ? () => setDetail(posts[index - 1].id) : undefined}
        next={
          index >= 0 && index < posts.length - 1
            ? () => setDetail(posts[index + 1].id)
            : undefined
        }
        onDownload={(p, assetIds) => download([{ postId: p.id, assetIds }])}
        onCheckAccess={
          favoriteAccount
            ? undefined
            : (p) =>
                void runAction(
                  () =>
                    api("/v1/posts/" + p.id + "/retry-assets?checkAccess=1", {
                      method: "POST",
                    }),
                  "已排队重新下载充电专属视频"
                )
        }
      />
      {dialog}
    </>
  )
}
