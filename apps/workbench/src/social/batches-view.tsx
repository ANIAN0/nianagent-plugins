"use client"

import { useState } from "react"
import { ListChecks, Pause, Play, Square } from "lucide-react"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyContent,
} from "@/ui/empty"
import { Skeleton } from "@/ui/skeleton"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/ui/alert-dialog"
import { TaskToolbar, type TaskFilters } from "./jobs-accounts-view"
import type { PostActions } from "./post-list"
import {
  api,
  formatTime,
  JOB_KIND_LABEL,
  PLATFORM_LABEL,
  type Account,
  type Job,
  type Subscription,
} from "./types"

export type Batch = {
  id: string
  initial?: boolean
  kind: string
  createdAt: string
  dueAt?: string
  accountId?: string
  accounts: number
  subscriptionId?: string
  rootId?: string
  from?: string
  until?: string
  recordOnly?: boolean
  latest?: boolean
  bucket: "attention" | "active" | "done"
  total: number
  running: number
  waiting: number
  paused: number
  blocked: number
  partial: number
  completed: number
  cancelled: number
  posts: number
  savedPosts: number
  downloaded: number
  managed: boolean
}
export type BatchIssue = {
  id: string
  cause: "account" | "root" | "archive" | "dependency"
  resource: string
  batchIds: string[]
  jobs: number
  posts: number
  automatic: boolean
  dueAt?: string
}
export type BatchPage = {
  batches: Batch[]
  counts: TaskFilters["jobCounts"]
  issues?: BatchIssue[]
  live?: Job[]
}
type Control =
  | { batchId: string; action: "pause" | "resume" | "cancel" }
  | { issueId: string; action: "recover" }
type Result = {
  changed: number
  skipped?: { jobId: string; reason: string }[] | null
}
type Props = TaskFilters & {
  batches: Batch[]
  issues: BatchIssue[]
  subs: Subscription[]
  actions: PostActions
  onBatch: (id: string) => void
  onPosts: (batch: Batch) => void
  onHistory: (sub: Subscription) => void
  onStart: () => void
}

function accountName(a: Account) {
  return [PLATFORM_LABEL[a.platform], a.displayName || a.loginUid]
    .filter(Boolean)
    .join(" · ")
}

export function batchTitle(b: Batch) {
  return b.initial
    ? "首次检查与补采"
    : b.latest
      ? "同步最新收藏"
      : JOB_KIND_LABEL[b.kind] || b.kind
}

function progress(b: Batch) {
  return [
    b.running && b.running + " 进行中",
    b.waiting && b.waiting + " 等待",
    b.paused && b.paused + " 暂停",
    b.blocked && b.blocked + " 受阻",
    b.partial && b.partial + " 部分完成",
    b.completed && b.completed + " 完成",
    b.cancelled && b.cancelled + " 取消",
  ]
    .filter(Boolean)
    .join(" · ")
}

export function BatchImpact({
  jobs,
  onBatch,
}: {
  jobs: Job[]
  onBatch: (id: string) => void
}) {
  const batches = new Map<string, Job>()
  for (const job of jobs) {
    const id = job.batchId || job.id
    if (!batches.has(id) || id === job.id) batches.set(id, job)
  }
  if (!batches.size) return null
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">
        关联 {batches.size} 个未结束批次
      </summary>
      <div className="mt-1 flex max-h-28 flex-wrap gap-1 overflow-y-auto">
        {Array.from(batches, ([id, j]) => (
          <Button
            key={id}
            type="button"
            variant="outline"
            size="xs"
            className="max-w-full"
            onClick={() => onBatch(id)}
          >
            <span className="truncate">
              {JOB_KIND_LABEL[j.kind] || j.kind} · {formatTime(j.updatedAt)}
            </span>
          </Button>
        ))}
      </div>
    </details>
  )
}

export function useBatchControl(actions: PostActions) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  const [error, setError] = useState(false)
  async function control(input: Control) {
    if (busy) return
    setBusy(true)
    setMessage("")
    try {
      const result = await api<Result>("/v1/batches/control", {
        method: "POST",
        body: JSON.stringify(input),
      })
      const skipped = result.skipped ?? []
      const reasons = Array.from(new Set(skipped.map((s) => s.reason)))
      const label = {
        pause: "暂停",
        resume: "恢复",
        cancel: "取消",
        recover: "核对并恢复",
      }[input.action]
      setError(skipped.length > 0)
      setMessage(
        [
          result.changed && "已" + label + " " + result.changed + " 项任务",
          skipped.length && skipped.length + " 项未变更",
          ...reasons,
        ]
          .filter(Boolean)
          .join(" · ")
      )
    } catch (e) {
      setError(true)
      setMessage(e instanceof Error ? e.message : "操作失败，请刷新后重试")
    } finally {
      try {
        await actions.refresh()
      } finally {
        setBusy(false)
      }
    }
  }

  const feedback = message && (
    <div
      role={error ? "alert" : "status"}
      className="flex max-h-32 items-start justify-between gap-2 overflow-auto border-b px-4 py-2 text-xs"
    >
      <span className={error ? "break-all text-destructive" : "break-all"}>
        {message}
      </span>
      <Button size="xs" variant="ghost" onClick={() => setMessage("")}>
        关闭
      </Button>
    </div>
  )
  return { busy, control, feedback }
}

