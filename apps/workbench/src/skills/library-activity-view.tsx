"use client"

import { useMemo } from "react"
import { History } from "lucide-react"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { SkillEvent, SkillTimeline } from "./skill-controls"
import { SkillLoading } from "./skill-loading"
import { callManagement as call } from "./management-client"
import { ACTION_LABELS, type SkillActivity } from "./library-types"

export function LibraryActivityView({
  activity,
  entryNames,
  error,
  readError,
  busy,
  onAct,
  onRefresh,
}: {
  activity?: SkillActivity[]
  entryNames: Map<string, string>
  error: string
  readError?: string
  busy: boolean
  onAct: (fn: () => Promise<void>, action?: string) => Promise<void>
  onRefresh: () => void
}) {
  const activityByDay = useMemo(() => {
    const map = new Map<string, SkillActivity[]>()
    for (const item of activity ?? []) {
      const day = new Date(item.time).toLocaleDateString("zh-CN", {
        year: "numeric",
        month: "long",
        day: "numeric",
      })
      const group = map.get(day)
      if (group) group.push(item)
      else map.set(day, [item])
    }
    return map
  }, [activity])

  return (
    <div className="flex flex-col gap-3 border-t border-border pt-5">
      {!activity && !error && !readError && (
        <SkillLoading label="正在读取活动…" shape="timeline" />
      )}
      {activity?.length === 0 && (
        <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
          <History className="size-6 text-muted-foreground/60" />
          <h2 className="text-[14px] font-medium">还没有操作记录</h2>
          <p className="max-w-sm text-[13px] text-muted-foreground">
            导入、更新或分发 Skill 后，变更时间与结果会记录在此处。
          </p>
        </div>
      )}
      {activity && activity.length > 0 && (
        <section className="divide-y divide-border/70">
          {Array.from(activityByDay, ([day, items]) => (
            <div
              key={day}
              className="grid gap-4 py-5 first:pt-1 md:grid-cols-[9rem_minmax(0,1fr)]"
            >
              <h2 className="pt-1 text-xs font-medium text-muted-foreground">
                {day}
              </h2>
              <SkillTimeline label={day}>
                {items.map((row) => (
                  <SkillEvent
                    key={row.id}
                    time={row.time}
                    timeOnly
                    title={
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">
                          {ACTION_LABELS[row.action] || row.action}
                        </span>
                        <Badge
                          variant={
                            row.outcome === "failed"
                              ? "destructive"
                              : row.outcome === "written"
                                ? "secondary"
                                : "outline"
                          }
                          className={
                            row.outcome === "written"
                              ? "border-status-success/25 bg-status-success/12 text-status-success"
                              : undefined
                          }
                        >
                          {row.outcome === "written"
                            ? "已完成"
                            : row.outcome === "failed"
                              ? "失败"
                              : "待确认"}
                        </Badge>
                      </div>
                    }
                  >
                    <p className="text-[13px] font-medium text-foreground">
                      {entryNames.get(row.entry) || row.entry}
                    </p>
                    {row.resumable && (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          void onAct(async () => {
                            try {
                              await call("applyLibraryAction", {
                                previewId: row.id,
                              })
                            } finally {
                              onRefresh()
                            }
                          })
                        }
                      >
                        继续原{row.action === "delete" ? "删除" : "导出"}操作
                      </Button>
                    )}
                    {row.target && (
                      <code className="rounded bg-muted/50 px-2 py-1 font-mono text-xs break-all text-muted-foreground">
                        {row.target}
                      </code>
                    )}
                    {row.reason && row.reason !== row.target && (
                      <p className="text-xs text-muted-foreground">
                        {row.reason}
                      </p>
                    )}
                  </SkillEvent>
                ))}
              </SkillTimeline>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
