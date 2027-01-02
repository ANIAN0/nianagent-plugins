"use client"

import { Newspaper, Search, UserCheck, Users } from "lucide-react"
import { Button } from "@/ui/button"
import { useListScroll, viewKey } from "./view-state"
import { Skeleton } from "@/ui/skeleton"
import { PostList, type PostActions } from "./post-list"
import type { Dispatch, SetStateAction } from "react"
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
import {
  api,
  type Account,
  type Post,
  type Subscription,
  type ViewId,
} from "./types"

export type PostStateFilter =
  "" | "saved" | "available" | "partial" | "restricted" | "text"

type PostsViewProps = {
  scope: string
  pending: boolean
  failed: boolean
  updates: number
  opened: boolean
  opening: boolean
  onUpdates: () => void
  onEdit: (s: Subscription) => void
  onHistory: (s: Subscription) => void
  posts: Post[]
  filteredPosts: Post[]
  accounts: Account[]
  visibleSubs: Subscription[]
  author?: Subscription
  searchInput: string
  setSearchInput: (value: string) => void
  postStateFilter: PostStateFilter
  filterPosts: (next: { q?: string; state?: PostStateFilter }) => void
  pageStarts: string[]
  hasOlder: boolean
  changePage: (starts: string[]) => void
  actions: PostActions
  selected: string[]
  setSelected: Dispatch<SetStateAction<string[]>>
  hasPostFilters: boolean
  clearPostFilters: () => void
  setAccountDialog: (target: Account | "new" | null) => void
  openNewSubDialog: () => void
  setView: (view: ViewId) => void
  runAction: (fn: () => Promise<unknown>, okMsg?: string) => Promise<void>
}

export function PostsView({
  scope,
  pending,
  failed,
  updates,
  opened,
  opening,
  onUpdates,
  onEdit,
  onHistory,
  posts,
  filteredPosts,
  accounts,
  visibleSubs,
  author,
  searchInput,
  setSearchInput,
  postStateFilter,
  filterPosts,
  pageStarts,
  hasOlder,
  changePage,
  actions,
  selected,
  setSelected,
  hasPostFilters,
  clearPostFilters,
  setAccountDialog,
  openNewSubDialog,
  setView,
  runAction,
}: PostsViewProps) {
  const scrollRef = useListScroll(viewKey(scope, pageStarts.at(-1)), !pending)
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex max-h-[45dvh] shrink-0 flex-wrap items-center gap-2 overflow-y-auto border-b bg-card px-4 py-2">
        <div className="relative min-w-40 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                filterPosts({ q: searchInput })
              }
            }}
            placeholder="搜索标题、正文、作者或 ID"
            className="h-7 pl-8 text-xs"
          />
        </div>
        <Tabs
          className="min-w-0 max-w-full"
          value={postStateFilter || "all"}
          onValueChange={(next) => {
            const mapped = next === "all" ? "" : (next as PostStateFilter)
            filterPosts({ state: mapped })
          }}
        >
          <TabsList className="h-auto! max-w-full flex-wrap [&_[role=tab]]:h-7">
            <TabsTrigger value="all" className="text-xs">
              全部
            </TabsTrigger>
            <TabsTrigger value="saved" className="text-xs">
              已保存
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
        {opened && (
          <Button size="xs" variant="secondary" onClick={() => filterPosts({})}>
            本次新增 · 返回动态
          </Button>
        )}
        {author && (
          <>
            {author.state === "active" && (
              <>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    void runAction(
                      () =>
                        api("/v1/subscriptions/" + author.id + "/sync", {
                          method: "POST",
                        }),
                      "已排队检查更新"
                    )
                  }
                >
                  检查更新
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => onHistory(author)}
                >
                  补采历史
                </Button>
              </>
            )}
            <Button size="xs" variant="ghost" onClick={() => onEdit(author)}>
              订阅设置
            </Button>
          </>
        )}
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
            下一页
          </Button>
        )}
        {author?.state === "active" &&
          !pending &&
          !hasOlder &&
          !opened &&
          !postStateFilter &&
          !searchInput.trim() && (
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
              从平台加载更早作品
            </Button>
          )}
        {hasPostFilters && (
          <Button variant="ghost" size="xs" onClick={clearPostFilters}>
            清除
          </Button>
        )}
      </div>

      {updates > 0 && (
        <div className="flex shrink-0 justify-center border-b py-1">
          <Button
            disabled={opening}
            size="xs"
            variant="secondary"
            onClick={onUpdates}
          >
            {opening ? "读取中…" : "查看 " + updates + " 篇新动态"}
          </Button>
        </div>
      )}
      {failed && (
        <div role="alert" className="flex items-center gap-2 p-4 text-xs text-destructive">
          读取动态失败
          <Button size="xs" variant="outline" onClick={() => void actions.refresh()}>
            重试
          </Button>
        </div>
      )}
      {pending ? (
        !failed && <Skeleton className="m-4 h-28" />
      ) : !filteredPosts.length && !selected.length ? (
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
                  {updates
                    ? "新动态已就绪"
                    : hasPostFilters
                      ? "没有匹配的作品"
                      : "暂无作品记录"}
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
        <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <PostList
            key={scope}
            scope={scope}
            {...actions}
            posts={filteredPosts}
            selected={selected}
            setSelected={setSelected}
          />
        </div>
      )}
    </div>
  )
}
