"use client"

import { useRef, useState } from "react"
import { History, Plus, Trash2, RotateCcw } from "lucide-react"
import { Button } from "@/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/ui/dialog"
import { Textarea } from "@/ui/textarea"
import {
  newRequestKey,
  v2Api,
  v2Message,
  versionLabel,
  type V2VersionItem,
} from "./v2-api"

export type VersionPage = {
  items: V2VersionItem[]
  complete: boolean
  nextCursor: number | null
}

export async function loadVersions(
  draftId: string,
  deleted = false,
  pins: (string | undefined)[] = [],
  signal?: AbortSignal,
  limit = 50
) {
  const items: V2VersionItem[] = []
  let cursor: number | undefined
  while (true) {
    const page = await v2Api.listVersions(draftId, cursor, signal, deleted)
    if (cursor === undefined && page.workingCopy) items.push(page.workingCopy)
    items.push(...page.items)
    const { complete, nextCursor } = page
    if (
      complete ||
      (items.length >= limit &&
        pins.every((id) => !id || items.some((item) => item.id === id)))
    )
      return { items, complete, nextCursor }
    if (nextCursor === null || nextCursor === cursor)
      throw new Error("版本分页游标无效，请刷新后重试。")
    cursor = nextCursor
  }
}

type Props = {
  onVersions: (page: VersionPage) => void
  draftId: string
  current: { versionId: string; sequence: number; revision: string }
  historyPage: VersionPage
  disabled: boolean
  archived: boolean
  onView: (id: string) => void
  onCompare: (left: string, right: string) => void
  onChange: (message: string, removed?: string) => void
}

