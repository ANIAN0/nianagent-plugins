import { useRef, useState } from "react"
import { Checkbox } from "@/ui/checkbox"
import { Button } from "@/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/ui/dialog"
import { notifyToast } from "@/workbench/plugin-client"
import { api, PLATFORM_LABEL, type Account, type Root } from "./types"

type Item = { postId: string; assetIds?: string[] }
type Option = {
  postId: string
  name: string
  status: "ready" | "missing" | "saved" | "restricted" | "blocked" | "active"
  count: number
  rootId?: string
  bound: boolean
  restricted: number
  reason?: string
  differentRoot?: boolean
  loginAccount?: string
  manualSubscription?: string
  favorites?: string[]
  proof?: string
}
type Review = {
  items: Item[]
  rootId: string
  options: Option[]
  owner?: string
  alternatives: string[]
}

function manualKey(plan: Review) {
  const fresh = plan.options.filter((o) => !o.bound)
  const sub = fresh[0]?.manualSubscription
  return sub && fresh.every((o) => o.manualSubscription === sub)
    ? "social.manualRoot." + sub
    : ""
}

export function useDownloadSelection({
  accounts,
  roots,
  favoriteAccount,
  defaultRoot,
  onRoots,
  onAccount,
  onAccepted,
}: {
  accounts: Account[]
  roots: Root[]
  favoriteAccount?: string
  defaultRoot?: string
  onRoots: () => void
  onAccount: (account: Account) => void
  onAccepted: (items: Item[], rootId: string) => void
}) {
  const endpoint = (favoriteAccount?: string) =>
    favoriteAccount
      ? "/v1/accounts/" + favoriteAccount + "/favorites/download"
      : "/v1/posts/download"
  const [review, setReview] = useState<Review>()
  const [issue, setIssue] = useState("")
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const [remember, setRemember] = useState(false)

  async function submit(plan: Review, saveDefault = false) {
    const ready = new Map(
      plan.options
        .filter((v) => v.status === "ready")
        .map((v) => [v.postId, v.proof] as const)
    )
    const items = plan.items
      .filter((i) => ready.has(i.postId))
      .map((i) => ({ ...i, proof: ready.get(i.postId) }))
    if (!items.length || items.some((i) => !i.proof))
      throw new Error("请重新核对下载范围")
    await api(endpoint(plan.owner), {
      method: "POST",
      body: JSON.stringify({ items, rootId: plan.rootId }),
    })
    setReview(undefined)
    const key = manualKey(plan)
    if (saveDefault && key && plan.rootId) {
      try {
        localStorage.setItem(key, plan.rootId)
      } catch {
        notifyToast("下载已提交，无法记住目录", { tone: "error" })
      }
    }
    onAccepted(items, saveDefault && favoriteAccount ? plan.rootId : "")
    notifyToast("已加入下载队列 · " + items.length + " 篇")
  }

  async function process(
    items: Item[],
    rootId: string,
    confirmed?: Review,
    quick = false,
    owner = favoriteAccount
  ) {
    if (lock.current) return
    if (!confirmed) setRemember(false)
    lock.current = true
    setBusy(true)
    setIssue("")
    const next: Review = {
      items,
      rootId,
      options: [],
      owner,
      alternatives: owner ? (review?.alternatives ?? []) : [],
    }
    try {
      if (confirmed) {
        await submit(confirmed, remember)
        return
      }
      if (!quick) setReview({ ...next })
      const preview = async () => {
        const data = await api<{ items: Option[] }>(
          endpoint(owner) + "/preview",
          {
            method: "POST",
            body: JSON.stringify({ items, rootId: next.rootId }),
          }
        )
        next.options = data.items
      }
      await preview()
      const key = manualKey(next)
      if (!review && key && !rootId) {
        let saved = ""
        try {
          saved = localStorage.getItem(key) || ""
        } catch {}
        if (saved && roots.some((r) => r.id === saved)) {
          next.rootId = saved
          await preview()
        }
      }
      if (!owner)
        next.alternatives = Array.from(
          new Set(next.options.flatMap((o) => o.favorites ?? []))
        )
      const only = next.options[0]
      if (
        quick &&
        items.length === 1 &&
        only?.status === "ready" &&
        !only.restricted &&
        !only.differentRoot
      )
        await submit(next)
      else setReview(next)
    } catch (e) {
      setIssue(e instanceof Error ? e.message : "无法核对下载范围")
      setReview(confirmed ?? next)
    } finally {
      setBusy(false)
      lock.current = false
    }
  }

  const login = accounts.filter((a) =>
    review?.options.some((o) => o.loginAccount === a.id)
  )
  const ready = review?.options.filter((o) => o.status === "ready") ?? []
  return {
    busy,
    download: (items: Item[], quick = true) =>
      void process(items, defaultRoot ?? "", undefined, quick),
    dialog: (
      <Dialog
        open={!!review}
        onOpenChange={(open) => {
          if (!open && !busy) setReview(undefined)
        }}
      >
        {review && (
          <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-xl">
            <DialogHeader>
              <DialogTitle>下载 {review.items.length} 篇作品</DialogTitle>
              <DialogDescription>
                本次目录仅用于新归档，已有文件沿用原目录。订阅规则保持不变。
              </DialogDescription>
            </DialogHeader>
            {!favoriteAccount && !!review.alternatives.length && (
              <select
                aria-label="下载账号"
                value={review.owner ?? ""}
                disabled={busy}
                className="h-8 min-w-0 rounded-lg border bg-background px-2 text-xs"
                onChange={(e) =>
                  void process(
                    review.items,
                    review.rootId,
                    undefined,
                    false,
                    e.target.value || undefined
                  )
                }
              >
                <option value="">按订阅账号下载</option>
                {accounts
                  .filter((a) => review.alternatives.includes(a.id))
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      从收藏下载 · {PLATFORM_LABEL[a.platform]} ·{" "}
                      {a.displayName || a.loginUid}
                    </option>
                  ))}
              </select>
            )}
            {(!review.options.length ||
              review.options.some((o) => !o.bound)) && (
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <select
                  aria-label="本次保存位置"
                  disabled={busy}
                  value={review.rootId}
                  className="h-8 min-w-0 flex-1 rounded-lg border bg-background px-2 text-xs"
                  onChange={(e) =>
                    void process(
                      review.items,
                      e.target.value,
                      undefined,
                      false,
                      review.owner
                    )
                  }
                >
                  <option value="">
                    {review.owner ? "选择本次保存位置" : "沿用各订阅目录"}
                  </option>
                  {roots.map((r) => (
                    <option
                      key={r.id}
                      value={r.id}
                      disabled={r.state !== "online"}
                    >
                      {r.path}
                      {r.state !== "online"
                        ? "（不可用）"
                        : r.id.startsWith("lib_")
                          ? "（媒体库）"
                          : "（普通目录）"}
                    </option>
                  ))}
                </select>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={onRoots}
                >
                  管理目录
                </Button>
              </div>
            )}
            {review.rootId &&
              (favoriteAccount || manualKey(review)) &&
              ready.some((o) => !o.bound) && (
                <label className="flex items-center gap-2 text-xs">
                  <Checkbox
                    checked={remember}
                    disabled={busy}
                    onCheckedChange={(v) => setRemember(v === true)}
                  />
                  {favoriteAccount
                    ? "记为此收藏账号的默认位置"
                    : "记为此订阅的手动保存位置"}
                </label>
              )}
            <div className="max-h-[44dvh] divide-y overflow-y-auto text-xs">
              {review.options.map((o) => (
                <div key={o.postId} className="space-y-1 py-2 break-all">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span>{o.name}</span>
                    <span
                      className={
                        o.status === "ready"
                          ? "text-primary"
                          : "text-muted-foreground"
                      }
                    >
                      {o.reason || "下载 " + o.count + " 项"}
                      {o.restricted > 0 &&
                        o.status === "ready" &&
                        " · 跳过受限 " + o.restricted + " 项"}
                    </span>
                  </div>
                  {o.rootId && (
                    <p className="text-muted-foreground">
                      {o.bound ? "原目录" : "新归档"} ·{" "}
                      {roots.find((r) => r.id === o.rootId)?.path || o.rootId}
                    </p>
                  )}
                </div>
              ))}
            </div>
            {login.map((a) => (
              <Button
                className="max-w-full"
                key={a.id}
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => onAccount(a)}
              >
                重新登录{" "}
                <span className="truncate">{a.displayName || a.loginUid}</span>
              </Button>
            ))}
            {issue && (
              <p role="alert" className="text-sm break-words text-destructive">
                {issue}
              </p>
            )}
            <DialogFooter>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setReview(undefined)}
              >
                返回选择
              </Button>
              {(issue ||
                review.options.some(
                  (o) => o.status === "blocked" || o.status === "active"
                )) && (
                <Button
                  disabled={busy}
                  onClick={() =>
                    void process(
                      review.items,
                      review.rootId,
                      undefined,
                      false,
                      review.owner
                    )
                  }
                >
                  重新核对
                </Button>
              )}
              {!issue && (
                <Button
                  disabled={busy || !ready.length}
                  onClick={() =>
                    void process(review.items, review.rootId, review)
                  }
                >
                  {busy ? "处理中…" : "下载可执行的 " + ready.length + " 篇"}
                </Button>
              )}
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    ),
  }
}
