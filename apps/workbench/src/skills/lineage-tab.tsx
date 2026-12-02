"use client"

import { SkillLoading } from "./skill-loading"
import { useState } from "react"
import { SkillCheck } from "./skill-controls"
import { History } from "lucide-react"
import { SkillTimeline, SkillEvent } from "./skill-controls"
import { Badge } from "@/ui/badge"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/ui/select"
import type { BlockLineage, SkillDetail, VersionCompare } from "./api"

const diffStatusMeta: Record<
  VersionCompare["diffs"][number]["status"],
  {
    label: string
    variant: "default" | "secondary" | "destructive" | "outline"
  }
> = {
  added: { label: "新增", variant: "default" },
  removed: { label: "删除", variant: "destructive" },
  modified: { label: "修改", variant: "secondary" },
  moved: { label: "移动", variant: "outline" },
  modified_and_moved: { label: "修改并移动", variant: "secondary" },
  unchanged: { label: "未变更", variant: "outline" },
}

const actionLabel: Record<string, string> = {
  create_skill: "创建 Skill",
  update_skill: "更新元数据",
  add_block: "新增段落",
  update_block: "修改段落",
  delete_block: "删除段落",
  reorder_blocks: "调整顺序",
  upsert_asset: "更新附属文件",
  delete_asset: "删除附属文件",
  publish_version: "发布版本",
}

const formatTime = (iso?: string) => {
  if (!iso) return ""
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString("zh-CN", { hour12: false })
}

export function LineageTab({
  detail,
  fromVer,
  toVer,
  compareData,
  loading,
  lineage,
  onFromVerChange,
  onToVerChange,
  onOpenLineage,
}: {
  detail: SkillDetail
  fromVer: number
  toVer: number
  loading: boolean
  compareData: VersionCompare | null
  lineage: BlockLineage | null
  onFromVerChange: (v: number) => void
  onToVerChange: (v: number) => void
  onOpenLineage: (blockId: string) => void
}) {
  const [changesOnly, setChangesOnly] = useState(false)
  const visibleDiffs =
    compareData?.diffs.filter(
      (row) => !changesOnly || row.status !== "unchanged"
    ) ?? []
  return (
    <div className="sw-lineage sw-document-body">
      <section className="min-w-0 p-5">
        <h2 className="mb-4 text-xl font-semibold tracking-tight">版本对比</h2>
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3">
          <span className="text-sm font-medium">从</span>
          <Select
            value={String(fromVer)}
            onValueChange={(v) => onFromVerChange(Number(v))}
          >
            <SelectTrigger aria-label="起始版本" className="h-8 w-44 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="0">当前草稿</SelectItem>
              {detail.versions.map((v) => (
                <SelectItem key={v.id} value={String(v.versionNumber)}>
                  V{v.versionNumber} · {v.summary}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-xs text-muted-foreground">→</span>
          <Select
            value={String(toVer)}
            onValueChange={(v) => onToVerChange(Number(v))}
          >
            <SelectTrigger aria-label="目标版本" className="h-8 w-44 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="0">当前草稿</SelectItem>
              {detail.versions.map((v) => (
                <SelectItem key={v.id} value={String(v.versionNumber)}>
                  V{v.versionNumber} · {v.summary}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <label className="ml-auto inline-flex items-center gap-2 text-sm">
            <SkillCheck checked={changesOnly} onChange={setChangesOnly} />
            仅看变更
          </label>
        </div>

        {!compareData && loading && (
          <SkillLoading label="正在比较版本" shape="document" />
        )}
        {compareData && (
          <div className="grid min-w-0 gap-3">
            {visibleDiffs.length === 0 && (
              <p className="skill-empty">所选版本之间没有段落差异</p>
            )}
            {visibleDiffs.map((item) => {
              const targetBlk = item.to || item.from
              const meta = diffStatusMeta[item.status]
              return (
                <div
                  key={item.blockId}
                  data-change={item.status}
                  className="sw-diff relative rounded-xl border border-border bg-card p-4 transition-colors hover:border-primary/50"
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <Badge variant={meta.variant} className="h-5 text-[10px]">
                        {meta.label}
                      </Badge>
                      {targetBlk?.heading && (
                        <span className="truncate text-xs font-semibold text-foreground">
                          {targetBlk.heading}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      aria-label={`查看段落溯源：${targetBlk?.heading || item.blockId}`}
                      onClick={() => onOpenLineage(item.blockId)}
                      className="shrink-0 rounded-sm text-xs text-primary underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      查看溯源 →
                    </button>
                  </div>
                  {item.from &&
                    item.to &&
                    item.from.index !== item.to.index && (
                      <p className="sw-diff-position">
                        段落位置：第 {item.from.index + 1} 段 → 第{" "}
                        {item.to.index + 1} 段
                      </p>
                    )}
                  {item.from &&
                  item.to &&
                  (item.from.content !== item.to.content ||
                    item.from.heading !== item.to.heading) ? (
                    <div className="sw-comparison">
                      <figure>
                        <figcaption>
                          原版本 · {compareData.from.label}
                        </figcaption>
                        {item.from.heading !== item.to.heading && (
                          <strong>{item.from.heading || "无标题"}</strong>
                        )}
                        <pre>{item.from.content}</pre>
                      </figure>
                      <figure>
                        <figcaption>
                          目标版本 · {compareData.to.label}
                        </figcaption>
                        {item.from.heading !== item.to.heading && (
                          <strong>{item.to.heading || "无标题"}</strong>
                        )}
                        <pre>{item.to.content}</pre>
                      </figure>
                    </div>
                  ) : (
                    <pre className="min-w-0 font-mono text-xs wrap-anywhere whitespace-pre-wrap text-foreground/85">
                      {targetBlk?.content}
                    </pre>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* 右侧：段落生命周期时间轴 */}
      <aside className="flex w-full shrink-0 flex-col border-t border-border bg-card p-5">
        <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
          <History className="size-4 text-primary" />
          段落溯源时间轴
        </h3>
        {!lineage ? (
          <div className="sw-inline-empty">选择段落查看变更历史。</div>
        ) : (
          <div className="flex-1 overflow-y-auto pr-1">
            <div className="mb-3 rounded-lg border border-border bg-muted/50 p-3 text-xs">
              <div className="font-mono break-all text-muted-foreground">
                {lineage.blockId}
              </div>
              <div className="mt-1 text-foreground">
                加入于 {formatTime(lineage.createdAt)} · 共修改{" "}
                {lineage.editCount} 次{lineage.deleted ? " · 已删除" : ""}
              </div>
            </div>
            <SkillTimeline label="段落变更历史">
              {lineage.revisions.map((rev) => (
                <SkillEvent
                  key={rev.id}
                  time={rev.createdAt}
                  title={
                    <>
                      {actionLabel[rev.action] || rev.action}
                      <Badge variant="outline">
                        {rev.versionNumber > 0
                          ? "V" + rev.versionNumber
                          : "草稿"}
                      </Badge>
                    </>
                  }
                >
                  <p>{rev.reason}</p>
                  <span className="text-xs text-muted-foreground">
                    {rev.actor}
                  </span>
                </SkillEvent>
              ))}
            </SkillTimeline>
          </div>
        )}
      </aside>
    </div>
  )
}
