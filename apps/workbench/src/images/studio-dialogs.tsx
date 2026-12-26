"use client"

import { Check, History, Images, Plus } from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Dialog, DialogContent, DialogTitle } from "@/ui/dialog"
import { isVideo, Picture } from "./controls"
import { statusOf } from "./creation"
import { group } from "./reference-model"
import {
  available,
  caption,
  labels,
  type Item,
  type Kind,
  type Photo,
} from "./model"
import { belongsTo } from "./studio-apply"

export const studioStatusTone: Record<string, string> = {
  待执行: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
  已导出: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  待选片: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  已完成: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  失败: "bg-destructive/15 text-destructive",
}

export const studioQueueTabs = ["全部", "待执行", "待选片", "已完成"] as const
export type StudioQueueTab = (typeof studioQueueTabs)[number]

function outputSummary(outputs: Photo[]) {
  if (!outputs.length) return ""
  const videos = outputs.filter(isVideo).length
  if (videos === outputs.length) return ` · ${videos}视频`
  if (videos > 0) return ` · ${outputs.length}项`
  return ` · ${outputs.length}图`
}

export function RunSwitcherDialog({
  open,
  onOpenChange,
  allRunsCount,
  filteredRuns,
  activeRunId,
  queueQuery,
  setQueueQuery,
  queueTab,
  setQueueTab,
  queueCounts,
  onSelectRun,
  onOpenRecords,
  onStartNew,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  allRunsCount: number
  filteredRuns: Item[]
  activeRunId: string
  queueQuery: string
  setQueueQuery: (value: string) => void
  queueTab: StudioQueueTab
  setQueueTab: (tab: StudioQueueTab) => void
  queueCounts: Record<StudioQueueTab, number>
  onSelectRun: (runId: string) => void
  onOpenRecords: () => void
  onStartNew: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent variant="reader" className="gap-3 p-5">
        <div className="flex items-center justify-between gap-2 pr-6">
          <DialogTitle>切换创作 ({allRunsCount})</DialogTitle>
          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                onOpenChange(false)
                onOpenRecords()
              }}
            >
              <History className="size-3.5" />
              生成记录页
            </Button>
            <Button
              size="xs"
              onClick={() => {
                onStartNew()
                onOpenChange(false)
              }}
            >
              <Plus className="size-3.5" />
              新建创作
            </Button>
          </div>
        </div>

        <Input
          value={queueQuery}
          onChange={(e) => setQueueQuery(e.target.value)}
          placeholder="搜索创作名称、角色或提示词"
          className="h-9 text-sm"
        />

        <div className="flex flex-wrap gap-1.5">
          {studioQueueTabs.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setQueueTab(tab)}
              className={
                "rounded-md px-2.5 py-1 text-xs font-medium transition-colors " +
                (queueTab === tab
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted/60 text-muted-foreground hover:bg-muted")
              }
            >
              {tab} {queueCounts[tab]}
            </button>
          ))}
        </div>

        <div className="grid max-h-[56vh] gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2">
          {filteredRuns.map((r) => {
            const st = statusOf(r)
            const thumb = r.outputs[0] || r.photos[0]
            const selected = activeRunId === r.id
            return (
              <button
                key={r.id}
                type="button"
                onClick={() => onSelectRun(r.id)}
                className={
                  "flex min-w-0 items-center gap-2.5 rounded-lg border p-2 text-left transition-colors " +
                  (selected
                    ? "border-primary bg-primary/5"
                    : "bg-card hover:border-primary/40 hover:bg-accent/40")
                }
              >
                <span className="size-12 shrink-0 overflow-hidden rounded-md bg-muted">
                  {thumb ? (
                    <Picture photo={thumb} className="h-full w-full object-cover" />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center text-muted-foreground">
                      <Images className="size-4" />
                    </span>
                  )}
                </span>
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="truncate text-xs font-medium">{r.name}</span>
                  <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span
                      className={
                        "shrink-0 rounded px-1.5 py-0.5 text-[10px] " +
                        (studioStatusTone[st] || "bg-muted")
                      }
                    >
                      {st}
                    </span>
                    <span className="truncate">
                      {r.fields.characterName || "无角色"}
                      {outputSummary(r.outputs)}
                    </span>
                  </span>
                </span>
              </button>
            )
          })}
          {!filteredRuns.length && (
            <p className="col-span-full py-8 text-center text-xs text-muted-foreground">
              {queueQuery ? "没有匹配的创作记录" : "暂无创作记录"}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function CharacterPhotosPickerDialog({
  open,
  onOpenChange,
  character,
  photos,
  filter,
  setFilter,
  onTogglePhoto,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  character?: Item
  photos: Photo[]
  filter: string
  setFilter: (value: string) => void
  onTogglePhoto: (photo: Photo, active: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent variant="reader" className="gap-3 p-5">
        <DialogTitle>
          {character?.name} · 勾选参与本次创作的实拍/设定图
        </DialogTitle>
        <Input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="按角度、表情、造型或文件名筛选"
        />
        <div className="grid max-h-[55vh] grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-5">
          {character?.photos
            .filter(
              (p) =>
                available(p) &&
                (!filter.trim() || caption(p).includes(filter.trim()))
            )
            .map((p, idx) => {
              const active = photos.some(
                (v) => v.src === p.src && belongsTo(v, character)
              )
              return (
                <button
                  key={p.src + idx}
                  type="button"
                  title={caption(p)}
                  onClick={() => onTogglePhoto(p, active)}
                  className="relative aspect-square overflow-hidden rounded-lg border"
                >
                  <Picture photo={p} className="h-full w-full object-cover" />
                  {active && (
                    <Check className="absolute top-1.5 right-1.5 size-5 rounded-full bg-primary p-1 text-white" />
                  )}
                  <span className="absolute inset-x-0 bottom-0 truncate bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                    {p.detail || p.role}
                  </span>
                </button>
              )
            })}
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function ResourcePickerDialog({
  picker,
  pickerQuery,
  setPickerQuery,
  pickerChoices,
  onClose,
  onApplySource,
  onCreate,
}: {
  picker: Kind | null
  pickerQuery: string
  setPickerQuery: (value: string) => void
  pickerChoices: Item[]
  onClose: () => void
  onApplySource: (item: Item) => void
  onCreate: (kind: Kind) => void
}) {
  return (
    <Dialog
      open={!!picker}
      onOpenChange={(v) => {
        if (!v) onClose()
      }}
    >
      <DialogContent variant="reader" className="gap-4 p-5">
        <DialogTitle>选择{picker && labels[picker]}</DialogTitle>
        <Input
          value={pickerQuery}
          onChange={(e) => setPickerQuery(e.target.value)}
          placeholder="搜索名称、标签或内容"
        />
        <div className="grid max-h-[55vh] min-h-24 gap-2 overflow-auto sm:grid-cols-2">
          {pickerChoices.map((i) => (
            <button
              key={i.id}
              type="button"
              onClick={() => onApplySource(i)}
              className="flex min-w-0 items-center gap-3 rounded-lg border p-3 text-left hover:bg-accent"
            >
              {i.photos[0] && (
                <span className="size-16 shrink-0 overflow-hidden rounded-lg">
                  <Picture photo={i.photos[0]} className="object-cover" />
                </span>
              )}
              <span className="grid min-w-0 gap-1">
                <strong className="truncate">{i.name}</strong>
                <span className="line-clamp-2 text-xs text-muted-foreground">
                  {i.fields.prompt ||
                    i.fields.model ||
                    i.fields.tags ||
                    (group(i) ? "组合 · " : "") + i.photos.length + " 张图片"}
                </span>
              </span>
            </button>
          ))}
        </div>
        {!pickerChoices.length && (
          <p className="text-sm text-muted-foreground">
            {pickerQuery ? "没有匹配结果" : "还没有可选内容"}
          </p>
        )}
        {picker && picker !== "recipe" && (
          <Button
            onClick={() => {
              onCreate(picker)
              onClose()
            }}
          >
            新建{labels[picker]}
          </Button>
        )}
      </DialogContent>
    </Dialog>
  )
}
