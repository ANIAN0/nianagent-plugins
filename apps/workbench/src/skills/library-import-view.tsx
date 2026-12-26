"use client"

import { useRef, useState } from "react"
import {
  ArrowUpRight,
  ChevronRight,
  Compass,
  FolderOpen,
  Package,
} from "lucide-react"
import { Alert, AlertDescription } from "@/ui/alert"
import { Button } from "@/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu"
import { Input } from "@/ui/input"
import { cn } from "cn"
import { SkillCheck } from "./skill-controls"
import { SkillLoading } from "./skill-loading"
import { callManagement as call, pickLocalSource } from "./management-client"
import type { ImportPreview, MarketRow } from "./library-types"

export function LibraryImportView({
  importMode,
  onImportModeChange,
  marketQuery,
  onMarketQueryChange,
  lastMarketQuery,
  visibleMarket,
  onSearchMarket,
  busy,
  pending,
  onAct,
  onClearError,
  onError,
  onImported,
  onRefresh,
}: {
  importMode: "source" | "market"
  onImportModeChange: (mode: "source" | "market") => void
  marketQuery: string
  onMarketQueryChange: (q: string) => void
  lastMarketQuery: string
  visibleMarket?: MarketRow[]
  onSearchMarket: (keyword: string) => Promise<void> | void
  busy: boolean
  pending: string
  onAct: (fn: () => Promise<void>, action?: string) => Promise<void>
  onClearError: () => void
  onError: (msg: string) => void
  onImported: (notice: string, singleImportedId?: string) => void
  onRefresh: () => void
}) {
  const [sourceKind, setSourceKind] = useState<"folder" | "archive" | "git">(
    "folder"
  )
  const [origin, setOrigin] = useState("")
  const [preview, setPreview] = useState<ImportPreview>()
  const [keys, setKeys] = useState<string[]>([])
  const [pickingSource, setPickingSource] = useState(false)
  const focusOrigin = useRef(false)

  function previewOrigin(explicitOrigin?: string) {
    const targetOrigin = (explicitOrigin ?? origin).trim()
    if (!targetOrigin) return
    void onAct(async () => {
      setPreview(undefined)
      const next = await call<ImportPreview>("previewImport", {
        origin: targetOrigin,
      })
      setPreview(next)
      setKeys(next.candidates.map((item) => item.key))
    }, "import-preview")
  }

  return (
    <section className="sw-import grid gap-5 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex h-8 items-center rounded-lg bg-muted/70 p-0.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              onImportModeChange("source")
              onClearError()
            }}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-[13px] transition-colors",
              importMode === "source"
                ? "bg-card font-medium text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            <Package className="size-3.5" />
            从来源导入
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              onImportModeChange("market")
              onClearError()
            }}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-[13px] transition-colors",
              importMode === "market"
                ? "bg-card font-medium text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            <Compass className="size-3.5" />
            搜索市场
          </button>
        </div>

        {importMode === "market" && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="ghost" size="sm" className="h-8 text-xs">
                  浏览 skills.sh <ChevronRight className="rotate-90" />
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              {[
                ["市场首页", "https://skills.sh"],
                ["趋势", "https://skills.sh/trending"],
                ["主题", "https://skills.sh/topics"],
                ["官方", "https://skills.sh/official"],
                ["审计", "https://skills.sh/audits"],
                ["Packs", "https://skills.sh/packs"],
              ].map(([name, url]) => (
                <DropdownMenuItem
                  key={url}
                  render={<a href={url} target="_blank" rel="noreferrer" />}
                >
                  {name}
                  <ArrowUpRight className="ml-auto size-3.5" />
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      {importMode === "market" ? (
        <div className="grid max-w-3xl min-w-0 gap-4">
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              void onSearchMarket(marketQuery.trim())
            }}
          >
            <Input
              className="h-9 min-w-44 flex-1 text-[13px]"
              id="skill-market"
              aria-label="市场关键词"
              placeholder="在 skills.sh 搜索（至少 2 个字符）"
              value={marketQuery}
              onChange={(e) => onMarketQueryChange(e.target.value)}
            />
            <Button
              className="h-9 px-4"
              type="submit"
              disabled={busy || marketQuery.trim().length < 2}
            >
              {pending === "market" ? "搜索中…" : "搜索市场"}
            </Button>
          </form>

          {pending === "market" && <SkillLoading label="正在搜索市场" />}

          {visibleMarket?.length === 0 && (
            <div
              role="status"
              className="rounded-lg border border-dashed border-border py-10 text-center text-[13px] text-muted-foreground"
            >
              没有找到与“{lastMarketQuery}”匹配的 Skill。
            </div>
          )}

          {visibleMarket && visibleMarket.length > 0 && (
            <div className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border">
              {visibleMarket.map((item) => (
                <div
                  key={item.url}
                  className="flex flex-wrap items-center justify-between gap-3 bg-card px-4 py-3 transition-colors hover:bg-muted/35"
                >
                  <div className="grid min-w-0 gap-0.5">
                    <div className="flex items-center gap-1.5">
                      <strong className="text-[13.5px] font-medium">
                        {item.name}
                      </strong>
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center text-muted-foreground hover:text-primary"
                        title="在浏览器中打开"
                      >
                        <ArrowUpRight className="size-3.5" />
                      </a>
                    </div>
                    <span className="truncate font-mono text-xs text-muted-foreground">
                      {item.source}
                    </span>
                  </div>
                  <Button
                    aria-label={`使用 ${item.name} 作为导入来源`}
                    variant="outline"
                    size="sm"
                    className="h-8"
                    disabled={busy}
                    onClick={() => {
                      setOrigin(item.url)
                      setSourceKind("git")
                      setPreview(undefined)
                      focusOrigin.current = true
                      onImportModeChange("source")
                      previewOrigin(item.url)
                    }}
                  >
                    预览并导入
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="grid max-w-3xl min-w-0 gap-4">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ["folder", "本地目录"],
                ["archive", "压缩包 (.zip / .skill)"],
                ["git", "Git 仓库或链接"],
              ] as const
            ).map(([kind, label]) => (
              <button
                key={kind}
                type="button"
                disabled={busy}
                onClick={() => {
                  setSourceKind(kind)
                  setOrigin("")
                  setPreview(undefined)
                  onClearError()
                }}
                className={cn(
                  "inline-flex h-8 items-center rounded-lg border px-3 text-xs transition-colors",
                  sourceKind === kind
                    ? "border-primary/40 bg-primary/[0.08] font-medium text-foreground"
                    : "border-border bg-card text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (!busy && origin.trim()) previewOrigin()
            }}
          >
            <Input
              className="h-9 min-w-44 flex-1 font-mono text-xs"
              ref={(node) => {
                if (node && focusOrigin.current) {
                  focusOrigin.current = false
                  node.focus()
                }
              }}
              id="skill-origin"
              aria-label={
                sourceKind === "folder"
                  ? "本地目录路径"
                  : sourceKind === "archive"
                    ? "压缩包文件路径"
                    : "Git 仓库或链接地址"
              }
              placeholder={
                sourceKind === "folder"
                  ? "选择或输入本地 Skill 目录路径，例如：D:\\skills\\my-skill"
                  : sourceKind === "archive"
                    ? "选择或输入 .zip / .skill 压缩包路径"
                    : "输入 Git 仓库或 skills.sh 链接，例如：https://github.com/owner/repo"
              }
              value={origin}
              disabled={busy}
              onChange={(e) => {
                setOrigin(e.target.value)
                setPreview(undefined)
              }}
            />
            {sourceKind !== "git" && (
              <Button
                type="button"
                variant="outline"
                className="h-9 px-3 text-xs"
                disabled={busy || pickingSource}
                onClick={() => {
                  setPickingSource(true)
                  onClearError()
                  void pickLocalSource(sourceKind)
                    .then((picked) => {
                      if (picked) {
                        setOrigin(picked)
                        setPreview(undefined)
                        previewOrigin(picked)
                      }
                    })
                    .catch((e) => {
                      onError(e instanceof Error ? e.message : String(e))
                    })
                    .finally(() => setPickingSource(false))
                }}
              >
                <FolderOpen className="size-3.5" />
                {pickingSource
                  ? "等待选择…"
                  : sourceKind === "folder"
                    ? "选择文件夹"
                    : "选择文件"}
              </Button>
            )}
            <Button
              className="h-9 px-4 text-xs"
              type="submit"
              disabled={busy || !origin.trim()}
            >
              {pending === "import-preview" ? "读取中…" : "预览导入"}
            </Button>
          </form>

          {pending === "import-preview" && (
            <SkillLoading label="正在读取候选条目" />
          )}

          {preview && (
            <fieldset className="grid gap-3 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <legend className="text-[13px] font-medium">
                  选择入库条目（{keys.length} / {preview.candidates.length}）
                </legend>
                {preview.candidates.length > 1 && (
                  <div className="flex gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={busy}
                      onClick={() =>
                        setKeys(preview.candidates.map((c) => c.key))
                      }
                    >
                      全选
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={busy}
                      onClick={() => setKeys([])}
                    >
                      清空
                    </Button>
                  </div>
                )}
              </div>

              {preview.issues.map((itemIssue) => (
                <Alert key={itemIssue}>
                  <AlertDescription>{itemIssue}</AlertDescription>
                </Alert>
              ))}

              <div className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border">
                {preview.candidates.map((item) => (
                  <label
                    key={item.key}
                    className="skill-choice flex cursor-pointer items-start gap-3 rounded-none border-0 bg-card px-4 py-3 transition-colors hover:bg-muted/35"
                  >
                    <SkillCheck
                      checked={keys.includes(item.key)}
                      disabled={busy}
                      onChange={(checked) =>
                        setKeys(
                          checked
                            ? [...keys, item.key]
                            : keys.filter((k) => k !== item.key)
                        )
                      }
                    />
                    <span className="grid min-w-0 gap-0.5">
                      <strong className="text-[13.5px] font-medium">
                        {item.name}
                      </strong>
                      <code className="font-mono text-xs text-muted-foreground">
                        {item.subdir || item.slug}
                      </code>
                      {item.description && (
                        <span className="text-xs leading-relaxed text-muted-foreground">
                          {item.description}
                        </span>
                      )}
                    </span>
                  </label>
                ))}
              </div>

              {!preview.candidates.length && !preview.issues.length && (
                <p
                  role="status"
                  className="rounded-lg border border-dashed border-border py-6 text-center text-[13px] text-muted-foreground"
                >
                  此来源没有可导入的 Skill。
                </p>
              )}

              <div className="flex justify-end pt-1">
                <Button
                  className="h-9"
                  disabled={busy || !keys.length}
                  onClick={() =>
                    void onAct(async () => {
                      let imported: string[]
                      try {
                        imported = await call<string[]>("applyImport", {
                          previewId: preview.previewId,
                          keys,
                        })
                      } catch (e) {
                        onRefresh()
                        const receipts = await call<
                          {
                            key: string
                            outcome: string
                            reason: string
                          }[]
                        >("importResult", {
                          previewId: preview.previewId,
                        }).catch(() => undefined)
                        if (!receipts)
                          throw new Error(
                            "导入结果待核对，请查看操作记录。" + String(e)
                          )
                        const pendingKeys = keys.filter(
                          (key) =>
                            !receipts.some(
                              (row) =>
                                row.key === key && row.outcome === "written"
                            )
                        )
                        setKeys(pendingKeys)
                        if (!pendingKeys.length) {
                          setPreview(undefined)
                          onImported(
                            "已核对，全部 " + keys.length + " 项已收入库。"
                          )
                          return
                        }
                        throw new Error(
                          "已保留待处理项。" +
                            keys
                              .map((key) => {
                                const receipt = receipts.find(
                                  (row) => row.key === key
                                )
                                return (
                                  (preview.candidates.find((c) => c.key === key)
                                    ?.name || key) +
                                  " · " +
                                  (receipt?.outcome === "written"
                                    ? receipt.reason || "已入库"
                                    : receipt?.reason || "结果未知")
                                )
                              })
                              .join("；")
                        )
                      }
                      const items = await call<
                        {
                          key: string
                          outcome: string
                          reason: string
                        }[]
                      >("importResult", {
                        previewId: preview.previewId,
                      }).catch(() => [])
                      const report = items
                        .filter((item) => keys.includes(item.key))
                        .map(
                          (item) =>
                            (preview.candidates.find((c) => c.key === item.key)
                              ?.name || item.key) +
                            " · " +
                            item.reason
                        )
                      setPreview(undefined)
                      onImported(
                        "已收入外部库，合计 " +
                          imported.length +
                          " 项。" +
                          report.join("；"),
                        imported.length === 1 ? imported[0] : undefined
                      )
                    }, "import-apply")
                  }
                >
                  {pending === "import-apply"
                    ? "正在入库…"
                    : `收入外部库（${keys.length}）`}
                </Button>
              </div>
            </fieldset>
          )}
        </div>
      )}
    </section>
  )
}
