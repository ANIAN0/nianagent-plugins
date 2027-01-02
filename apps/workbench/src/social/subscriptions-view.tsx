"use client"

import {
  Edit3,
  MoreHorizontal,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Trash2,
  Users,
} from "lucide-react"
import { Badge } from "@/ui/badge"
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
import {
  accountNeedsAttention,
  api,
  formatInterval,
  formatTime,
  PLATFORM_LABEL,
  STATE_LABEL,
  type Account,
  type Root,
  type Subscription,
} from "./types"

type SubscriptionsViewProps = {
  impact: (sub: Subscription) => React.ReactNode
  visibleSubs: Subscription[]
  roots: Root[]
  accountById: Record<string, Account>
  selectAuthor: (sourceId: string) => void
  onOpenRoots: () => void
  onNewSubscription: () => void
  onEditSubscription: (sub: Subscription) => void
  onBackfillSubscription: (sub: Subscription) => void
  onUnsubscribe: (sub: Subscription) => void
  runAction: (fn: () => Promise<unknown>, okMsg?: string) => Promise<void>
}

export function SubscriptionsView({
  visibleSubs,
  impact,
  roots,
  accountById,
  selectAuthor,
  onOpenRoots,
  onNewSubscription,
  onEditSubscription,
  onBackfillSubscription,
  onUnsubscribe,
  runAction,
}: SubscriptionsViewProps) {
  if (visibleSubs.length === 0) {
    return (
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
              <Button variant="outline" size="sm" onClick={onOpenRoots}>
                管理目录
              </Button>
              <Button size="sm" onClick={onNewSubscription}>
                新增订阅
              </Button>
            </div>
          </EmptyContent>
        </Empty>
      </div>
    )
  }

  return (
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
                    variant={s.state === "active" ? "secondary" : "outline"}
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
                  <span>上次检查成功 {formatTime(s.lastSuccessAt)}</span>
                  <span>下次：{formatTime(s.nextRunAt)}</span>
                  <span className="truncate">
                    账号：{s.accountName || acc?.loginUid || s.accountId}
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
                      "已排队检查更新"
                    )
                  }
                >
                  <RefreshCw className="size-3" />
                  检查更新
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
                      <DropdownMenuItem onClick={() => onEditSubscription(s)}>
                        <Edit3 />
                        编辑规则
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={s.state !== "active"}
                        onClick={() =>
                          onBackfillSubscription({
                            ...s,
                            accountName: s.accountName || acc?.loginUid,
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
                                body: JSON.stringify({ action: "pause" }),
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
                                body: JSON.stringify({ action: "resume" }),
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
                      onClick={() => onUnsubscribe(s)}
                    >
                      <Trash2 />
                      退订
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
            {impact(s)}
            {s.coverageGap && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-destructive">
                {s.coverageGap}
                <Button
                  size="xs"
                  variant="outline"
                  disabled={s.state !== "active"}
                  onClick={() => onBackfillSubscription(s)}
                >
                  补采历史
                </Button>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
