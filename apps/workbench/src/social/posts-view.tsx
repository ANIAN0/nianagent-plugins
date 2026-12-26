"use client"

import {
  Copy,
  ExternalLink,
  FolderOpen,
  ListChecks,
  LockKeyhole,
  MoreHorizontal,
  Newspaper,
  Search,
  UserCheck,
  Users,
} from "lucide-react"
import { useState } from "react"
import { archive } from "@/workbench/transfer-actions"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { Checkbox } from "@/ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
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
import { Tabs, TabsList, TabsTrigger } from "@/ui/tabs"
import { MediaThumbnail } from "./dialogs"
import {
  api,
  canDownloadPost,
  formatTime,
  type Account,
  type Post,
  type Subscription,
  type ViewId,
} from "./types"

export type PostStateFilter =
  | ""
  | "complete"
  | "available"
  | "partial"
  | "restricted"
  | "text"

type PostsViewProps = {
  posts: Post[]
  filteredPosts: Post[]
  accounts: Account[]
  visibleSubs: Subscription[]
  author?: Subscription
  searchInput: string
  setSearchInput: (value: string) => void
  setPostQuery: (value: string) => void
  postStateFilter: PostStateFilter
  setPostStateFilter: (value: PostStateFilter) => void
  filterPosts: (next: { q?: string; state?: PostStateFilter }) => void
  pageStarts: string[]
  hasOlder: boolean
  changePage: (starts: string[]) => Promise<void>
  pageIds: string[]
  pageSelected: boolean
  selected: string[]
  setSelected: (updater: (prev: string[]) => string[]) => void
  hasPostFilters: boolean
  clearPostFilters: () => void
  download: (items: { postId: string; assetIds?: string[] }[]) => void
  openMedia: (post: Post) => void
  copyArchivePath: (post: Post) => Promise<void>
  setDetailPostId: (id: string | null) => void
  setAccountDialog: (target: Account | "new" | null) => void
  openNewSubDialog: () => void
  setView: (view: ViewId) => void
  runAction: (fn: () => Promise<unknown>, okMsg?: string) => Promise<void>
}

export function PostsView({
  posts,
  filteredPosts,
  accounts,
  visibleSubs,
  author,
  searchInput,
  setSearchInput,
  setPostQuery,
  postStateFilter,
  setPostStateFilter,
  filterPosts,
  pageStarts,
  hasOlder,
  changePage,
  pageIds,
  pageSelected,
  selected,
  setSelected,
  hasPostFilters,
  clearPostFilters,
  download,
  openMedia,
  copyArchivePath,
  setDetailPostId,
  setAccountDialog,
  openNewSubDialog,
  setView,
  runAction,
}: PostsViewProps) {
  const [transfer, setTransfer] = useState({
    url: "",
    text: "",
    pending: false,
  })
  async function send(post: Post, target: "creator" | "images") {
    setTransfer({ url: "", text: "正在核对素材…", pending: true })
    try {
      const url = await archive(post, target)
      setTransfer({
        url,
        text:
          target === "creator"
            ? "打开创作工作台接收素材"
            : "打开影像工作台接收素材",
        pending: false,
      })
    } catch (e) {
      setTransfer({
        url: "",
        text: e instanceof Error ? e.message : "交付失败",
        pending: false,
      })
    }
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      {transfer.text && (
        <div role="status" className="break-all px-4 py-2 text-sm">
          {transfer.url ? (
            <a
              href={transfer.url}
              target="_blank"
              rel="noreferrer"
              className="underline"
            >
              {transfer.text}
            </a>
          ) : (
            transfer.text
          )}
        </div>
      )}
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
            const mapped = next === "all" ? "" : (next as PostStateFilter)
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
              void changePage([...pageStarts, posts[posts.length - 1].id])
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
                  : Array.from(new Set([...prev, ...pageIds])).slice(0, 200)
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
              onClick={() => download(selected.map((postId) => ({ postId })))}
            >
              下载所选 ({selected.length}，本页{" "}
              {pageIds.filter((id) => selected.includes(id)).length})
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setSelected(() => [])}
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
                <Button size="sm" onClick={() => setAccountDialog("new")}>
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
                <Button size="sm" onClick={openNewSubDialog}>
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
                (a) => a.state === "done" && p.rootId?.startsWith("lib_")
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
                          selected.length >= 200 && !selected.includes(p.id)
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
                      {p.pinned && <Badge variant="secondary">置顶</Badge>}
                      {restricted > 0 && (
                        <Badge variant="outline">
                          <LockKeyhole className="size-3" />
                          充电专属{multi ? " " + restricted : ""}
                        </Badge>
                      )}
                      {p.assetsFailed > 0 && (
                        <Badge variant="destructive">
                          {multi ? "失败 " + p.assetsFailed : "下载失败"}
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
                          {complete && (
                            <>
                              <DropdownMenuItem
                                disabled={transfer.pending}
                                onClick={() => void send(p, "creator")}
                              >
                                发送到创作工作台
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                disabled={transfer.pending}
                                onClick={() => void send(p, "images")}
                              >
                                发送到影像工作台
                              </DropdownMenuItem>
                            </>
                          )}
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
                            <>
                              <DropdownMenuItem
                                onClick={() =>
                                  void runAction(
                                    () =>
                                      api(
                                        "/v1/posts/" + p.id + "/check-archive",
                                        { method: "POST" }
                                      ),
                                    "已核对现有附件与清单"
                                  )
                                }
                              >
                                <ListChecks />
                                检查并修复清单
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onClick={() => void copyArchivePath(p)}
                              >
                                <Copy />
                                复制归档路径
                              </DropdownMenuItem>
                            </>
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
  )
}
