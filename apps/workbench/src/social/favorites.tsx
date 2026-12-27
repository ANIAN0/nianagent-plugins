"use client"

import { useEffect, useState } from "react"
import { Bookmark, FolderOpen } from "lucide-react"
import { Button } from "@/ui/button"
import { Badge } from "@/ui/badge"
import { Checkbox } from "@/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu"
import { Skeleton } from "@/ui/skeleton"
import { Tabs, TabsList, TabsTrigger } from "@/ui/tabs"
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
import { notifyToast } from "@/workbench/plugin-client"
import { MediaThumbnail, PostDetailSheet } from "./dialogs"
import { useArchiveTransfer } from "./use-archive-transfer"
import {
  api,
  canDownloadPost,
  formatTime,
  PLATFORM_LABEL,
  STATE_LABEL,
  type Account,
  type Job,
  type Post,
  type Root,
  rootStatus,
} from "./types"

type Props = {
  accounts: Account[]
  roots: Root[]
  jobs: Job[]
  refresh: () => Promise<void>
  onLimits: (account: Account) => void
  onJobs: () => void
  onAccounts: () => void
  onRoots: () => void
  onMedia: (post: Post, assetId?: string) => void
  onCopy: (post: Post) => void
}
type Page = {
  posts: Post[]
  total: number
  next: number
  more: boolean
  synced: string
}
const selectStyle =
  "h-8 min-w-0 max-w-full truncate rounded-lg border border-input bg-background px-2 text-xs"
const label = (a: Account) =>
  [PLATFORM_LABEL[a.platform], a.displayName, a.loginUid]
    .filter(Boolean)
    .join(" · ")
const pending = canDownloadPost

const liveJob = (j: Job) =>
  ["queued", "running", "waiting", "paused"].includes(j.state)

function HistorySync({
  accounts,
  account,
  jobs,
  refresh,
}: Props & { account: Account }) {
  const [selected, setSelected] = useState<string[]>([])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<string[]>([])
  const eligible = accounts.filter((a) =>
    ["x", "weibo", "douyin"].includes(a.platform)
  )
  const status = (a: Account) => {
    const job = jobs.find(
      (j) => j.kind === "sync_favorites" && j.accountId === a.id && liveJob(j)
    )
    if (job) return STATE_LABEL[job.state] || job.state
    if (!["ready", "rate_limited"].includes(a.state))
      return STATE_LABEL[a.state] || a.state || "未就绪"
    return ""
  }
  const available = eligible.filter((a) => !status(a))
  const targets = available.filter((a) => selected.includes(a.id))
  const start = async () => {
    if (busy || !targets.length) return
    setBusy(true)
    try {
      const results = await Promise.allSettled(
        targets.map((a) =>
          api("/v1/accounts/" + a.id + "/favorites/sync", {
            method: "POST",
            body: JSON.stringify({ all: true }),
          })
        )
      )
      const failed: string[] = []
      const messages: string[] = []
      results.forEach((result, i) => {
        if (result.status === "rejected") {
          const a = targets[i]!
          failed.push(a.id)
          messages.push(
            label(a) + " · " + (result.reason?.message || "提交失败")
          )
        }
      })
      setErrors(messages)
      setSelected(failed)
      if (!failed.length) setOpen(false)
      if (targets.length > failed.length)
        notifyToast(
          "已为 " + (targets.length - failed.length) + " 个账号排队同步历史收藏"
        )
      await refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setSelected(status(account) ? [] : [account.id])
          setErrors([])
          setOpen(true)
        }}
      >
        同步全部历史
      </Button>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (!busy) setOpen(v)
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>同步全部历史收藏</DialogTitle>
            <DialogDescription>
              从最新一页读到平台可见的末尾。只同步列表，不下载附件，不取消收藏。各账号按采集频率独立运行，可在任务页暂停和继续。
            </DialogDescription>
          </DialogHeader>
          <div className="grid max-h-[45vh] gap-3 overflow-y-auto p-1 text-sm">
            <label className="flex items-center gap-2">
              <Checkbox
                disabled={busy || !available.length}
                checked={
                  targets.length > 0 && targets.length === available.length
                }
                onCheckedChange={(v) =>
                  setSelected(v ? available.map((a) => a.id) : [])
                }
              />
              全选可用账号（{available.length}）
            </label>
            {eligible.map((a) => (
              <label className="flex items-center gap-2" key={a.id}>
                <Checkbox
                  disabled={busy || !!status(a)}
                  checked={!status(a) && selected.includes(a.id)}
                  onCheckedChange={(v) =>
                    setSelected((prev) =>
                      v ? [...prev, a.id] : prev.filter((id) => id !== a.id)
                    )
                  }
                />
                <span className="min-w-0 break-all">{label(a)}</span>
                {status(a) && <Badge variant="outline">{status(a)}</Badge>}
              </label>
            ))}
            {errors.map((message) => (
              <p className="break-all text-destructive" key={message}>
                {message}
              </p>
            ))}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              关闭
            </Button>
            <Button
              disabled={busy || !targets.length}
              onClick={() => void start()}
            >
              {busy ? "提交中…" : "开始后台同步（" + targets.length + "）"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

export function Favorites(props: Props) {
  const accounts = props.accounts.filter((a) =>
    ["x", "weibo", "douyin"].includes(a.platform)
  )
  const [id, setId] = useState("")
  const account = accounts.find((a) => a.id === id) ?? accounts[0]
  if (!account)
    return (
      <div className="flex flex-col items-center gap-3 p-10 text-sm">
        <Bookmark className="size-6 text-muted-foreground" />
        绑定微博、X 或抖音账号后即可同步收藏
        <Button size="sm" onClick={props.onAccounts}>
          管理账号
        </Button>
      </div>
    )
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2">
        <select
          aria-label="收藏账号"
          className={selectStyle}
          value={account.id}
          onChange={(e) => setId(e.target.value)}
        >
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {label(a)}
            </option>
          ))}
        </select>
        <Badge variant="outline">
          {STATE_LABEL[account.state] || account.state}
        </Badge>
        <Button
          variant="ghost"
          size="xs"
          onClick={() => props.onLimits(account)}
        >
          采集频率
        </Button>
        <Button variant="ghost" size="xs" onClick={props.onAccounts}>
          管理账号
        </Button>
        <HistorySync {...props} account={account} />
      </div>
      <AccountFavorites
        {...props}
        key={account.id + ":" + account.generation}
        account={account}
      />
    </div>
  )
}

