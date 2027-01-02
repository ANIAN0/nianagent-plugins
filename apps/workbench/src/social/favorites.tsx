"use client"

import { useEffect, useState } from "react"
import { Checkbox } from "@/ui/checkbox"
import { Bookmark } from "lucide-react"
import { Button } from "@/ui/button"
import { Badge } from "@/ui/badge"
import { Input } from "@/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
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
import { useListScroll, useViewState, viewKey } from "./view-state"
import { PostList, type PostActions } from "./post-list"
import {
  api,
  formatTime,
  PLATFORM_LABEL,
  STATE_LABEL,
  type Account,
  type Job,
  type Post,
  rootStatus,
} from "./types"

type Props = PostActions & {
  onAccounts: () => void
  onLimits: (account: Account) => void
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
      (j) =>
        j.kind === "sync_favorites" &&
        !j.businessKey?.endsWith(":latest") &&
        j.accountId === a.id &&
        liveJob(j)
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
      await api("/v1/favorites/sync", {
        method: "POST",
        body: JSON.stringify({ accountIds: targets.map((a) => a.id) }),
      })
      setErrors([])
      setSelected([])
      setOpen(false)
      notifyToast(
        "已将 " + targets.length + " 个账号的历史收藏同步加入同一批次"
      )
      await refresh()
    } catch (e) {
      setErrors([e instanceof Error ? e.message : "提交失败，请刷新后核对任务"])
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
  const [lastAccount] = useState(() => {
    try {
      return localStorage.getItem("social.favoriteAccount") ?? ""
    } catch {
      return ""
    }
  })
  const [id, setId] = useViewState("favorites", "account", lastAccount)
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
          onChange={(e) => {
            setId(e.target.value)
            try {
              localStorage.setItem("social.favoriteAccount", e.target.value)
            } catch {}
          }}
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
        {["auth_required", "risk_paused", "unverified"].includes(
          account.state
        ) && (
          <Button
            size="xs"
            variant="outline"
            onClick={() => props.onAccount(account)}
          >
            重新登录
          </Button>
        )}
        <HistorySync {...props} account={account} />
      </div>
      <AccountFavorites
        {...props}
        key={viewKey(account.id, account.generation)}
        account={account}
      />
    </div>
  )
}

