"use client"

import { useEffect, useState } from "react"
import { Button } from "@/ui/button"
import { WorkbenchStatusDot } from "@/ui/workbench-shell"
import type {
  SessionWorkbenchConfig,
  SessionSource,
} from "@/server/sessions/types"
import { displayTime, localUrl, readJson, sourceLabels } from "./library-client"

export function IndexSettings({
  sync,
  indexing,
  onClose,
  onSaved,
  onScan,
}: {
  sync: {
    source: string
    lastScanAt: string
    lastSuccessAt?: string
    lastError: string
  }[]
  indexing: boolean
  onClose: () => void
  onSaved: () => void
  onScan: () => void
}) {
  const [original, setOriginal] = useState<SessionWorkbenchConfig>()
  const [draft, setDraft] = useState<SessionWorkbenchConfig>()
  const [paths, setPaths] = useState("")
  const [pending, setPending] = useState<"save" | "scan" | "">("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [policyVersion, setPolicyVersion] = useState(0)
  const [rev, retry] = useState(0)

  useEffect(() => {
    const c = new AbortController()
    void readJson<{ config: SessionWorkbenchConfig; policyVersion: number }>(
      localUrl("/api/sessions/config"),
      { signal: c.signal }
    )
      .then(({ config, policyVersion }) => {
        if (c.signal.aborted) return
        setPolicyVersion(policyVersion)
        setOriginal(config)
        setDraft(config)
        setPaths(config.excludePaths.join("\n"))
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(String(e))
      })
    return () => c.abort()
  }, [rev])
  const directories = [
    ...new Set(
      paths
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
    ),
  ]
  const patch: Record<string, unknown> = {}
  if (draft && original) {
    for (const group of ["sources", "l3Visibility"] as const) {
      const before = new Map(Object.entries(original[group]))
      const entries = Object.entries(draft[group]).filter(
        ([key, value]) => before.get(key) !== value
      )
      if (entries.length) patch[group] = Object.fromEntries(entries)
    }
    if (directories.join("\n") !== original.excludePaths.join("\n"))
      patch.excludePaths = directories
  }
  const invalidLine = paths
    .split(/\r?\n/)
    .findIndex(
      (line) => line.trim() && !/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(line.trim())
    )
  const pathIssue =
    invalidLine >= 0
      ? `第 ${invalidLine + 1} 行需要填写绝对目录路径。`
      : directories.length > 64
        ? "最多可排除 64 个目录。"
        : ""
  const changed = Object.keys(patch).length > 0
  async function submit(which: "save" | "scan") {
    if (!draft || !original || pending) return
    setError("")
    setNotice("")
    if (which === "save" && pathIssue) return
    setPending(which)
    try {
      if (which === "scan") {
        await readJson(localUrl("/api/sessions/reindex"), { method: "POST" })
        onScan()
        setNotice("已提交重建请求，请查看下方同步结果。")
      } else {
        if (changed) {
          await readJson(localUrl("/api/sessions/config"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ...patch, policyVersion }),
          })
          onSaved()
        }
        onClose()
      }
    } catch (e) {
      setError(String(e))
    } finally {
      setPending("")
    }
  }

  return (
    <main className="wb-main overflow-y-auto">
      <div className="mx-auto flex max-w-2xl flex-col gap-6">
        <div className="flex items-center justify-between gap-3 border-b pb-4">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            索引设置
          </h1>
          <WorkbenchStatusDot
            tone={indexing ? "info" : "neutral"}
            label={
              indexing
                ? "索引同步中"
                : !sync.length
                  ? "暂无同步记录"
                  : sync.every((item) => item.lastError)
                    ? "同步失败"
                    : sync.some((item) => item.lastError)
                      ? "部分来源失败"
                      : "已就绪"
            }
          />
        </div>

        {error && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm wrap-anywhere text-destructive"
          >
            <span>{error}</span>
            {(!draft || error.includes("重新读取")) && (
              <Button
                type="button"
                variant="outline"
                className="h-8 px-3 text-xs"
                onClick={() => {
                  setError("")
                  retry((n) => n + 1)
                }}
              >
                重新读取
              </Button>
            )}
          </div>
        )}

        {!draft && !error && (
          <p role="status" className="text-sm text-muted-foreground">
            正在读取索引设置…
          </p>
        )}

        {draft && (
          <fieldset disabled={!!pending} className="grid min-w-0 gap-5">
            <section className="rounded-xl border border-border bg-card p-5">
              <h2 className="mb-3 text-sm font-semibold text-foreground">
                会话来源
              </h2>
              <div className="divide-y divide-border/70">
                {(Object.keys(draft.sources) as SessionSource[]).map((key) => (
                  <label
                    key={key}
                    className="flex min-h-10 cursor-pointer items-center justify-between gap-3 py-2 text-sm text-foreground"
                  >
                    <span>{sourceLabels[key]}</span>
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      checked={draft.sources[key]}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          sources: {
                            ...draft.sources,
                            [key]: e.target.checked,
                          },
                        })
                      }
                    />
                  </label>
                ))}
              </div>
            </section>

            <section className="rounded-xl border border-border bg-card p-5">
              <h2 className="mb-3 text-sm font-semibold text-foreground">
                允许读取的执行详情
              </h2>
              <div className="divide-y divide-border/70">
                {(
                  [
                    ["allowToolDetail", "工具详情"],
                    ["allowArtifacts", "产物正文"],
                    ["allowThinking", "推理过程"],
                  ] as const
                ).map(([key, label]) => (
                  <label
                    key={key}
                    className="flex min-h-10 cursor-pointer items-center justify-between gap-3 py-2 text-sm text-foreground"
                  >
                    <span>{label}</span>
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      checked={draft.l3Visibility[key]}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          l3Visibility: {
                            ...draft.l3Visibility,
                            [key]: e.target.checked,
                          },
                        })
                      }
                    />
                  </label>
                ))}
              </div>
            </section>

            <section className="rounded-xl border border-border bg-card p-5">
              <label className="grid gap-2">
                <span className="text-sm font-semibold text-foreground">
                  排除目录
                </span>
                <textarea
                  className="min-h-24 w-full rounded-lg border border-input bg-background p-3 font-mono text-xs leading-relaxed outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
                  placeholder="每行一个绝对目录路径"
                  aria-invalid={!!pathIssue}
                  aria-describedby={pathIssue ? "path-issue" : undefined}
                  value={paths}
                  onChange={(e) => setPaths(e.target.value)}
                />
              </label>
              {pathIssue && (
                <p
                  id="path-issue"
                  role="status"
                  className="mt-2 text-xs text-destructive"
                >
                  {pathIssue}
                </p>
              )}
              <p className="mt-2 text-xs text-muted-foreground">
                保存后会清理已关闭来源和排除目录的索引，并重新扫描。
              </p>
            </section>

            {notice && (
              <p
                role="status"
                className="rounded-lg bg-muted px-3 py-2 text-xs font-medium text-foreground"
              >
                {notice}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                disabled={!!pending || changed || indexing}
                variant="outline"
                className="h-8 px-3 text-xs"
                onClick={() => void submit("scan")}
              >
                {pending === "scan" ? "正在提交…" : "重建索引"}
              </Button>
              <Button
                type="button"
                className="h-8 px-4 text-xs"
                disabled={!changed || !!pending || !!pathIssue}
                onClick={() => void submit("save")}
              >
                {pending === "save" ? "正在保存…" : "保存设置"}
              </Button>
            </div>
          </fieldset>
        )}

        <section className="rounded-xl border border-border bg-card p-5">
          <h2 className="mb-3 text-sm font-semibold text-foreground">
            {indexing ? "索引同步中" : "最近同步"}
          </h2>
          {sync.length ? (
            <div className="divide-y divide-border/70">
              {sync.map((s) => (
                <div
                  key={s.source}
                  className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-xs"
                >
                  <strong className="font-medium text-foreground">
                    {sourceLabels[s.source]}
                  </strong>
                  <span className="wrap-anywhere text-muted-foreground tabular-nums">
                    {s.lastError
                      ? s.lastError +
                        (s.lastSuccessAt
                          ? " · 上次成功 " + displayTime(s.lastSuccessAt)
                          : "")
                      : "同步成功 · " + displayTime(s.lastScanAt)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">暂无同步记录</p>
          )}
        </section>
      </div>
    </main>
  )
}
