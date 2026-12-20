"use client"

import { Button } from "@/ui/button"
import { SkillLoading } from "./skill-loading"
import { useState } from "react"
import { History } from "lucide-react"
import { SkillCheck, SkillEvent, SkillTimeline } from "./skill-controls"
import { Badge } from "@/ui/badge"
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/ui/select"
import {
  api,
  type BlockLineage,
  type SkillDetail,
  type SkillRevision,
  type VersionCompare,
} from "./api"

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

function RevisionHistory({ skill }: { skill: SkillDetail["skill"] }) {
  const [rows, setRows] = useState<SkillRevision[]>([])
  const [offset, setOffset] = useState<number | null>(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function more() {
    if (offset === null || busy) return
    setBusy(true)
    try {
      const page = await api<{
        revision: string
        revisions: SkillRevision[]
        nextOffset: number | null
      }>(
        "/api/skills/" +
          encodeURIComponent(skill.id) +
          "/history?offset=" +
          offset
      )
      if (page.revision !== skill.revision)
        throw new Error("历史已变化，请等待同步后重试。")
      setRows((old) => [...old, ...page.revisions])
      setOffset(page.nextOffset)
      setError("")
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <details
      className="mb-4 min-w-0 text-sm"
      onToggle={(e) => {
        if (e.currentTarget.open && !rows.length) void more()
      }}
    >
      <summary className="cursor-pointer font-medium">全部修改记录</summary>
      {rows.map((row) => (
        <details
          className="my-2 rounded-lg border p-3 wrap-anywhere"
          key={row.id}
        >
          <summary className="cursor-pointer">
            {formatTime(row.createdAt)} ·{" "}
            {row.versionNumber ? "V" + row.versionNumber : "草稿"} ·{" "}
            {actionLabel[row.action] || row.action} · {row.actor} · {row.reason}
          </summary>
          {[row.beforeSnapshot, row.afterSnapshot].map(
            (value, i) =>
              value && (
                <pre
                  key={i}
                  className="mt-2 text-xs wrap-anywhere whitespace-pre-wrap"
                >
                  {i ? "修改后" : "修改前"} ·{" "}
                  {String(value.relPath ?? value.heading ?? "")}
                  {"\n"}
                  {String(value.content ?? JSON.stringify(value, null, 2))}
                </pre>
              )
          )}
        </details>
      ))}
      {error && <p role="alert">{error}</p>}
      {offset !== null && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void more()}
        >
          {busy ? "正在读取…" : error ? "重试" : "加载更多"}
        </Button>
      )}
    </details>
  )
}

export function LineageTab({
  detail,
  fromVer,
  toVer,
  compareData,
  loading,
  error,
  onRetry,
  lineage,
  tracking,
  lineageError,
  onFromVerChange,
  onToVerChange,
  onOpenLineage,
}: {
  detail: SkillDetail
  fromVer: number
  toVer: number
  error: string
  onRetry: () => void
  loading: boolean
  compareData: VersionCompare | null
  tracking: boolean
  lineageError: string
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
  const versions = [
    { value: "0", label: "当前草稿" },
    ...detail.versions.map(({ versionNumber, summary }) => ({
      value: String(versionNumber),
      label: summary ? `V${versionNumber} · ${summary}` : `V${versionNumber}`,
    })),
  ]

  function versionPicker(
    label: string,
    value: number,
    change: (v: number) => void
  ) {
    const selected = versions.find((item) => item.value === String(value))
    return (
      <Select
        items={versions}
        value={String(value)}
        onValueChange={(v) => change(Number(v))}
      >
        <SelectTrigger
          aria-label={label}
          title={selected?.label}
          className="w-full min-w-0 text-xs"
        >
          <span className="min-w-0 truncate">{selected?.label}</span>
        </SelectTrigger>
        <SelectContent>
          {versions.map((item) => (
            <SelectItem
              key={item.value}
              value={item.value}
              className="max-w-[min(24rem,85vw)] text-xs wrap-anywhere"
            >
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  }

  return (
    <div className="sw-lineage sw-document-body">
      <section className="min-w-0 p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl font-semibold tracking-tight">版本对比</h2>
          <label className="inline-flex items-center gap-2 text-sm">
            <SkillCheck checked={changesOnly} onChange={setChangesOnly} />
            仅看变更
          </label>
        </div>
        <div className="mb-4 grid grid-cols-[1fr_auto_1fr] items-center gap-2">
          {versionPicker("起始版本", fromVer, onFromVerChange)}
          <span aria-hidden="true" className="text-muted-foreground">
            →
          </span>
          {versionPicker("目标版本", toVer, onToVerChange)}
        </div>

        {error && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 wrap-anywhere"
          >
            对比失败，{error}
            <Button variant="outline" size="sm" onClick={onRetry}>
              重试
            </Button>
          </div>
        )}
        {compareData && loading && <p role="status">正在刷新版本…</p>}
        {!compareData && loading && (
          <SkillLoading label="正在比较版本" shape="document" />
        )}
        {compareData && (
          <div className="grid min-w-0 gap-3">
            {compareData.assetDiffs
              .filter((a) => !changesOnly || a.status !== "unchanged")
              .map((a) => (
                <details
                  key={a.relPath}
                  className="min-w-0 rounded-xl border border-border p-4"
                >
                  <summary className="cursor-pointer wrap-anywhere">
                    <Badge variant="outline">
                      {diffStatusMeta[a.status].label}
                    </Badge>{" "}
                    {a.relPath}
                  </summary>
                  <div className="sw-comparison mt-2">
                    {[a.from, a.to].map((body, i) => (
                      <figure key={i}>
                        <figcaption>
                          {i ? compareData.to.label : compareData.from.label}
                        </figcaption>
                        <pre className="wrap-anywhere">
                          {body ?? "文件不存在"}
                        </pre>
                      </figure>
                    ))}
                  </div>
                </details>
              ))}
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
                        <pre className="wrap-anywhere">{item.from.content}</pre>
                      </figure>
                      <figure>
                        <figcaption>
                          目标版本 · {compareData.to.label}
                        </figcaption>
                        {item.from.heading !== item.to.heading && (
                          <strong>{item.to.heading || "无标题"}</strong>
                        )}
                        <pre className="wrap-anywhere">{item.to.content}</pre>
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
        <RevisionHistory
          key={detail.skill.id + detail.skill.revision}
          skill={detail.skill}
        />
        {lineageError && (
          <div role="alert">
            {lineageError}
            <Button variant="outline" size="xs" onClick={onRetry}>
              重试
            </Button>
          </div>
        )}
        {!lineage ? (
          <div role="status" className="sw-inline-empty">
            {tracking
              ? lineageError
                ? ""
                : "正在读取溯源…"
              : "选择段落查看变更历史。"}
          </div>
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