function AccountFavorites({
  onBatch,
  onAccount,
  accounts,
  account,
  roots,
  jobs,
  refresh,
  onMedia,
  onCopy,
  onRelated,
  runAction,
  onRoots,
}: Props & { account: Account }) {
  const base = `/v1/accounts/${account.id}/favorites`
  const source = viewKey("favorites", account.id, account.generation)
  const [filter, setFilter] = useViewState(source, "filter", "all")
  const [search, setSearch] = useViewState(source, "search", "")
  const [query, setQuery] = useViewState(source, "query", "")
  const scope = viewKey(source, filter, query)
  const [offset, setOffset] = useViewState(scope, "offset", 0)
  const [result, setResult] = useState<{ path: string; page: Page }>()
  const [version, setVersion] = useState(0)
  const [issue, setIssue] = useState("")
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useViewState<string[]>(scope, "selected", [])
  const [removal, setRemove] = useState<{
    post: Post
    generation: number
  } | null>(null)
  const remove =
    removal?.generation === account.generation ? removal.post : null
  const [root, setRoot] = useState(() => {
    try {
      return localStorage.getItem("social.favoriteRoot." + account.id) || ""
    } catch {
      return ""
    }
  })
  const target = roots.find((r) => r.id === root)
  const tasks = jobs.filter(
    (j) => j.accountId === account.id && j.kind.endsWith("_favorites")
  )
  const active = tasks.find(liveJob)
  const latest = tasks.find(
    (j) => j.kind === "sync_favorites" && j.businessKey?.endsWith(":latest")
  )
  const history = tasks.find(
    (j) => j.kind === "sync_favorites" && !j.businessKey?.endsWith(":latest")
  )
  const downloadActive = tasks.some(
    (j) => j.kind === "download_favorites" && liveJob(j)
  )
  const downloading = tasks.find((j) => j.kind === "download_favorites")
  const removed = filter === "removed"
  const ready = account.state === "ready" || account.state === "rate_limited"
  const path =
    base +
    "?filter=" +
    (filter === "all" ? "" : filter) +
    "&offset=" +
    offset +
    "&q=" +
    encodeURIComponent(query)
  const data = result?.path === path ? result.page : undefined
  const rows = data?.posts ?? []
  const scrollRef = useListScroll(viewKey(scope, offset), !!data)
  useEffect(() => {
    let live = true
    api<Page>(path)
      .then((page) => {
        if (!live) return
        if (!page.posts.length && offset > 0) {
          setOffset(Math.max(0, offset - 20))
          return
        }
        setResult({ path, page })
        setIssue("")
      })
      .catch((e) => {
        if (live) setIssue(e instanceof Error ? e.message : "读取收藏失败")
      })
    return () => {
      live = false
    }
  }, [path, offset, version, jobs, setOffset])

  const submit = async (action: string, body: object, message: string) => {
    if (busy) return
    setBusy(true)
    try {
      await api(base + action, { method: "POST", body: JSON.stringify(body) })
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
  const locked = busy || !ready
  return (
    <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="sticky top-0 z-10 max-h-[45dvh] overflow-y-auto bg-card">
        {account.platform !== "weibo" && (
          <p className="px-4 pt-2 text-xs text-muted-foreground">
            {account.platform === "x"
              ? "同步 X 书签。取消书签前，请在 OpenCLI 浏览器登录所选账号。"
              : "同步抖音收藏的作品。请在 OpenCLI 浏览器保持所选账号登录。"}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
          <form
            className="flex min-w-0 items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault()
              setQuery(search.trim())
            }}
          >
            <Input
              className="h-8 w-44 max-w-full text-xs"
              placeholder="搜索标题、正文、作者或 ID"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Button type="submit" size="xs" variant="outline">
              搜索
            </Button>
            {query && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  setSearch("")
                  setQuery("")
                }}
              >
                清除
              </Button>
            )}
          </form>
          <Tabs
            value={filter}
            onValueChange={setFilter}
          >
            <TabsList className="h-8">
              {Object.entries({
                all: "全部",
                remaining: "待保存",
                saved: "已保存",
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
                {formatTime(data.synced)} 同步最新
              </span>
            )}
            <Button
              size="sm"
              disabled={locked || (!!latest && liveJob(latest))}
              onClick={() => {
                void submit("/sync", { older: false }, "已排队同步最新收藏")
              }}
            >
              同步最新
            </Button>
            {!!data?.synced && data.next > 0 && !removed && (
              <Button
                size="sm"
                variant="outline"
                disabled={locked || (!!history && liveJob(history))}
                onClick={() =>
                  void submit("/sync", { older: true }, "已排队加载更早收藏")
                }
              >
                从平台加载更早收藏（第 {data.next} 页）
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
              <option value="">下载时选择位置</option>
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
          </div>
        )}
      </div>
      {[latest, history, downloading].map(
        (j) =>
          j &&
          j.state !== "cancelled" &&
          (j !== downloading || j.state !== "succeeded") && (
            <p key={j.id} className="bg-muted/40 px-4 py-2 text-xs break-words">
              {j === latest
                ? "最新收藏"
                : j === history
                  ? "历史收藏"
                  : "收藏下载"}{" "}
              · {STATE_LABEL[j.state]} · {j.summary}
              {j.state === "waiting" &&
                j.dueAt &&
                " · 下次尝试 " + formatTime(j.dueAt)}
              {j.state !== "succeeded" && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => onBatch(j.batchId || j.id)}
                >
                  管理任务
                </Button>
              )}
            </p>
          )
      )}
      {issue && (
        <div role="alert" className="p-4 text-sm text-destructive">
          {issue}{" "}
          <Button
            variant="outline"
            size="xs"
            onClick={() => setVersion((v) => v + 1)}
          >
            重试
          </Button>
        </div>
      )}
      {!data ? (
        !issue && <Skeleton className="m-4 h-24" />
      ) : !rows.length && !selected.length ? (
        <div className="p-10 text-center text-sm text-muted-foreground">
          {query
            ? "没有匹配的收藏"
            : data.synced
              ? "当前筛选下没有收藏"
              : "点击「同步最新」读取当前账号的收藏，原件只在选择下载后保存。"}
        </div>
      ) : (
        <PostList
          key={scope}
          scope={scope}
          accounts={accounts}
          posts={rows}
          roots={roots}
          jobs={jobs}
          selected={selected}
          setSelected={setSelected}
          readOnly={removed || locked || downloadActive}
          favoriteAccount={account.id}
          defaultRoot={target?.id}
          rememberRoot={(id) => {
            setRoot(id)
            try {
              localStorage.setItem("social.favoriteRoot." + account.id, id)
            } catch {}
          }}
          onMedia={onMedia}
          onCopy={onCopy}
          onRelated={onRelated}
          onBatch={onBatch}
          onAccount={onAccount}
          onRoots={onRoots}
          refresh={refresh}
          runAction={runAction}
          remove={
            removed
              ? undefined
              : (post) => setRemove({ post, generation: account.generation })
          }
          removalLocked={locked || !!active}
        />
      )}
      {(offset > 0 || data?.more) && (
        <div className="flex justify-center gap-3 border-t p-3">
          <Button
            size="xs"
            variant="outline"
            disabled={!offset}
            onClick={() => setOffset(offset - 20)}
          >
            上一页
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={!data?.more}
            onClick={() => setOffset(offset + 20)}
          >
            下一页
          </Button>
        </div>
      )}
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
                remove.assetsTotal > remove.assetsCompleted &&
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