function AccountFavorites({
  onJobs,
  account,
  roots,
  jobs,
  refresh,
  onMedia,
  onCopy,
  onRoots,
}: Props & { account: Account }) {
  const base = `/v1/accounts/${account.id}/favorites`
  const [filter, setFilter] = useState("all")
  const [offset, setOffset] = useState(0)
  const [data, setData] = useState<Page>()
  const [version, setVersion] = useState(0)
  const [issue, setIssue] = useState("")
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [detail, setDetail] = useState("")
  const [remove, setRemove] = useState<Post | null>(null)
  const [root, setRoot] = useState("")
  const target = root
    ? roots.find((r) => r.id === root)
    : (roots.find((r) => r.state === "online" && r.id.startsWith("lib_")) ??
      roots.find((r) => r.state === "online"))
  const tasks = jobs.filter(
    (j) => j.accountId === account.id && j.kind.endsWith("_favorites")
  )
  const active = tasks.find(liveJob)
  const syncActive = tasks.some(
    (j) => j.kind === "sync_favorites" && liveJob(j)
  )
  const downloadActive = tasks.some(
    (j) => j.kind === "download_favorites" && liveJob(j)
  )
  const sync = tasks.find((j) => j.kind === "sync_favorites")
  const downloading = tasks.find((j) => j.kind === "download_favorites")
  const removed = filter === "removed"
  const ready = account.state === "ready" || account.state === "rate_limited"
  const transfer = useArchiveTransfer()
  const rows = data?.posts ?? []
  const ids = removed ? [] : rows.filter(pending).map((p) => p.id)
  const all = ids.every((id) => selected.includes(id))
  const post = rows.find((p) => p.id === detail)
  const path =
    base + "?filter=" + (filter === "all" ? "" : filter) + "&offset=" + offset
  useEffect(() => {
    let live = true
    api<Page>(path)
      .then((page) => {
        if (!live) return
        if (!page.posts.length && offset > 0) {
          setOffset(Math.max(0, offset - 20))
          return
        }
        setData(page)
        setIssue("")
      })
      .catch((e) => {
        if (live) setIssue(e instanceof Error ? e.message : "读取收藏失败")
      })
    return () => {
      live = false
    }
  }, [path, offset, version, jobs])

  const changePage = (next: number) => {
    setData(undefined)
    setDetail("")
    setOffset(next)
  }
  const submit = async (action: string, body: object, message: string) => {
    if (busy) return
    setBusy(true)
    try {
      await api(base + action, { method: "POST", body: JSON.stringify(body) })
      if (action === "/download" && target) {
        try {
          localStorage.setItem("social.favoriteRoot." + account.id, target.id)
        } catch {}
      }
      setSelected([])
      setDetail("")
      setVersion((v) => v + 1)
      notifyToast(message)
      await refresh()
    } catch (e) {
      notifyToast(e instanceof Error ? e.message : "操作失败", {
        tone: "error",
      })
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    try {
      setRoot(localStorage.getItem("social.favoriteRoot." + account.id) || "")
    } catch {
      setRoot("")
    }
  }, [account.id])
  const download = (items: { postId: string; assetIds?: string[] }[]) => {
    if (!target || target.state !== "online") {
      onRoots()
      return
    }
    void submit("/download", { items, rootId: target.id }, "已加入收藏下载队列")
  }
  const locked = busy || !ready
  return (
    <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="sticky top-0 z-10 max-h-[45dvh] overflow-y-auto bg-card">
        {transfer.status}
        {account.platform !== "weibo" && (
          <p className="px-4 pt-2 text-xs text-muted-foreground">
            {account.platform === "x"
              ? "同步 X 书签。取消书签前，请在 OpenCLI 浏览器登录所选账号。"
              : "同步抖音收藏的作品。请在 OpenCLI 浏览器保持所选账号登录。"}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
          <Tabs
            value={filter}
            onValueChange={(v) => {
              if (v !== filter) {
                setFilter(v)
                setSelected([])
                changePage(0)
              }
            }}
          >
            <TabsList className="h-8">
              {Object.entries({
                all: "全部",
                pending: "待归档",
                done: "已归档",
                removed: "已取消",
              }).map(([key, text]) => (
                <TabsTrigger key={key} value={key} className="text-xs">
                  {text}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <span className="text-xs text-muted-foreground">
            {data ? data.total + " 篇" : ""}
          </span>
          <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
            {data?.synced && (
              <span className="text-xs text-muted-foreground">
                {formatTime(data.synced)} 同步
              </span>
            )}
            <Button
              size="sm"
              disabled={locked || syncActive}
              onClick={() => {
                setFilter("all")
                setOffset(0)
                setSelected([])
                void submit("/sync", { older: false }, "已排队同步最新收藏")
              }}
            >
              同步最新
            </Button>
            {!!data?.synced && data.next > 0 && !removed && (
              <Button
                size="sm"
                variant="outline"
                disabled={locked || syncActive}
                onClick={() =>
                  void submit("/sync", { older: true }, "已排队加载更早收藏")
                }
              >
                加载更早收藏
              </Button>
            )}
          </div>
        </div>
        {!removed && (
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
            <select
              aria-label="收藏保存位置"
              className={selectStyle + " sm:max-w-72"}
              value={target?.id || ""}
              onChange={(e) => setRoot(e.target.value)}
            >
              {!target && <option value="">请选择保存位置</option>}
              {roots.map((r) => (
                <option key={r.id} value={r.id} disabled={r.state !== "online"}>
                  {r.path}
                  {(r.state !== "online" || r.indexReady === false) &&
                    "（" + rootStatus(r) + "）"}
                </option>
              ))}
            </select>
            <Button size="xs" variant="ghost" onClick={onRoots}>
              管理目录
            </Button>
            {!!ids.length && (
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  setSelected((prev) =>
                    all
                      ? prev.filter((id) => !ids.includes(id))
                      : Array.from(new Set([...prev, ...ids])).slice(0, 200)
                  )
                }
              >
                {all ? "取消本页" : "全选本页"}
              </Button>
            )}
            {!!selected.length && (
              <>
                <Button
                  size="xs"
                  disabled={locked || downloadActive}
                  onClick={() => download(selected.map((postId) => ({ postId })))}
                >
                  下载所选 ({selected.length})
                </Button>
                <Button size="xs" variant="ghost" onClick={() => setSelected([])}>
                  清空选择
                </Button>
              </>
            )}
          </div>
        )}
      </div>
      {[sync, downloading].map(
        (j) =>
          j &&
          j.state !== "cancelled" &&
          (j === sync || j.state !== "succeeded") && (
            <p key={j.id} className="bg-muted/40 px-4 py-2 text-xs break-words">
              {STATE_LABEL[j.state]} · {j.summary}
              {j.state === "waiting" &&
                j.dueAt &&
                " · 下次尝试 " + formatTime(j.dueAt)}
              {j.state !== "succeeded" && (
                <Button size="xs" variant="ghost" onClick={onJobs}>
                  管理任务
                </Button>
              )}
            </p>
          )
      )}
      {issue ? (
        <div className="p-4 text-sm text-destructive">
          {issue}{" "}
          <Button
            variant="outline"
            size="xs"
            onClick={() => setVersion((v) => v + 1)}
          >
            重试
          </Button>
        </div>
      ) : !data ? (
        <Skeleton className="m-4 h-24" />
      ) : !rows.length ? (
        <div className="p-10 text-center text-sm text-muted-foreground">
          {data.synced
            ? "当前筛选下没有收藏"
            : "点击「同步收藏」读取当前账号的收藏，原件只在选择下载后保存。"}
        </div>
      ) : (
        <div className="divide-y">
          {rows.map((p) => {
            const cover =
              p.assets?.find((a) => a.state === "done") ?? p.assets?.[0]
            return (
              <article
                key={p.id}
                className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-muted/20"
              >
                <div className="relative w-4 shrink-0">
                  {pending(p) && !removed && (
                    <Checkbox
                      aria-label={`选择收藏 ${p.remotePostId}`}
                      checked={selected.includes(p.id)}
                      disabled={
                        selected.length >= 200 && !selected.includes(p.id)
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
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  onClick={() => setDetail(p.id)}
                >
                  {cover && (
                    <MediaThumbnail
                      post={p}
                      assetId={cover.id}
                      favoriteAccount={account.id}
                    />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {p.authorName || p.authorUid}
                    </span>
                    <span className="line-clamp-2 text-xs break-words">
                      {p.text || p.title || "无正文"}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {formatTime(p.publishedAt)} ·{" "}
                      {p.assetsTotal
                        ? `已下载 ${p.assetsCompleted}/${p.assetsTotal}`
                        : "无可下载附件"}
                    </span>
                  </span>
                </button>
                <div className="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
                  {p.archiveRelDir && (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true)
                        try {
                          await api("/v1/posts/" + p.id + "/check-archive", {
                            method: "POST",
                          })
                          notifyToast("已核对现有附件与清单")
                        } catch (e) {
                          notifyToast((e as Error).message, { tone: "error" })
                        } finally {
                          setBusy(false)
                          setVersion((v) => v + 1)
                        }
                      }}
                    >
                      检查并修复清单
                    </Button>
                  )}
                  {p.assetsCompleted > 0 && (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="打开归档"
                      onClick={() => onMedia(p)}
                    >
                      <FolderOpen />
                    </Button>
                  )}
                  {p.assetsTotal > 0 && p.assetsCompleted === p.assetsTotal && (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button size="xs" variant="outline" disabled={busy}>
                            发送到
                          </Button>
                        }
                      />
                      <DropdownMenuContent align="end">
                        <DropdownMenuGroup>
                          {transfer.menuItems(p)}
                        </DropdownMenuGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                  {!removed && pending(p) && (
                    <Button
                      size="xs"
                      disabled={locked || downloadActive}
                      onClick={() => download([{ postId: p.id }])}
                    >
                      下载
                    </Button>
                  )}
                  {!removed && (
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={locked || !!active}
                      onClick={() => setRemove(p)}
                    >
                      取消平台收藏
                    </Button>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      )}
      {(offset > 0 || data?.more) && (
        <div className="flex justify-center gap-3 border-t p-3">
          <Button
            size="xs"
            variant="outline"
            disabled={!offset}
            onClick={() => changePage(offset - 20)}
          >
            上一页
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={!data?.more}
            onClick={() => changePage(offset + 20)}
          >
            下一页
          </Button>
        </div>
      )}
      <PostDetailSheet
        key={detail}
        post={post ?? null}
        roots={roots}
        favoriteAccount={account.id}
        readOnly={removed || locked || downloadActive}
        onClose={() => setDetail("")}
        onOpenMedia={onMedia}
        onCopyPath={onCopy}
        onDownload={(p, assetIds) => download([{ postId: p.id, assetIds }])}
      />
      <AlertDialog
        open={!!remove}
        onOpenChange={(open) => {
          if (!open) setRemove(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              确认在{PLATFORM_LABEL[account.platform]}取消收藏？
            </AlertDialogTitle>
            <AlertDialogDescription className="break-all">
              {label(account)} 将取消收藏{" "}
              {remove?.authorName || remove?.authorUid} 的作品（
              {remove?.remotePostId}）。
              {remove &&
                pending(remove) &&
                `还有 ${remove.assetsTotal - remove.assetsCompleted} 个附件未下载，取消后可能无法再获取。`}
              本地归档会保留。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>返回</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={locked || !!active}
              onClick={() => {
                if (remove)
                  void submit(
                    "/" + remove.id + "/remove",
                    { confirm: true, generation: account.generation },
                    "已取消平台收藏，本地归档已保留"
                  )
              }}
            >
              确认取消收藏
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