export function BatchIssues({
  issues,
  actions,
  busy,
  control,
  onBatch,
}: {
  issues: BatchIssue[]
  actions: PostActions
  busy: boolean
  control: (input: Control) => Promise<void>
  onBatch?: (id: string) => void
}) {
  return (
    <>
      {issues.map((i) => {
        const a = actions.accounts.find((a) => a.id === i.resource)
        const root = actions.roots.find((r) => r.id === i.resource)
        const label = {
          account:
            a?.state === "ready" ? "账号已就绪，任务待恢复" : "账号需核验",
          root: "保存位置不可用",
          archive: "归档待核对",
          dependency:
            i.resource === "media"
              ? "媒体库不可用"
              : i.resource === "OpenCLI"
                ? "请检查 OpenCLI 和 Node.js"
                : i.resource === "yt-dlp"
                  ? "请检查 yt-dlp 和 FFmpeg"
                  : "请检查 gallery-dl",
        }[i.cause]
        return (
          <div
            key={i.id}
            className="flex flex-wrap items-center gap-3 text-xs bg-muted/40 px-4 py-3"
          >
            <div className="min-w-0 grow basis-56 space-y-1">
              <p className="break-all font-medium" title={root?.path}>
                {a
                  ? accountName(a) + " · "
                  : root
                    ? (root.name || root.path) + " · "
                    : i.cause !== "dependency"
                      ? i.resource + " · "
                      : ""}
                <span className={i.automatic ? "" : "text-destructive"}>
                  {label}
                </span>
              </p>
              {onBatch ? (
                <details>
                  <summary className="cursor-pointer text-muted-foreground">
                    影响 {i.batchIds.length} 批 · {i.jobs} 项任务
                    {!!i.posts && " · " + i.posts + " 篇"}
                    {i.dueAt && " · " + formatTime(i.dueAt) + " 自动重试"}
                  </summary>
                  <div className="mt-1 flex max-h-36 flex-wrap gap-1 overflow-auto">
                    {i.batchIds.map((id) => (
                      <Button
                        key={id}
                        variant="outline"
                        size="xs"
                        className="max-w-full"
                        onClick={() => onBatch(id)}
                      >
                        <span className="truncate">{id}</span>
                      </Button>
                    ))}
                  </div>
                </details>
              ) : (
                <p className="text-muted-foreground">
                  恢复将同时核对 {i.batchIds.length} 个批次中的 {i.jobs} 项任务
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {i.cause === "account" && a && a.state !== "ready" && (
                <>
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => actions.onAccount(a)}
                  >
                    重新登录
                  </Button>
                  {a.hasCredential && a.state !== "disabled" && (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        void actions.runAction(async () => {
                          const r = await api<{
                            account: Account
                            message: string
                          }>("/v1/accounts/" + a.id + "/check", {
                            method: "POST",
                          })
                          if (r.account.state !== "ready")
                            throw new Error(r.message || "该账号尚未就绪")
                        }, "已核对账号身份")
                      }
                    >
                      核验身份
                    </Button>
                  )}
                </>
              )}
              {i.cause === "root" && (
                <Button variant="outline" size="xs" onClick={actions.onRoots}>
                  管理目录
                </Button>
              )}
              <Button
                size="xs"
                disabled={
                  busy ||
                  (i.cause === "account" &&
                    !!a &&
                    a.state !== "ready" &&
                    a.state !== "rate_limited")
                }
                onClick={() =>
                  void control({ issueId: i.id, action: "recover" })
                }
              >
                {i.cause === "archive" ? "修复并继续" : "核对并恢复"}
              </Button>
            </div>
          </div>
        )
      })}
    </>
  )
}

