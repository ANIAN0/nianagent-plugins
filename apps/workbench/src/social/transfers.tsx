"use client"

import { useEffect, useState } from "react"
import { Button } from "@/ui/button"
import { Checkbox } from "@/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import { Input } from "@/ui/input"
import { api, PLATFORM_LABEL, type Account, type Subscription } from "./types"

type Target = { account: Account } | { subscription: Subscription }
type Limits = {
  favoritePages: number
  posts: number
  assets: number
  daily: number
  minutes: number
  seconds: number
}
type Budget = Limits & {
  usage: { favoritePages: number; today: number; posts: number; assets: number }
}

const fields = [
  ["posts", "每批作品上限", 100],
  ["assets", "每批附件上限", 300],
  ["daily", "每日附件上限", 2000],
  ["favoritePages", "每批收藏页数", 20],
  ["minutes", "批次周期（分钟）", 1440],
  ["seconds", "请求间隔（秒）", 120],
] as const

export function TransferDialog({
  target,
  close,
  saved,
}: {
  target: Target
  close: () => void
  saved: (history: boolean) => void
}) {
  const sub = "subscription" in target ? target.subscription : undefined
  const account = "account" in target ? target.account : undefined
  const id = sub?.accountId ?? account?.id
  const path = `/v1/accounts/${id}/limits`
  const [budget, setBudget] = useState<Budget>()
  const [single, setSingle] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [generation, setGeneration] = useState(0)
  useEffect(() => {
    let active = true
    api<Budget>(path)
      .then((data) => {
        if (active) setBudget(data)
      })
      .catch((e) => {
        if (active) setError(e.message)
      })
    return () => {
      active = false
    }
  }, [path, generation])

  const save = async (form: FormData) => {
    if (!budget || busy) return
    setBusy(true)
    setError("")
    try {
      const body = sub
        ? { from: form.get("from"), to: form.get("to"), singleBatch: single }
        : Object.fromEntries(
            fields.map(([key]) => [key, Number(form.get(key))])
          )
      await api(sub ? `/v1/subscriptions/${sub.id}/backfill` : path, {
        method: "POST",
        body: JSON.stringify(body),
      })
      saved(Boolean(sub))
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{sub ? "补采历史" : "采集频率"}</DialogTitle>
          <DialogDescription className="break-all">
            {sub ? sub.source?.name : PLATFORM_LABEL[account?.platform ?? ""]}
            {" · "}
            {account?.displayName ||
              account?.loginUid ||
              sub?.accountName ||
              sub?.accountId}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-sm break-words text-destructive">
            {error}
          </p>
        )}
        {!budget ? (
          error ? (
            <Button
              onClick={() => {
                setError("")
                setGeneration(generation + 1)
              }}
            >
              重试
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">正在读取账号额度…</p>
          )
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault()
              void save(new FormData(e.currentTarget))
            }}
          >
            {sub ? (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  {(["from", "to"] as const).map((key) => (
                    <label className="grid min-w-0 gap-1.5 text-xs" key={key}>
                      {key === "from" ? "开始日期" : "结束日期"}
                      <Input type="date" name={key} className="min-w-0" />
                    </label>
                  ))}
                </div>
                <p className="text-xs leading-5 text-muted-foreground">
                  日期含首尾两天。留空将分批向前查找全部可见作品，跳过已归档文件。日常更新保持不变。
                </p>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={single}
                    onCheckedChange={(v) => setSingle(v === true)}
                  />
                  本批额度用完后暂停
                </label>
                <p className="text-xs text-muted-foreground">
                  每 {budget.minutes} 分钟最多 {budget.posts} 篇、
                  {budget.assets} 个附件，间隔 {budget.seconds} 秒。
                </p>
              </>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                {fields.map(([key, label, max]) => (
                  <label key={key} className="grid gap-1.5 text-xs">
                    {label}
                    <Input
                      name={key}
                      type="number"
                      required
                      min={1}
                      max={max}
                      defaultValue={String(budget[key])}
                    />
                  </label>
                ))}
              </div>
            )}
            <div className="rounded-lg bg-muted/50 p-3 text-xs leading-5 text-muted-foreground">
              今日已用 {budget.usage.today} / {budget.daily}{" "}
              个附件额度，本批已用 {budget.usage.posts} 篇、
              {budget.usage.assets} 个附件。
              同一账号共享请求间隔，每批最多读取两段作品列表。
              {!sub && (
                <>
                  本批收藏已读 {budget.usage.favoritePages} /{" "}
                  {budget.favoritePages} 页，单独计量。
                </>
              )}
            </div>
            <DialogFooter>
              <Button
                disabled={busy}
                type="button"
                variant="outline"
                onClick={close}
              >
                取消
              </Button>
              <Button disabled={busy} type="submit">
                {busy ? "正在提交…" : sub ? "开始补采" : "保存频率"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