export function VersionManager({
  onVersions,
  draftId,
  current,
  historyPage,
  disabled,
  archived,
  onView,
  onCompare,
  onChange,
}: Props) {
  const [restored, setRestored] = useState<V2VersionItem | null>(null)
  const [open, setOpen] = useState(false)
  const [baseRevision, setBaseRevision] = useState(current.revision)
  const [trash, setTrash] = useState<VersionPage | null>(null)
  const [summary, setSummary] = useState("")
  const [confirm, setConfirm] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const pending = useRef<{ signature: string; key: string } | null>(null)
  const versions = historyPage.items
  const working = versions.find((item) => item.sequence === 0)
  const history = versions.filter((item) => item.sequence > 0)
  const items = trash?.items ?? history
  const { complete, nextCursor } = trash ?? historyPage
  const locked = disabled || busy
  const stale =
    working?.artifactId !== baseRevision || current.revision !== baseRevision

  function toggle(next: boolean) {
    if (busy) return
    if (next) setBaseRevision(current.revision)
    setRestored(null)
    setOpen(next)
    setConfirm(null)
    setTrash(null)
    setError("")
  }

  async function run(action: () => Promise<void>) {
    if (locked) return
    setBusy(true)
    setError("")
    try {
      await action()
    } catch (reason) {
      setError(v2Message(reason))
    } finally {
      setBusy(false)
    }
  }

  function mutate(item?: V2VersionItem) {
    const deleting = trash === null
    const text = summary.trim()
    const signature = JSON.stringify(
      item ? [item.id, deleting] : [baseRevision, text]
    )
    if (pending.current?.signature !== signature)
      pending.current = { signature, key: newRequestKey() }
    const requestKey = pending.current.key
    void run(async () => {
      const result = item
        ? await v2Api.setVersionDeleted({
            draftId,
            versionId: item.id,
            deleted: deleting,
            requestKey,
          })
        : await v2Api.saveDocument({
            draftId,
            baseRevision,
            snapshot: true,
            ...(text ? { summary: text } : {}),
            requestKey,
          })
      pending.current = null
      if (item && !deleting) {
        setRestored(item)
        setTrash((old) =>
          old ? { ...old, items: old.items.filter((v) => v.id !== item.id) } : null
        )
      } else setOpen(false)
      if (!item) setSummary("")
      onChange(
        (item ? (deleting ? "已移入回收站 " : "已恢复 ") : "已创建 ") +
          versionLabel(result.sequence),
        item && deleting ? item.id : undefined
      )
    })
  }

  function view(id: string) {
    toggle(false)
    onView(id)
  }

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        disabled={disabled}
        onClick={() => toggle(true)}
        title="版本管理"
        aria-label={"版本管理，当前为" + versionLabel(current.sequence)}
      >
        <History />
        {versionLabel(current.sequence)}
      </Button>
      <Dialog open={open} onOpenChange={toggle}>
        <DialogContent
          className="flex max-h-[85dvh] min-w-0 flex-col overflow-y-auto sm:max-w-xl"
          showCloseButton={!busy}
        >
          <DialogHeader>
            <DialogTitle>版本管理</DialogTitle>
          </DialogHeader>
          {working && (
            <section className="grid gap-2 rounded-lg bg-muted/50 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">工作稿</span>
                {current.sequence !== 0 && (
                  <Button
                    disabled={locked}
                    variant="outline"
                    size="xs"
                    onClick={() => view(working.id)}
                  >
                    返回工作稿
                  </Button>
                )}
              </div>
              {!archived && current.sequence === 0 && !trash && (
                <div className="flex flex-wrap items-end gap-2">
                  <Textarea
                    className="max-h-32 min-h-10 min-w-36 flex-1"
                    value={summary}
                    disabled={locked}
                    maxLength={2000}
                    aria-label="版本说明"
                    placeholder="版本说明（可选）"
                    onChange={(e) => setSummary(e.target.value)}
                  />
                  <Button
                    size="sm"
                    disabled={locked || stale}
                    onClick={() => mutate()}
                  >
                    <Plus />
                    创建版本
                  </Button>
                </div>
              )}
              {stale && !trash && current.sequence === 0 && (
                <p role="status" className="text-xs text-muted-foreground">
                  工作稿已更新，请核对正文后重新打开版本管理。
                </p>
              )}
            </section>
          )}
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-medium">{trash ? "回收站" : "历史版本"}</h3>
            <Button
              variant="ghost"
              size="sm"
              disabled={locked}
              onClick={() => {
                setConfirm(null)
                setError("")
                if (trash) setTrash(null)
                else
                  void run(async () =>
                    setTrash(await loadVersions(draftId, true))
                  )
              }}
            >
              {trash ? "返回历史版本" : "回收站"}
            </Button>
          </div>
          {restored && (
            <Button
              variant="outline"
              disabled={locked}
              onClick={() => view(restored.id)}
            >
              查看已恢复的 {versionLabel(restored.sequence)} 和讨论
            </Button>
          )}
          {error && (
            <p role="alert" className="wrap-anywhere text-destructive">
              {error}
            </p>
          )}
          {busy && (
            <div role="status" className="text-xs text-muted-foreground">
              处理中…
            </div>
          )}
          <div className="min-h-24 divide-y overflow-y-auto">
            {!items.length && !busy && (
              <p className="py-8 text-center text-muted-foreground">
                {trash ? "回收站为空" : "尚未创建历史版本"}
              </p>
            )}
            {items.map((item) => {
              const label = versionLabel(item.sequence)
              const selected = current.versionId === item.id
              return (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center gap-2 py-3"
                >
                  <div className="min-w-36 flex-1">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <strong>{label}</strong>
                      <time className="text-xs text-muted-foreground">
                        {new Date(
                          trash
                            ? (item.deletedAt ?? item.createdAt)
                            : item.createdAt
                        ).toLocaleString("zh-CN")}
                        {trash && " 删除"}
                      </time>
                    </div>
                    {item.summary?.trim() && (
                      <p className="mt-1 wrap-anywhere whitespace-pre-wrap">
                        {item.summary.trim()}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {trash ? (
                      <Button
                        disabled={locked || archived}
                        size="xs"
                        variant="outline"
                        onClick={() => mutate(item)}
                      >
                        <RotateCcw />
                        恢复
                      </Button>
                    ) : (
                      <>
                        {selected ? (
                          <span className="px-2 text-xs text-muted-foreground">
                            查看中
                          </span>
                        ) : (
                          <Button
                            disabled={locked}
                            size="xs"
                            variant="ghost"
                            onClick={() => view(item.id)}
                          >
                            查看
                          </Button>
                        )}
                        {working && (
                          <Button
                            disabled={locked}
                            size="xs"
                            variant="ghost"
                            onClick={() => {
                              toggle(false)
                              onCompare(
                                item.id,
                                selected ? working.id : current.versionId
                              )
                            }}
                          >
                            对比
                            {selected
                              ? "工作稿"
                              : versionLabel(current.sequence)}
                          </Button>
                        )}
                        {!archived && (
                          <Button
                            disabled={locked}
                            size="icon-xs"
                            variant="ghost"
                            aria-label={"删除 " + label}
                            onClick={() => setConfirm(item.id)}
                          >
                            <Trash2 />
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                  {confirm === item.id && (
                    <div className="flex w-full flex-wrap items-center gap-2 text-xs">
                      <span className="mr-auto">
                        将 {label} 和关联评论移入回收站？
                      </span>
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={locked}
                        onClick={() => setConfirm(null)}
                      >
                        取消
                      </Button>
                      <Button
                        size="xs"
                        variant="destructive"
                        disabled={locked}
                        onClick={() => mutate(item)}
                      >
                        确认删除
                      </Button>
                    </div>
                  )}
                </div>
              )
            })}
            {!complete && nextCursor !== null && (
              <Button
                variant="outline"
                size="sm"
                disabled={locked}
                onClick={() =>
                  void run(async () => {
                    const page = await v2Api.listVersions(
                      draftId,
                      nextCursor,
                      undefined,
                      !!trash
                    )
                    const next = {
                      items: [...(trash ?? historyPage).items, ...page.items],
                      complete: page.complete,
                      nextCursor: page.nextCursor,
                    }
                    if (trash) setTrash(next)
                    else onVersions(next)
                  })
                }
              >
                加载更早版本
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