export function BatchesView({
  batches,
  issues,
  subs,
  actions,
  onBatch,
  onPosts,
  onHistory,
  onStart,
  ...filters
}: Props) {
  const { busy, control, feedback } = useBatchControl(actions)
  const [cancel, setCancel] = useState<Batch>()
  const shown =
    filters.jobOffset === 0
      ? issues.filter(
          (i) =>
            filters.jobTab === "all" ||
            (filters.jobTab === "attention" && !i.automatic) ||
            (filters.jobTab === "active" && i.automatic)
        )
      : []
  return (
    <div className="flex h-full min-h-0 flex-col">
      <TaskToolbar {...filters} pageSize={20} />
      {feedback}
      <div
        key={filters.jobTab + filters.jobOffset}
        className="min-h-0 flex-1 divide-y overflow-y-auto overscroll-contain text-xs"
      >
        <BatchIssues
          issues={shown}
          actions={actions}
          busy={busy}
          control={control}
          onBatch={onBatch}
        />
        {!batches.length &&
          (filters.refreshing ? (
            <Skeleton className="m-4 h-28" />
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ListChecks />
                </EmptyMedia>
                <EmptyTitle>
                  {filters.jobCounts.all ? "当前分类暂无批次" : "暂无任务"}
                </EmptyTitle>
              </EmptyHeader>
              <EmptyContent>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    filters.jobCounts.all ? filters.setJobTab("all") : onStart()
                  }
                >
                  {filters.jobCounts.all ? "查看全部" : "前往收藏"}
                </Button>
              </EmptyContent>
            </Empty>
          ))}
        {batches.map((b) => {
          const sub = subs.find((s) => s.id === b.subscriptionId)
          const account = actions.accounts.find((a) => a.id === b.accountId)
          const root = actions.roots.find((r) => r.id === b.rootId)
          const source = sub?.source
          const pending = b.running + b.waiting
          const status =
            b.bucket === "attention"
              ? "需处理"
              : b.bucket === "done"
                ? b.cancelled === b.total
                  ? "已取消"
                  : "已结束"
                : b.running
                  ? "进行中"
                  : b.waiting
                    ? "等待中"
                    : "已暂停"
          return (
            <div
              key={b.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="min-w-0 grow basis-64 space-y-1.5 text-muted-foreground">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="max-w-full break-all text-sm font-medium text-foreground">
                    {source && (source.name || source.remoteUid) + " · "}
                    {batchTitle(b)}
                  </span>
                  <Badge
                    variant={
                      b.bucket === "attention" ? "destructive" : "outline"
                    }
                  >
                    {status}
                  </Badge>
                </div>
                <p className="truncate" title={root?.path}>
                  {[
                    formatTime(b.createdAt),
                    account
                      ? accountName(account)
                      : b.accounts > 1
                        ? b.accounts + " 个账号"
                        : "",
                    b.recordOnly
                      ? b.initial
                        ? "历史仅记录"
                        : "仅记录"
                      : root?.name || root?.path,
                    b.from && "从 " + formatTime(b.from),
                    b.until && "至 " + formatTime(b.until),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <p className="break-words tabular-nums">
                  {progress(b)}
                  {!!b.savedPosts && " · " + b.savedPosts + " 篇有原件"}
                  {!!b.downloaded && " · 本次下载 " + b.downloaded + " 项"}
                </p>
                {b.dueAt && <p>{formatTime(b.dueAt)} 自动继续</p>}
              </div>
              <div className="flex max-w-full flex-wrap gap-1.5">
                {sub?.state === "active" &&
                  sub.coverageGap &&
                  b.bucket === "attention" && (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => onHistory(sub)}
                    >
                      补采历史
                    </Button>
                  )}
                {!!b.posts && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => onPosts(b)}
                  >
                    作品 ({b.posts})
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => onBatch(b.id)}
                >
                  查看任务 ({b.total})
                </Button>
                {b.managed && pending > 0 && (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void control({ action: "pause", batchId: b.id })
                    }
                  >
                    <Pause />
                    整批暂停
                  </Button>
                )}
                {b.managed && b.paused + b.blocked > 0 && (
                  <Button
                    size="xs"
                    disabled={busy}
                    onClick={() =>
                      void control({ action: "resume", batchId: b.id })
                    }
                  >
                    <Play />
                    整批继续
                  </Button>
                )}
                {b.managed && pending + b.paused + b.blocked > 0 && (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setCancel(b)}
                  >
                    <Square />
                    取消批次
                  </Button>
                )}
              </div>
            </div>
          )
        })}
      </div>
      <AlertDialog
        open={!!cancel}
        onOpenChange={(v) => {
          if (!v) setCancel(undefined)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              取消这批{cancel && batchTitle(cancel)}任务？
            </AlertDialogTitle>
            <AlertDialogDescription>
              本批次中尚未完成的任务将停止，无法继续。已记录的作品和已保存的原件会保留。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>返回</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={() => {
                if (cancel)
                  void control({ action: "cancel", batchId: cancel.id })
                setCancel(undefined)
              }}
            >
              取消批次
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
