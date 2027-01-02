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
  pages: number
  downloadMinutes: number
  downloadSeconds: number
  favoritePages: number
  posts: number
  assets: number
  daily: number
  minutes: number
  seconds: number
}
type Budget = Limits & {
  usage: {
    pages: number
    favoritePages: number
    today: number
    posts: number
    assets: number
  }
}

const collection = [
  ["minutes", "采集周期（分钟）", 1440],
  ["seconds", "请求间隔（秒）", 120],
  ["pages", "每批作品列表页数", 20],
  ["favoritePages", "每批收藏页数", 20],
] as const

const downloads = [
  ["downloadMinutes", "下载周期（分钟）", 1440],
  ["downloadSeconds", "文件间隔（秒）", 120],
  ["posts", "每批下载作品上限", 100],
  ["assets", "每批附件上限", 300],
  ["daily", "每日附件上限", 2000],
] as const

const fields = [...collection, ...downloads]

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
  const [recordOnly, setRecordOnly] = useState(true)
  const [single, setSingle] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [generation, setGeneration] = useState(0)
  useEffect(() => {
    let active = true
    api<Budget>(path)
      .then((data) => {
        if (!active) return
        setBudget(data)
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
        ? {
            from: form.get("from"),
            to: form.get("to"),
            singleBatch: single,
            recordOnly,
          }
        : Object.fromEntries(
            fields
              .filter(([key]) => form.has(key))
              .map(([key]) => [key, Number(form.get(key))])
          )
      await api(sub ? `/v1/subscriptions/${sub.id}/backfill` : path, {
        method: "POST",
        headers: sub && recordOnly
          ? { "X-Social-Require": "recordOnlyBackfill" }
          : undefined,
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
          <DialogTitle>{sub ? "补采历史" : "采集与下载"}</DialogTitle>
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
                <label className="grid gap-1.5 text-sm">
                  补采方式
                  <select
                    className="h-8 min-w-0 rounded-lg border bg-background px-2 text-xs"
                    value={recordOnly ? "list" : "save"}
                    onChange={(e) => setRecordOnly(e.target.value === "list")}
                  >
                    <option value="list">只记录作品列表</option>
                    <option value="save" disabled={!sub.rootId}>
                      {sub.rootId
                        ? "记录并下载到订阅目录"
                        : "下载需先设置订阅目录"}
                    </option>
                  </select>
                </label>
                <div className="grid gap-3 sm:grid-cols-2">
                  {(["from", "to"] as const).map((key) => (
                    <label className="grid min-w-0 gap-1.5 text-xs" key={key}>
                      {key === "from" ? "开始日期" : "结束日期"}
                      <Input type="date" name={key} className="min-w-0" />
                    </label>
                  ))}
                </div>
                <p className="text-xs leading-5 text-muted-foreground">
                  日期含首尾两天。留空将分批向前查找全部可见作品。日常更新保持不变。
                </p>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={single}
                    onCheckedChange={(v) => setSingle(v === true)}
                  />
                  {recordOnly
                    ? "采集额度用完后暂停"
                    : "采集和下载各自在额度用完后暂停"}
                </label>
                <p className="text-xs text-muted-foreground">
                  每 {budget.minutes} 分钟采集 {budget.pages ?? 2} 页作品列表。
                  {!recordOnly && (
                    <>
                      每 {budget.downloadMinutes ?? budget.minutes} 分钟最多下载{" "}
                      {budget.posts} 篇、{budget.assets}{" "}
                      个附件。暂停补采不会停止已入队的下载。
                    </>
                  )}
                </p>
              </>
            ) : (
              <>
                {!budget.downloadMinutes && (
                  <p className="text-xs text-muted-foreground">
                    当前后台共用采集和下载周期，更新 Social 后可单独设置。
                  </p>
                )}
                {(
                  [
                    ["列表采集", collection],
                    ["文件下载", downloads],
                  ] as const
                ).map(([title, group]) => (
                  <fieldset key={title} className="min-w-0">
                    <legend className="mb-2 text-sm font-medium">
                      {title}
                    </legend>
                    <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2">
                      {group.map(([key, label, max]) =>
                        budget[key] == null ? null : (
                          <label
                            key={key}
                            className="grid min-w-0 gap-1.5 text-xs"
                          >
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
                        )
                      )}
                    </div>
                  </fieldset>
                ))}
              </>
            )}
            <div className="rounded-lg bg-muted/50 p-3 text-xs leading-5 text-muted-foreground">
              <p>
                本批采集 · 作品列表 {budget.usage.pages} / {budget.pages ?? 2}{" "}
                页， 收藏 {budget.usage.favoritePages} / {budget.favoritePages}{" "}
                页
              </p>
              <p>
                本批下载 · {budget.usage.posts} / {budget.posts} 篇，
                {budget.usage.assets} / {budget.assets} 个附件
              </p>
              <p>
                今日下载额度 · {budget.usage.today} / {budget.daily} 个附件
              </p>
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
                {busy ? "正在提交…" : sub ? "开始补采" : "保存设置"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
