"use client"

import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { SkillSelect } from "./skill-controls"

export type DistributionLine = {
  projectId: string
  libraryId: string
  label: string
  detail: string
  previewId?: string
  conflicts?: string[]
  decisions?: Record<string, string>
  status: "ready" | "error" | "written" | "skipped"
}

export function DistributionResults({
  lines,
  mode,
  busy,
  onDecisionChange,
  onRetryLine,
  onRecompareErrors,
  onApplyAll,
}: {
  lines: DistributionLine[]
  mode: string
  busy: boolean
  onDecisionChange: (line: DistributionLine, path: string, value: string) => void
  onRetryLine: (line: DistributionLine) => void
  onRecompareErrors: () => void
  onApplyAll: () => void
}) {
  if (!lines.length) return null

  const resultGroups = [
    { status: "ready", label: "待确认" },
    { status: "error", label: "需处理" },
    { status: "written", label: "已应用" },
    { status: "skipped", label: "已跳过" },
  ].map((group) => ({
    ...group,
    count: lines.filter((row) => row.status === group.status).length,
  }))
  const readyCount = lines.filter(
    (row) => row.status === "ready" && row.previewId
  ).length

  return (
    <>
      <section className="sw-result-overview" aria-label="操作结果汇总">
        <h2>分发清单 · {lines.length} 项</h2>
        <div className="sw-result-meter" aria-hidden="true">
          {resultGroups
            .filter((group) => group.count)
            .map((group) => (
              <span
                key={group.status}
                data-status={group.status}
                style={{ flexGrow: group.count }}
              />
            ))}
        </div>
        <p>
          {resultGroups
            .filter((group) => group.count)
            .map((group) => group.label + " " + group.count)
            .join(" · ")}
        </p>
      </section>

      {lines.map((row) => (
        <div
          key={row.projectId + row.libraryId}
          className="sw-plan-result"
          data-result={row.status}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-sm font-semibold">{row.label}</strong>
            <Badge
              variant={
                row.status === "error"
                  ? "destructive"
                  : row.status === "written"
                    ? "secondary"
                    : "outline"
              }
              className={
                row.status === "written"
                  ? "border-status-success/25 bg-status-success/12 text-status-success"
                  : undefined
              }
            >
              {
                {
                  ready: "待确认",
                  error: "需处理",
                  written: "已应用",
                  skipped: "已跳过",
                }[row.status]
              }
            </Badge>
          </div>
          <pre className="skill-path whitespace-pre-wrap">{row.detail}</pre>
          {row.status === "error" && row.previewId && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => onRetryLine(row)}
            >
              继续原操作
            </Button>
          )}
          {row.conflicts && row.conflicts.length > 0 && (
            <div className="grid gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
              {row.conflicts.map((path) => (
                <div
                  className="grid gap-1.5 rounded-md border border-border bg-card p-2.5"
                  key={path}
                >
                  <code className="font-mono text-xs break-all text-foreground">
                    {path}
                  </code>
                  <SkillSelect
                    label={"处理冲突：" + path}
                    placeholder="选择冲突保留方式…"
                    value={row.decisions?.[path] || ""}
                    options={[
                      ["local", "保留本地"],
                      ["library", "使用工作台版本"],
                    ]}
                    disabled={busy}
                    onChange={(value) => onDecisionChange(row, path, value)}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      ))}

      {(readyCount > 0 || lines.some((row) => row.status === "error")) && (
        <div className="flex flex-wrap justify-end gap-2">
          {lines.some((row) => row.status === "error") && (
            <Button
              size="lg"
              variant="outline"
              disabled={busy}
              onClick={onRecompareErrors}
            >
              重新预览失败项
            </Button>
          )}
          {readyCount > 0 && (
            <Button
              size="lg"
              variant={mode === "delete" ? "destructive" : "default"}
              disabled={busy}
              onClick={onApplyAll}
            >
              {mode === "delete" ? `删除 ${readyCount} 个库条目` : "确认应用"}
            </Button>
          )}
        </div>
      )}
    </>
  )
}
