"use client"

import {
  ListChecks,
  LockKeyhole,
  MoreHorizontal,
  Pause,
  Play,
  RotateCcw,
  Square,
  UserCheck,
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
import { Tabs, TabsList, TabsTrigger } from "@/ui/tabs"
import { PublisherAccounts } from "./publisher-accounts"
import {
  accountNeedsAttention,
  api,
  formatTime,
  JOB_KIND_LABEL,
  PLATFORM_LABEL,
  STATE_LABEL,
  type Account,
  type Job,
  type PlatformCaps,
  type Subscription,
} from "./types"

function quotaLabel(job: Job) {
  if (job.state !== "waiting") return
  if (job.errorCode === "budget_wait") return "等待采集额度恢复"
  if (job.errorCode === "interval_wait") return "等待请求间隔"
  if (job.errorCode === "download_wait") return "等待下载额度恢复"
}

function JobDetails({ job }: { job: Job }) {
  const progress = job.progress
  const waiting = job.state === "waiting"
  const quota = quotaLabel(job)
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
      {progress?.discovery && (
        <p>
          已检查 {progress.scanned} 篇 ·{" "}
          {progress.recordOnly
            ? "仅记录列表"
            : "已安排保存 " + (progress.enqueued ?? 0) + " 篇"}
          {progress.visibleEnd ? " · 已到可见末尾" : ""}
        </p>
      )}
      {!!progress?.selected && (
        <p>
          {job.state === "succeeded" && !progress.restricted
            ? "所选 " +
              progress.selected +
              "/" +
              progress.selected +
              " 项已保存"
            : "本次选择 " + progress.selected + " 项"}
        </p>
      )}
      {progress && !progress.discovery && !showSummary && (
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
      {showSummary &&
        !(
          progress?.discovery &&
          job.state === "queued" &&
          !!progress.scanned
        ) && <p>{job.summary || job.errorMessage}</p>}
      {!showSummary && !progress?.discovery && progress?.visibleEnd && (
        <p>已到可见范围末尾</p>
      )}
      {!showSummary && job.errorCode === "coverage_unknown" && (
        <p>采集范围未能核实</p>
      )}
      {waiting && job.dueAt && (
        <p>
          {formatTime(job.dueAt)} {quota ? "自动继续" : "自动重试"}
        </p>
      )}
    </div>
  )
}

export type JobTab = "all" | "attention" | "active" | "done"

export type TaskFilters = {
  jobTab: JobTab
  setJobTab: (tab: JobTab) => void
  jobCounts: Record<JobTab, number>
  jobOffset: number
  setJobOffset: (updater: (prev: number) => number) => void
  refreshing: boolean
}
export function TaskToolbar({
  jobTab,
  setJobTab,
  jobCounts,
  jobOffset,
  setJobOffset,
  refreshing,
  pageSize,
}: TaskFilters & { pageSize: number }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-card px-4 py-2">
      <Tabs
        className="min-w-0 max-w-full"
        value={jobTab}
        onValueChange={(next) => setJobTab(next as JobTab)}
      >
        <TabsList className="h-auto! max-w-full flex-wrap [&_[role=tab]]:h-7">
          <TabsTrigger value="all" className="text-xs">
            全部 ({jobCounts.all})
          </TabsTrigger>
          <TabsTrigger value="attention" className="text-xs">
            需处理 ({jobCounts.attention})
          </TabsTrigger>
          <TabsTrigger value="active" className="text-xs">
            进行中 ({jobCounts.active})
          </TabsTrigger>
          <TabsTrigger value="done" className="text-xs">
            已结束 ({jobCounts.done})
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {jobCounts[jobTab] > pageSize && (
        <div className="flex items-center gap-2 text-xs">
          <Button
            size="xs"
            variant="outline"
            disabled={refreshing || jobOffset === 0}
            onClick={() => setJobOffset((v) => Math.max(v - pageSize, 0))}
          >
            上一页
          </Button>
          {jobOffset + 1}–{Math.min(jobOffset + pageSize, jobCounts[jobTab])} /{" "}
          {jobCounts[jobTab]}
          <Button
            size="xs"
            variant="outline"
            disabled={refreshing || jobOffset + pageSize >= jobCounts[jobTab]}
            onClick={() => setJobOffset((v) => v + pageSize)}
          >
            下一页
          </Button>
        </div>
      )}
    </div>
  )
}
export function JobsView({
  onPosts,
  onBatch,
  onAccount,
  accounts,
  filteredJobs,
  subs,
  runAction,
  ...toolbar
}: TaskFilters & {
  onPosts?: (job: Job) => void
  onBatch?: (id: string) => void
  onAccount: (a: Account) => void
  accounts: Account[]
  filteredJobs: Job[]
  subs: Subscription[]
  runAction: (fn: () => Promise<unknown>, okMsg?: string) => Promise<void>
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <TaskToolbar {...toolbar} pageSize={60} />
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
            const isRunning = j.state === "queued" || j.state === "running"
            const managed = j.businessKey?.startsWith("transfer:")
            const account = accounts.find((a) => a.id === j.accountId)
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
                      {author && (author.name || author.remoteUid) + " · "}
                      {j.kind === "sync_favorites" &&
                      j.businessKey?.endsWith(":latest")
                        ? "同步最新收藏"
                        : JOB_KIND_LABEL[j.kind] || j.kind}
                    </span>
                    <Badge
                      variant={
                        j.state === "succeeded"
                          ? "secondary"
                          : j.state === "failed" || j.state === "blocked"
                            ? "destructive"
                            : "outline"
                      }
                    >
                      {quotaLabel(j) ??
                        (j.state === "succeeded" && j.progress?.restricted
                          ? "已完成，含受限内容"
                          : STATE_LABEL[j.state] || j.state)}
                    </Badge>
                    {onBatch && j.batchId && (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => onBatch(j.batchId!)}
                      >
                        查看整批
                      </Button>
                    )}
                    {!!j.postCount && onPosts && (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => onPosts(j)}
                      >
                        查看作品 ({j.postCount})
                      </Button>
                    )}
                    {j.attempt > 0 && (
                      <span className="text-muted-foreground">
                        第 {j.attempt + 1} 次
                      </span>
                    )}
                  </div>
                  <JobDetails job={j} />
                  <p className="mt-1 break-all text-muted-foreground">
                    {account &&
                      (account.displayName || account.loginUid) + " · "}
                    {j.id}
                  </p>
                </div>

                <div className="flex max-w-full flex-wrap items-center gap-1.5">
                  {j.state !== "waiting" && (
                    <span className="mr-1 text-muted-foreground tabular-nums">
                      {formatTime(j.updatedAt)}
                    </span>
                  )}
                  {account &&
                    accountNeedsAttention(account.state) &&
                    (j.state === "blocked" || j.state === "failed") && (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => onAccount(account)}
                      >
                        重新登录
                      </Button>
                    )}
                  {j.kind === "browse" &&
                    j.state === "blocked" &&
                    j.errorCode === "coverage_unknown" &&
                    j.subscriptionId && (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() =>
                          void runAction(
                            () =>
                              api(
                                "/v1/subscriptions/" +
                                  j.subscriptionId +
                                  "/browse?restart=1",
                                { method: "POST" }
                              ),
                            "已排队从第一页重新定位，不下载附件"
                          )
                        }
                      >
                        从头定位
                      </Button>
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
                      <Button size="xs" onClick={() => control("resume")}>
                        <Play />
                        继续
                      </Button>
                    )}
                  {(isRunning ||
                    (managed &&
                      ["paused", "waiting", "blocked"].includes(j.state))) && (
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() =>
                        void runAction(
                          () =>
                            api(`/v1/jobs/${j.id}/control`, {
                              method: "POST",
                              body: JSON.stringify({ action: "cancel" }),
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
                              body: JSON.stringify({ action: "reconcile" }),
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
  )
}

export function AccountsView({
  availablePlatforms,
  accounts,
  subCountByAccount,
  setAccountDialog,
  onEditLimits,
  runAction,
}: {
  availablePlatforms: PlatformCaps[]
  accounts: Account[]
  subCountByAccount: Record<string, number>
  setAccountDialog: (target: Account | "new" | null) => void
  onEditLimits: (account: Account) => void
  runAction: (fn: () => Promise<unknown>, okMsg?: string) => Promise<void>
}) {
  return (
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
                  <span>关联 {subCountByAccount[a.id] ?? 0} 个订阅</span>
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
                  onClick={() => onEditLimits(a)}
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
                {availablePlatforms.some((pl) => pl.platform === a.platform) &&
                  a.state !== "risk_paused" && (
                    <Button size="xs" onClick={() => setAccountDialog(a)}>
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
                                body: JSON.stringify({ action: "enable" }),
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
                                  body: JSON.stringify({ action: "disable" }),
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
                              body: JSON.stringify({ action: "disconnect" }),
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
  )
}
