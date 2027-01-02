"use client"

import { useEffect, useRef, useState } from "react"
import {
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  FolderOpen,
} from "lucide-react"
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
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { Checkbox } from "@/ui/checkbox"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/ui/collapsible"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import { Input } from "@/ui/input"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/ui/sheet"
import { Textarea } from "@/ui/textarea"
import {
  api,
  archiveLabel,
  canDownloadAsset,
  canDownloadPost,
  formatBytes,
  formatTime,
  INTERVAL_OPTIONS,
  PLATFORM_LABEL,
  STATE_LABEL,
  type Account,
  type PlatformCaps,
  type Post,
  type Root,
  rootStatus,
  type Subscription,
} from "./types"

const profileHints: Record<string, string> = {
  weibo: "https://weibo.com/u/1234567890",
  x: "https://x.com/username 或 @username",
  douyin: "https://www.douyin.com/user/… 或 sec_uid",
  bilibili: "https://space.bilibili.com/123456 或 UID",
}

const selectClass =
  "h-8 w-full rounded-lg border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"

export function SubscriptionDialog(
  props: Parameters<typeof SubscriptionForm>[0]
) {
  return props.open ? (
    <SubscriptionForm key={props.editing?.id ?? "new"} {...props} />
  ) : null
}

function SubscriptionForm({
  platforms,
  open,
  onOpenChange,
  editing,
  impact,
  accounts,
  roots,
  defaultRootId,
  onOpenRoots,
  onSaved,
  onError,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  platforms: PlatformCaps[]
  impact?: React.ReactNode
  editing: Subscription | null
  accounts: Account[]
  roots: Root[]
  defaultRootId?: string
  onOpenRoots: () => void
  onSaved: (message: string) => void
  onError: (message: string) => void
}) {
  const [platform, setPlatform] = useState(() =>
    editing
      ? editing.source?.platform || "weibo"
      : (platforms.find((p) => accounts.some((a) => a.platform === p.platform))
          ?.platform ??
        platforms[0]?.platform ??
        "weibo")
  )
  const platformAccounts = accounts.filter((a) => a.platform === platform)
  const [biliFeed, setBiliFeed] = useState("video")
  const [url, setUrl] = useState(
    editing?.source?.profileUrl || editing?.source?.remoteUid || ""
  )
  const [preview, setPreview] = useState<{
    remoteUid: string
    profileUrl: string
  } | null>(editing?.source ?? null)
  const [name, setName] = useState(editing?.source?.name || "")
  const [accountId, setAccountId] = useState(
    editing?.accountId ?? platformAccounts[0]?.id ?? ""
  )
  const [rootId, setRootId] = useState(() => {
    if (editing) return editing.rootId || ""
    let last = defaultRootId
    try {
      last = localStorage.getItem("social.archiveRoot") || last
    } catch {}
    return (
      roots.find((r) => r.id === last)?.id ??
      (roots.length === 1 ? roots[0].id : "")
    )
  })
  const [mode, setMode] = useState<"archive" | "record_only">(
    editing?.mode === "archive" ? "archive" : "record_only"
  )
  const [initial, setInitial] = useState("none")
  const needsRoot =
    mode === "archive" || initial === "all" || initial === "since"
  const needsDate = initial === "since" || initial === "list_since"
  const saveRoot = needsRoot || editing ? rootId : ""
  const [since, setSince] = useState("")
  const [intervalMinutes, setIntervalMinutes] = useState(
    editing?.intervalMinutes || 1440
  )
  const [includeImages, setIncludeImages] = useState(
    editing?.includeImages ?? true
  )
  const [includeVideos, setIncludeVideos] = useState(
    editing?.includeVideos ?? true
  )
  const [busy, setBusy] = useState(false)
  const [resolving, setResolving] = useState(false)

  const profileUrl = (() => {
    const value = url.trim()
    if (platform !== "bilibili" || editing) return value
    const match = value.match(
      /^(?:(?:(?:https?:)?\/\/)?space\.bilibili\.com\/)?([1-9]\d*)(?:[/?#].*)?$/i
    )
    return match ? `https://space.bilibili.com/${match[1]}/${biliFeed}` : value
  })()

  const resolvingId = useRef<symbol | null>(null)
  useEffect(
    () => () => {
      resolvingId.current = null
    },
    []
  )
  function resetPreview() {
    resolvingId.current = null
    setResolving(false)
    setPreview(null)
  }
  const resolve = async () => {
    const id = Symbol()
    resolvingId.current = id
    if (!url.trim()) return
    setResolving(true)
    try {
      const res = await api<{
        source: { remoteUid: string; profileUrl: string }
      }>("/v1/sources/resolve", {
        method: "POST",
        body: JSON.stringify({ platform, url: profileUrl }),
      })
      if (id === resolvingId.current) setPreview(res.source)
    } catch (e) {
      if (id === resolvingId.current)
        onError(e instanceof Error ? e.message : "解析主页失败")
    } finally {
      if (id === resolvingId.current) setResolving(false)
    }
  }

  const submit = async () => {
    setBusy(true)
    try {
      await api("/v1/subscriptions", {
        method: "POST",
        body: JSON.stringify({
          id: editing?.id,
          expectedRevision: editing?.revision,
          platform,
          profileUrl,
          expectedUid: preview?.remoteUid,
          sourceName: name.trim(),
          accountId,
          rootId: saveRoot,
          mode,
          initialDownload: editing ? undefined : initial,
          since: !editing && needsDate ? since : undefined,
          intervalMinutes,
          includeImages: !needsRoot && !editing ? true : includeImages,
          includeVideos: !needsRoot && !editing ? true : includeVideos,
        }),
      })
      try {
        if (saveRoot) localStorage.setItem("social.archiveRoot", saveRoot)
      } catch {}
      onOpenChange(false)
      onSaved(editing ? "已更新订阅" : "已添加订阅")
    } catch (e) {
      onError(e instanceof Error ? e.message : "保存失败")
    } finally {
      setBusy(false)
    }
  }

  const disabled =
    busy ||
    resolving ||
    !url.trim() ||
    !platformAccounts.some((a) => a.id === accountId) ||
    (!editing && needsDate && !since) ||
    ((needsRoot || !!saveRoot) &&
      !roots.some((r) => r.id === rootId && r.state === "online")) ||
    ((needsRoot || !!editing) && !includeImages && !includeVideos)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? "编辑订阅" : "新增订阅"}</DialogTitle>
          <DialogDescription>
            {editing
              ? `作者 ID：${editing.source?.remoteUid || "-"}`
              : "选择平台并粘贴作者主页链接或 ID。"}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          {impact}
          {!editing && (
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[6rem_minmax(0,1fr)_auto]">
              <select
                aria-label="订阅平台"
                className={`${selectClass} col-span-2 sm:col-span-1`}
                value={platform}
                onChange={(e) => {
                  const next = e.target.value
                  setPlatform(next)
                  setBiliFeed("video")
                  setAccountId(
                    accounts.find((a) => a.platform === next)?.id || ""
                  )
                  setUrl("")
                  resetPreview()
                }}
              >
                {platforms.map((p) => (
                  <option key={p.platform} value={p.platform}>
                    {p.displayName}
                  </option>
                ))}
              </select>
              <Input
                aria-label="作者主页链接或 ID"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value)
                  if (platform === "bilibili" && e.target.value.includes("/")) {
                    setBiliFeed(
                      /\/(?:article|upload\/opus|dynamic)(?:[/?#]|$)/.test(
                        e.target.value
                      )
                        ? "article"
                        : "video"
                    )
                  }
                  resetPreview()
                }}
                placeholder={profileHints[platform] || "作者主页链接或 ID"}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!url.trim() || resolving}
                onClick={() => void resolve()}
              >
                {resolving ? "解析中" : "解析"}
              </Button>
            </div>
          )}

          {!editing && platform === "bilibili" && (
            <label className="flex items-center gap-3 text-xs text-muted-foreground">
              <span>订阅内容</span>
              <select
                className={selectClass}
                value={biliFeed}
                onChange={(e) => {
                  setBiliFeed(e.target.value)
                  resetPreview()
                }}
              >
                <option value="video">视频投稿</option>
                <option value="article">图文投稿</option>
              </select>
            </label>
          )}
          {preview && !editing && (
            <div className="rounded-lg bg-muted/60 px-3 py-1.5 font-mono text-xs break-all text-muted-foreground">
              {platform === "x"
                ? "Handle"
                : platform === "douyin"
                  ? "sec_uid"
                  : "UID"}
              : {preview.remoteUid.replace(/:opus$/, " · 图文")}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              <span>备注昵称</span>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="可选"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              <span>使用账号（本人身份）</span>
              <select
                className={selectClass}
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
              >
                <option value="">
                  {platformAccounts.length ? "选择账号" : "请先绑定该平台账号"}
                </option>
                {platformAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.displayName || a.loginUid} ·{" "}
                    {STATE_LABEL[a.state] || a.state}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {!editing && (
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                <span>首次补采</span>
                <select
                  className={selectClass}
                  value={initial}
                  onChange={(e) => setInitial(e.target.value)}
                >
                  <option value="none">暂不补采</option>
                  <option value="list">仅记录全部可见历史</option>
                  <option value="list_since">仅记录指定日期起的作品</option>
                  <option value="all">下载全部可见历史作品</option>
                  <option value="since">下载指定日期起的作品</option>
                </select>
                {needsDate && (
                  <Input
                    type="date"
                    value={since}
                    onChange={(e) => setSince(e.target.value)}
                  />
                )}
              </label>
            )}
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              <span>检查周期</span>
              <select
                className={selectClass}
                value={String(intervalMinutes)}
                onChange={(e) => setIntervalMinutes(Number(e.target.value))}
              >
                {INTERVAL_OPTIONS.map((o) => (
                  <option key={o.value} value={String(o.value)}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              <span>订阅方式</span>
              <select
                className={selectClass}
                value={mode}
                onChange={(e) =>
                  setMode(e.target.value as "archive" | "record_only")
                }
              >
                <option value="archive">自动下载新作品</option>
                <option value="record_only">仅关注，手动下载</option>
              </select>
            </label>
            {(needsRoot || editing) && (
              <div className="flex flex-col gap-1 text-xs text-muted-foreground">
                <div className="flex items-center justify-between">
                  <span>归档位置</span>
                  <button
                    type="button"
                    onClick={onOpenRoots}
                    className="text-primary hover:underline"
                  >
                    管理目录
                  </button>
                </div>
                <select
                  className={selectClass}
                  value={rootId}
                  onChange={(e) => setRootId(e.target.value)}
                >
                  <option value="">选择媒体库或目录</option>
                  {roots.map((r) => (
                    <option
                      key={r.id}
                      value={r.id}
                      disabled={r.state !== "online"}
                    >
                      {r.path}
                      {(r.state !== "online" || r.indexReady === false) &&
                        "（" + rootStatus(r) + "）"}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {(needsRoot || editing) && (
            <div className="flex flex-wrap items-center gap-5 pt-1 text-xs">
              <label className="flex cursor-pointer items-center gap-2">
                <Checkbox
                  checked={includeImages}
                  onCheckedChange={(v) => setIncludeImages(Boolean(v))}
                />
                <span>图片 / GIF</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <Checkbox
                  checked={includeVideos}
                  onCheckedChange={(v) => setIncludeVideos(Boolean(v))}
                />
                <span>视频 / 实况动图</span>
              </label>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button disabled={disabled} onClick={() => void submit()}>
            {busy
              ? "保存中…"
              : editing
                ? "保存修改"
                : initial === "none"
                  ? "添加订阅"
                  : initial.startsWith("list")
                    ? "订阅并记录历史"
                    : "订阅并下载历史"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function RootsDialog({
  open,
  onOpenChange,
  roots,
  onChanged,
  onError,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  roots: Root[]
  onChanged: (message: string) => void
  onError: (message: string) => void
}) {
  const [path, setPath] = useState("")
  const [busy, setBusy] = useState(false)

  const addRoot = async () => {
    if (!path.trim()) return
    setBusy(true)
    try {
      await api("/v1/roots", {
        method: "POST",
        body: JSON.stringify({ path: path.trim() }),
      })
      setPath("")
      onChanged("已登记归档目录")
    } catch (e) {
      onError(e instanceof Error ? e.message : "登记目录失败")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>媒体库与归档目录</DialogTitle>
          <DialogDescription>
            已自动列出媒体库，也可以添加普通目录。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="flex gap-2">
            <Input
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder="其他本地目录的完整路径"
              onKeyDown={(e) => {
                if (e.key === "Enter") void addRoot()
              }}
            />
            <Button
              disabled={!path.trim() || busy}
              onClick={() => void addRoot()}
            >
              添加目录
            </Button>
          </div>
          <div className="flex max-h-60 flex-col gap-1.5 overflow-auto">
            {roots.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                尚未登记目录
              </p>
            ) : (
              roots.map((r) => (
                <div
                  key={r.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium">
                      {r.name}
                      {r.id.startsWith("lib_") && " · 媒体库"}
                    </div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      {r.path}
                    </div>
                  </div>
                  <Badge
                    variant={r.state === "online" ? "secondary" : "destructive"}
                  >
                    {rootStatus(r)}
                  </Badge>
                </div>
              ))
            )}
          </div>
        </div>

        <DialogFooter showCloseButton />
      </DialogContent>
    </Dialog>
  )
}

export function AddAccountDialog(props: Parameters<typeof AccountForm>[0]) {
  return props.open ? (
    <AccountForm key={props.account?.id ?? "new"} {...props} />
  ) : null
}

function AccountForm({
  platforms,
  open,
  onOpenChange,
  account,
  onDone,
  onError,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  platforms: PlatformCaps[]
  account: Account | null
  onDone: (message: string) => void
  onError: (message: string) => void
}) {
  const [issue, setIssue] = useState("")
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [selectedPlatform, setSelectedPlatform] = useState("weibo")
  const [uid, setUid] = useState("")
  const [displayName, setDisplayName] = useState("")
  const [cookieText, setCookieText] = useState("")
  const [busy, setBusy] = useState(false)

  const platform = account?.platform ?? selectedPlatform
  const bind = async () => {
    setBusy(true)
    setIssue("")
    try {
      const result = await api<{ account: Account }>("/v1/accounts/opencli", {
        method: "POST",
        body: JSON.stringify({ platform, accountId: account?.id }),
      })
      onOpenChange(false)
      onDone(
        `${account ? "已更新登录态" : "已绑定"} · ${result.account.displayName || result.account.loginUid}`
      )
    } catch (e) {
      setIssue(e instanceof Error ? e.message : "绑定失败，请重试")
    } finally {
      setBusy(false)
    }
  }

  const importCookie = async () => {
    setBusy(true)
    try {
      await api("/v1/accounts", {
        method: "POST",
        body: JSON.stringify({
          platform: selectedPlatform,
          loginUid: uid.trim(),
          displayName: displayName.trim(),
          cookieText,
        }),
      })
      onOpenChange(false)
      onDone("已导入并加密保存凭据，请核验身份")
    } catch (e) {
      onError(e instanceof Error ? e.message : "导入失败")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next)
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{account ? "更新登录态" : "绑定账号"}</DialogTitle>
          <DialogDescription className="break-words">
            请在 OpenCLI 连接的浏览器中登录
            {account
              ? `${PLATFORM_LABEL[platform]} 账号 ${account.displayName || account.loginUid}`
              : "所选平台"}
            。核验通过后，登录凭据将加密保存在本机。
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          {!account && (
            <select
              aria-label="平台"
              className={selectClass}
              disabled={busy}
              value={selectedPlatform}
              onChange={(e) => {
                setSelectedPlatform(e.target.value)
                setIssue("")
                setUid("")
                setDisplayName("")
                setCookieText("")
              }}
            >
              {platforms.map((p) => (
                <option key={p.platform} value={p.platform}>
                  {p.displayName}
                </option>
              ))}
            </select>
          )}
          {platform === "douyin" && (
            <p className="text-xs text-muted-foreground">
              请在同一浏览器登录抖音网页版和创作者中心。采集时需保持该账号登录。
            </p>
          )}
          {issue && (
            <p role="alert" className="text-sm break-words text-destructive">
              {issue}
            </p>
          )}
          <Button disabled={busy} onClick={() => void bind()}>
            {busy
              ? "处理中…"
              : issue
                ? "重试"
                : account
                  ? "核验并更新"
                  : "从 OpenCLI 绑定"}
          </Button>
          {!account && platform !== "douyin" && (
            <Collapsible open={showAdvanced} onOpenChange={setShowAdvanced}>
              <CollapsibleTrigger
                render={
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 pt-1 text-xs text-muted-foreground hover:text-foreground"
                  />
                }
              >
                {showAdvanced ? (
                  <ChevronUp className="size-3.5" />
                ) : (
                  <ChevronDown className="size-3.5" />
                )}
                手动导入 cookies.txt
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="mt-2.5 flex flex-col gap-2">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Input
                      value={uid}
                      onChange={(e) => setUid(e.target.value)}
                      placeholder={
                        selectedPlatform === "x"
                          ? "本人 @handle"
                          : "本人登录 UID"
                      }
                    />
                    <Input
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="备注昵称（可选）"
                    />
                  </div>
                  <Textarea
                    value={cookieText}
                    onChange={(e) => setCookieText(e.target.value)}
                    placeholder="粘贴 Netscape cookies.txt 内容"
                    rows={4}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-fit"
                    disabled={busy || !uid.trim() || !cookieText.trim()}
                    onClick={() => void importCookie()}
                  >
                    导入并保存
                  </Button>
                </div>
              </CollapsibleContent>
            </Collapsible>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function PostDetailSheet({
  chosen,
  setChosen,
  post,
  roots,
  onClose,
  onOpenMedia,
  onCopyPath,
  onDownload,
  onCheckAccess,
  onJobs,
  previous,
  next,
  onRepair,
  favoriteAccount,
  readOnly,
}: {
  favoriteAccount?: string
  readOnly?: boolean
  chosen: string[]
  setChosen: (ids: string[]) => void
  post: Post | null
  roots: Root[]
  onClose: () => void
  onOpenMedia: (post: Post, assetId?: string) => void
  onCopyPath: (post: Post) => void
  onCheckAccess?: (post: Post) => void
  previous?: () => void
  next?: () => void
  onJobs: (post: Post) => void
  onRepair: (post: Post) => void
  onDownload: (post: Post, ids?: string[]) => void
}) {
  const rootPath = post?.rootId
    ? roots.find((r) => r.id === post.rootId)?.path
    : undefined
  const selected = chosen.filter((id) =>
    post?.assets?.some((a) => a.id === id && canDownloadAsset(a))
  )

  return (
    <Sheet
      open={Boolean(post)}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <SheetContent
        side="right"
        className="w-full gap-0 overflow-hidden p-0 sm:max-w-lg"
      >
        {post && (
          <>
            <SheetHeader className="border-b border-border pr-12">
              <SheetTitle className="flex flex-wrap items-center gap-2">
                <span className="truncate">
                  {post.authorName || post.authorUid}
                </span>
                <Badge variant="outline">
                  {PLATFORM_LABEL[post.platform] || post.platform}
                </Badge>
                {post.pinned && <Badge variant="secondary">置顶</Badge>}
              </SheetTitle>
              <SheetDescription className="font-mono text-xs">
                {formatTime(post.publishedAt)} · {post.remotePostId}
              </SheetDescription>
            </SheetHeader>

            <div className="flex flex-1 flex-col gap-4 overflow-auto p-4">
              {post.text || post.title ? (
                <p className="text-sm leading-6 break-words whitespace-pre-wrap text-foreground">
                  {post.text || post.title}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">无正文内容</p>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {post.url && (
                  <a
                    href={post.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs hover:bg-muted"
                  >
                    <ExternalLink className="size-3.5" />
                    原文
                  </a>
                )}
                {post.archiveRelDir && post.assetsCompleted > 0 && (
                  <>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onOpenMedia(post)}
                    >
                      <FolderOpen className="size-3.5" />
                      {post.rootId?.startsWith("lib_")
                        ? "在媒体库打开"
                        : "打开作品目录"}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onCopyPath(post)}
                    >
                      <Copy className="size-3.5" />
                      复制路径
                    </Button>
                  </>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onJobs(post)}
                >
                  相关任务
                </Button>
                {(previous || next) && (
                  <>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={!previous}
                      onClick={previous}
                    >
                      上一篇
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={!next}
                      onClick={next}
                    >
                      下一篇
                    </Button>
                  </>
                )}
                {post.archiveRelDir && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onRepair(post)}
                  >
                    {post.archiveIssue === "index"
                      ? "重建索引"
                      : "检查并修复归档"}
                  </Button>
                )}
                {!readOnly && selected.length !== chosen.length ? (
                  <Button size="sm" variant="outline" onClick={() => setChosen([])}>
                    附件状态已变化，清除选择
                  </Button>
                ) : !readOnly && canDownloadPost(post) && (
                  <Button
                    size="sm"
                    onClick={() =>
                      onDownload(post, selected.length ? selected : undefined)
                    }
                  >
                    {selected.length
                      ? `下载所选 (${selected.length})`
                      : post.assetsRestricted
                        ? "下载可用附件"
                        : post.assetsCompleted
                          ? "下载其余附件"
                          : "下载整篇"}
                  </Button>
                )}
              </div>

              {!!post.assetsRestricted && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>充电专属 · 当前账号暂无观看权限</span>
                  {!readOnly && !post.activeJobId && onCheckAccess && (
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => onCheckAccess(post)}
                    >
                      已获权限，重新下载
                    </Button>
                  )}
                </div>
              )}
              {post.archiveRelDir && (
                <div className="rounded-lg bg-muted/50 px-3 py-2 text-xs">
                  <div className="flex items-center justify-between gap-2 text-muted-foreground">
                    <span>归档目录</span>
                    <span>
                      {archiveLabel(post, roots) ||
                        (post.manifestState === "complete" &&
                        post.assetsCompleted === post.assetsTotal
                          ? "清单完整"
                          : post.assetsCompleted
                            ? "部分保存"
                            : "尚未保存")}
                      {post.manifestRevision
                        ? ` · v${post.manifestRevision}`
                        : ""}
                    </span>
                  </div>
                  <p className="mt-1 font-mono text-[11px] break-all text-foreground">
                    {rootPath
                      ? `${rootPath.replace(/[\\/]+$/, "")}${rootPath.includes("\\") ? "\\" : "/"}${post.archiveRelDir.replaceAll("/", rootPath.includes("\\") ? "\\" : "/")}`
                      : post.archiveRelDir}
                  </p>
                </div>
              )}

              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                  <span>附件明细</span>
                  <span className="tabular-nums">
                    {post.assetsCompleted}/{post.assetsTotal}
                    {post.assetsFailed > 0
                      ? ` · 失败 ${post.assetsFailed}`
                      : ""}
                  </span>
                </div>

                {!post.assets?.length ? (
                  <p className="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
                    纯文字作品（0 附件）
                  </p>
                ) : (
                  <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
                    {post.assets.map((a) => (
                      <div
                        key={a.id}
                        className="flex flex-col gap-1 px-3 py-2 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            {a.state !== "done" && (
                              <>
                                {!readOnly &&
                                  !post.activeJobId &&
                                  canDownloadAsset(a) && (
                                    <Checkbox
                                      aria-label={`选择附件 ${a.order + 1}`}
                                      checked={selected.includes(a.id)}
                                      onCheckedChange={(v) => {
                                        const ids = a.pairId
                                          ? (post.assets
                                              ?.filter(
                                                (other) =>
                                                  other.pairId === a.pairId &&
                                                  canDownloadAsset(other)
                                              )
                                              .map((other) => other.id) ?? [
                                              a.id,
                                            ])
                                          : [a.id]
                                        setChosen(
                                          v
                                            ? Array.from(
                                                new Set([...selected, ...ids])
                                              )
                                            : selected.filter(
                                                (id) => !ids.includes(id)
                                              )
                                        )
                                      }}
                                    />
                                  )}
                                <MediaThumbnail
                                  post={post}
                                  assetId={a.id}
                                  manual
                                  favoriteAccount={favoriteAccount}
                                />
                              </>
                            )}
                            {!!a.duration && (
                              <span className="shrink-0">
                                {Math.round(a.duration)} 秒
                              </span>
                            )}
                            {post.rootId?.startsWith("lib_") &&
                              a.state === "done" && (
                                <button
                                  className="shrink-0"
                                  title="在媒体库预览附件"
                                  onClick={() => onOpenMedia(post, a.id)}
                                >
                                  <MediaThumbnail post={post} assetId={a.id} />
                                </button>
                              )}
                            <span className="font-mono text-muted-foreground">
                              #{a.order + 1}
                            </span>
                            <Badge variant="outline">{a.kind}</Badge>
                            {a.pairId && (
                              <Badge variant="secondary">
                                实况·{a.role === "motion" ? "动" : "静"}
                              </Badge>
                            )}
                            <span className="truncate font-mono text-foreground">
                              {a.filename || a.assetKey}
                            </span>
                          </div>
                          <Badge
                            variant={
                              a.state === "done"
                                ? "secondary"
                                : a.state === "failed"
                                  ? "destructive"
                                  : "outline"
                            }
                          >
                            {STATE_LABEL[a.state] || a.state}
                          </Badge>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                          <span className="tabular-nums">
                            {a.actualBytes ? formatBytes(a.actualBytes) : null}
                          </span>
                          {a.sha256 && (
                            <span className="font-mono">
                              {a.sha256.slice(0, 12)}
                            </span>
                          )}
                        </div>
                        {a.error && a.state !== "supporter_only" && (
                          <p className="text-[11px] break-all text-destructive">
                            {a.error}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}

export function UnsubscribeAlertDialog({
  target,
  impact,
  onOpenChange,
  onConfirm,
}: {
  impact?: React.ReactNode
  target: Subscription | null
  onOpenChange: (open: boolean) => void
  onConfirm: (sub: Subscription) => void
}) {
  return (
    <AlertDialog open={Boolean(target)} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            确认退订「{target?.source?.name || target?.source?.remoteUid}」？
          </AlertDialogTitle>
          <AlertDialogDescription>
            退订后停止未来同步任务，已记录的作品和本地归档文件会完整保留。
          </AlertDialogDescription>
        </AlertDialogHeader>
        {impact}
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              if (target) onConfirm(target)
            }}
          >
            退订
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function MediaThumbnail({
  post,
  assetId,
  manual,
  favoriteAccount,
}: {
  post: Post
  assetId: string
  manual?: boolean
  favoriteAccount?: string
}) {
  const [show, setShow] = useState(!manual)
  const [failed, setFailed] = useState("")
  const src =
    `/api/social/v1/posts/${post.id}/thumbnail/${assetId}?v=${post.manifestRevision}` +
    (favoriteAccount
      ? `&favoriteAccount=${encodeURIComponent(favoriteAccount)}`
      : "")
  if (manual && (!show || failed === src))
    return (
      <Button
        size="xs"
        variant="outline"
        onClick={() => {
          setShow(true)
          setFailed("")
        }}
      >
        {failed === src ? "重试预览" : "预览"}
      </Button>
    )
  if (failed === src)
    return <span className="text-xs text-muted-foreground">暂无预览</span>
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      loading="lazy"
      src={src}
      alt="附件预览"
      onError={() => setFailed(src)}
      className="size-14 shrink-0 rounded-md bg-muted object-cover"
    />
  )
}
