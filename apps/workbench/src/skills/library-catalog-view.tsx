"use client"

import Link from "next/link"
import { useState, type RefObject } from "react"
import {
  Check,
  Download,
  FolderTree,
  GitCompare,
  MoreHorizontal,
  NotebookPen,
  Package,
  Plus,
  Search,
  SlidersHorizontal,
  Tag,
  X,
} from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/ui/alert"
import { Button } from "@/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu"
import { Input } from "@/ui/input"
import { cn } from "cn"
import { CopyButton } from "./skill-controls"
import { SkillLoading } from "./skill-loading"
import type { SkillCatalog, SkillPrefs, SkillRow } from "./library-types"

export function LibraryCatalogView({
  tab,
  isAuthored,
  data,
  prefs,
  rows,
  total,
  issue,
  catalogNotice,
  catalogUnavailable,
  tagFilterUnavailable,
  showCatalogLoading,
  readingCatalog,
  revision,
  firstEntry,
  hasLibraryFilters,
  query,
  onQueryChange,
  untagged,
  onUntaggedChange,
  statusFilter,
  onStatusFilterChange,
  selectedTag,
  onSelectedTagChange,
  availableTags,
  allLibraryTags,
  catalogSearchRef,
  inspectedId,
  editorParams,
  busy,
  onStartEntry,
  onGoMarket,
  onInspect,
  onSaveInlineTags,
  onOpenEditTags,
  onOpenUsage,
  onOpenPackageReader,
  onCheckUpdate,
}: {
  tab: string
  isAuthored: boolean
  data?: SkillCatalog
  prefs?: SkillPrefs
  rows?: SkillRow[]
  total?: number
  issue?: string
  catalogNotice?: string
  catalogUnavailable: boolean
  tagFilterUnavailable: boolean
  showCatalogLoading: boolean
  readingCatalog: boolean
  revision: number
  firstEntry: boolean
  hasLibraryFilters: boolean
  query: string
  onQueryChange: (q: string) => void
  untagged: boolean
  onUntaggedChange: (v: boolean) => void
  statusFilter: "all" | "published" | "draft"
  onStatusFilterChange: (v: "all" | "published" | "draft") => void
  selectedTag: string
  onSelectedTagChange: (v: string) => void
  availableTags: string[]
  allLibraryTags: string[]
  catalogSearchRef: RefObject<HTMLInputElement | null>
  inspectedId: string
  editorParams: URLSearchParams
  busy: boolean
  onStartEntry: () => void
  onGoMarket: () => void
  onInspect: (row: SkillRow, externalPkg: boolean) => void
  onSaveInlineTags: (rowId: string, nextTags: string[]) => void
  onOpenEditTags: (row: SkillRow, currentTags: string[]) => void
  onOpenUsage: (row: SkillRow) => void
  onOpenPackageReader: (row: SkillRow) => void
  onCheckUpdate: (row: SkillRow) => void
}) {
  const [inlineTagDraft, setInlineTagDraft] = useState("")

  const resetFilters = () => {
    onQueryChange("")
    onUntaggedChange(false)
    onSelectedTagChange("")
    onStatusFilterChange("all")
  }

  return (
    <section
      className="grid min-w-0 gap-4"
      aria-labelledby={isAuthored ? "skill-workbench-title" : undefined}
    >
      {(!isAuthored || data || !readingCatalog || revision > 0) &&
        data &&
        !firstEntry &&
        !catalogUnavailable && (
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="inline-flex h-8 items-center rounded-lg bg-muted/70 p-0.5">
                {isAuthored ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        onStatusFilterChange("all")
                        onUntaggedChange(false)
                      }}
                      className={cn(
                        "inline-flex h-7 items-center rounded-md px-2.5 text-[13px] transition-colors",
                        statusFilter === "all" && !untagged
                          ? "bg-card font-medium text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      全部
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onStatusFilterChange("published")
                        onUntaggedChange(false)
                      }}
                      className={cn(
                        "inline-flex h-7 items-center rounded-md px-3 text-[13px] transition-colors",
                        statusFilter === "published" && !untagged
                          ? "bg-card font-medium text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      已发布
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onStatusFilterChange("draft")
                        onUntaggedChange(false)
                      }}
                      className={cn(
                        "inline-flex h-7 items-center rounded-md px-3 text-[13px] transition-colors",
                        statusFilter === "draft" && !untagged
                          ? "bg-card font-medium text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      草稿
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => onUntaggedChange(false)}
                      className={cn(
                        "inline-flex h-7 items-center rounded-md px-2.5 text-[13px] transition-colors",
                        !untagged
                          ? "bg-card font-medium text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      全部
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onSelectedTagChange("")
                        onUntaggedChange(true)
                      }}
                      className={cn(
                        "inline-flex h-7 items-center rounded-md px-2.5 text-[13px] transition-colors",
                        untagged
                          ? "bg-card font-medium text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      未打标签
                    </button>
                  </>
                )}
              </div>

              <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
                <div role="search" className="relative w-full min-w-44 sm:w-64">
                  <Search
                    aria-hidden
                    className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    ref={catalogSearchRef}
                    className="h-8 bg-card pr-8 pl-8 text-[13px] shadow-none"
                    aria-label={
                      isAuthored ? "搜索自建 Skill" : "搜索外部 Skill"
                    }
                    placeholder="筛选名称、标识或说明…"
                    value={query}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                        onQueryChange("")
                      }
                    }}
                    onChange={(e) => onQueryChange(e.target.value)}
                  />
                  {query ? (
                    <Button
                      className="absolute top-1/2 right-1 -translate-y-1/2"
                      size="icon-xs"
                      variant="ghost"
                      title="清除搜索（Esc）"
                      aria-label="清除搜索"
                      onClick={() => {
                        onQueryChange("")
                        catalogSearchRef.current?.focus()
                      }}
                    >
                      <X aria-hidden />
                    </Button>
                  ) : (
                    <kbd className="pointer-events-none absolute top-1/2 right-2 hidden -translate-y-1/2 rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground sm:inline-block">
                      /
                    </kbd>
                  )}
                </div>

                <DropdownMenu>
                  <DropdownMenuTrigger
                    disabled={isAuthored && !prefs && !untagged}
                    render={
                      <Button
                        variant={
                          selectedTag || (isAuthored && untagged)
                            ? "secondary"
                            : "outline"
                        }
                        size="sm"
                        className="h-8 gap-1.5 px-2.5 text-xs"
                      >
                        <SlidersHorizontal className="size-3.5" />
                        <span>
                          {selectedTag
                            ? `标签: ${selectedTag}`
                            : isAuthored && untagged
                              ? "未打标签"
                              : "标签筛选"}
                        </span>
                      </Button>
                    }
                  />
                  <DropdownMenuContent
                    align="end"
                    className="max-h-72 w-48 overflow-y-auto"
                  >
                    <DropdownMenuItem
                      onClick={() => {
                        onSelectedTagChange("")
                        onUntaggedChange(false)
                      }}
                    >
                      <span className="flex-1">全部标签</span>
                      {!selectedTag && !untagged && (
                        <Check className="size-3.5 text-primary" />
                      )}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => {
                        onSelectedTagChange("")
                        onStatusFilterChange("all")
                        onUntaggedChange(true)
                      }}
                    >
                      <span className="flex-1">仅看未打标签</span>
                      {untagged && <Check className="size-3.5 text-primary" />}
                    </DropdownMenuItem>
                    {availableTags.length > 0 && (
                      <>
                        <DropdownMenuSeparator />
                        {availableTags.map((tag) => (
                          <DropdownMenuItem
                            key={tag}
                            onClick={() => {
                              onUntaggedChange(false)
                              onSelectedTagChange(
                                selectedTag === tag ? "" : tag
                              )
                            }}
                          >
                            <span className="flex-1 truncate">{tag}</span>
                            {selectedTag === tag && (
                              <Check className="size-3.5 text-primary" />
                            )}
                          </DropdownMenuItem>
                        ))}
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>

                {hasLibraryFilters && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
                    onClick={resetFilters}
                  >
                    <X className="size-3.5" />
                    重置
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}

      {isAuthored &&
        (catalogNotice || catalogUnavailable || tagFilterUnavailable) && (
          <Alert>
            {catalogUnavailable && <AlertTitle>无法读取自建 Skill</AlertTitle>}
            {tagFilterUnavailable && (
              <AlertTitle>无法读取 Skill 标签</AlertTitle>
            )}
            {catalogNotice && (
              <AlertDescription>{catalogNotice}</AlertDescription>
            )}
          </Alert>
        )}

      {showCatalogLoading && <SkillLoading label="正在读取技能库" />}

      {rows?.length === 0 &&
        !issue &&
        (firstEntry ? (
          <section className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border px-6 py-20 text-center">
            {isAuthored ? (
              <NotebookPen className="size-6 text-muted-foreground/60" />
            ) : (
              <Package className="size-6 text-muted-foreground/60" />
            )}
            <div className="grid max-w-sm gap-1">
              <h2 className="text-[14px] font-medium">
                {isAuthored ? "还没有自建 Skill" : "还没有外部 Skill"}
              </h2>
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                {isAuthored
                  ? "创建你的第一个 Skill，支持分块编辑、版本快照与多项目分发。"
                  : "导入本地目录、压缩包或仓库，也可以先搜索市场。"}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <Button size="sm" disabled={busy} onClick={onStartEntry}>
                {isAuthored ? (
                  <Plus className="size-3.5" />
                ) : (
                  <Download className="size-3.5" />
                )}
                {isAuthored ? "新建 Skill" : "从来源导入"}
              </Button>
              {tab === "external" && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={onGoMarket}
                >
                  <Search className="size-3.5" />
                  搜索市场
                </Button>
              )}
            </div>
          </section>
        ) : (
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border px-6 py-16 text-center">
            <h2 className="text-[13.5px] font-medium text-foreground">
              没有符合当前筛选条件的 Skill
            </h2>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                resetFilters()
                if (isAuthored && total) catalogSearchRef.current?.focus()
              }}
            >
              清除全部筛选
            </Button>
          </div>
        ))}

      {rows && rows.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-border">
          <div className="hidden grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,0.8fr)_72px_100px] items-center gap-4 border-b border-border bg-muted/30 px-4 py-2 text-xs font-medium text-muted-foreground md:grid">
            <span>名称与说明</span>
            <span>{isAuthored ? "标识" : "来源"}</span>
            <span>标签</span>
            <span className="text-right">{isAuthored ? "版本" : "类型"}</span>
            <span className="text-right">操作</span>
          </div>

          <div className="divide-y divide-border/70">
            {rows.map((row, idx) => {
              const tags = prefs?.tags[row.id] ?? []
              const selected = inspectedId === row.id
              const authoredHref = busy
                ? undefined
                : `?${editorParams}&id=${encodeURIComponent(row.id)}`

              return (
                <article
                  key={row.id}
                  data-selected={selected || undefined}
                  tabIndex={0}
                  onClick={() => onInspect(row, !isAuthored)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      if ((e.target as HTMLElement).tagName === "ARTICLE") {
                        e.preventDefault()
                        onInspect(row, !isAuthored)
                      }
                    } else if (e.key === "ArrowDown") {
                      const next = rows[idx + 1]
                      if (next) {
                        e.preventDefault()
                        onInspect(next, !isAuthored)
                      }
                    } else if (e.key === "ArrowUp") {
                      const prev = rows[idx - 1]
                      if (prev) {
                        e.preventDefault()
                        onInspect(prev, !isAuthored)
                      }
                    }
                  }}
                  className={cn(
                    "group grid cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-3 transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,0.8fr)_72px_100px]",
                    selected
                      ? "bg-primary/[0.06]"
                      : "bg-card hover:bg-muted/40"
                  )}
                >
                  <div className="grid min-w-0 gap-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={cn(
                          "truncate text-sm font-medium",
                          selected ? "text-primary" : "text-foreground"
                        )}
                      >
                        {row.name}
                      </span>
                    </div>
                    {row.description && (
                      <p className="line-clamp-1 max-w-[68ch] text-xs text-muted-foreground">
                        {row.description}
                      </p>
                    )}
                  </div>

                  <div
                    className="hidden min-w-0 items-center gap-1 md:flex"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {isAuthored ? (
                      row.slug && row.slug !== row.name ? (
                        <>
                          <code className="truncate font-mono text-xs text-muted-foreground">
                            {row.slug}
                          </code>
                          <CopyButton
                            value={row.slug}
                            label="复制标识"
                            className="size-5 shrink-0 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
                          />
                        </>
                      ) : (
                        <span className="text-xs text-muted-foreground/45">
                          —
                        </span>
                      )
                    ) : row.origin ? (
                      <>
                        <code className="truncate font-mono text-xs text-muted-foreground">
                          {row.origin}
                        </code>
                        <CopyButton
                          value={row.origin}
                          label="复制来源"
                          className="size-5 shrink-0 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
                        />
                      </>
                    ) : (
                      <span className="text-xs text-muted-foreground/45">
                        —
                      </span>
                    )}
                  </div>

                  <div
                    className="hidden min-w-0 items-center gap-1 md:flex"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <DropdownMenu
                      onOpenChange={(open) => {
                        if (!open) setInlineTagDraft("")
                      }}
                    >
                      <DropdownMenuTrigger
                        disabled={busy || !prefs}
                        render={
                          <button
                            type="button"
                            aria-label={`编辑 ${row.name} 的标签`}
                            className="group/tag inline-flex max-w-full min-w-0 items-center gap-1 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-muted"
                          />
                        }
                      >
                        {tags.length > 0 ? (
                          <>
                            {tags.slice(0, 2).map((tag) => (
                              <span
                                key={tag}
                                className={cn(
                                  "inline-flex h-5 max-w-24 items-center truncate rounded px-1.5 text-xs",
                                  selectedTag === tag
                                    ? "bg-primary/15 font-medium text-primary"
                                    : "bg-muted text-foreground"
                                )}
                              >
                                {tag}
                              </span>
                            ))}
                            {tags.length > 2 && (
                              <span className="text-xs text-muted-foreground tabular-nums">
                                +{tags.length - 2}
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="inline-flex h-5 items-center gap-1 text-xs text-muted-foreground/70 group-hover/tag:text-foreground">
                            <Plus className="size-3" />
                            标签
                          </span>
                        )}
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="start"
                        className="w-64 overflow-hidden p-0"
                      >
                        <form
                          className="flex items-center gap-1.5 border-b border-border bg-muted/20 p-2"
                          onSubmit={(e) => {
                            e.preventDefault()
                            if (!prefs) return
                            const additions = inlineTagDraft
                              .split(/[,，]/)
                              .map((s) => s.trim())
                              .filter(Boolean)
                            if (!additions.length) return
                            const nextTags = [
                              ...new Set([...tags, ...additions]),
                            ]
                            setInlineTagDraft("")
                            onSaveInlineTags(row.id, nextTags)
                          }}
                        >
                          <Input
                            value={inlineTagDraft}
                            onChange={(e) => setInlineTagDraft(e.target.value)}
                            onKeyDown={(e) => e.stopPropagation()}
                            placeholder="输入标签，回车添加…"
                            className="h-8 flex-1 bg-card text-xs"
                          />
                          <Button
                            type="submit"
                            size="icon-sm"
                            variant="outline"
                            disabled={busy || !inlineTagDraft.trim()}
                            className="size-8 shrink-0"
                            aria-label="添加标签"
                          >
                            <Plus className="size-3.5" />
                          </Button>
                        </form>
                        {allLibraryTags.length > 0 ? (
                          <div className="max-h-52 overflow-y-auto p-1">
                            {allLibraryTags.map((tag) => {
                              const checked = tags.includes(tag)
                              return (
                                <DropdownMenuItem
                                  key={tag}
                                  className="h-8 rounded-md px-2 text-xs"
                                  onClick={() => {
                                    if (!prefs) return
                                    const nextTags = checked
                                      ? tags.filter((t) => t !== tag)
                                      : [...tags, tag]
                                    onSaveInlineTags(row.id, nextTags)
                                  }}
                                >
                                  <span className="flex-1 truncate">{tag}</span>
                                  {checked && (
                                    <Check className="size-3.5 text-primary" />
                                  )}
                                </DropdownMenuItem>
                              )
                            })}
                          </div>
                        ) : (
                          <p className="px-3 py-3 text-center text-xs text-muted-foreground">
                            输入标签名称后按回车添加
                          </p>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>

                  <div className="hidden justify-end md:flex">
                    {isAuthored ? (
                      <span
                        className={cn(
                          "inline-flex items-center gap-1.5 text-xs tabular-nums",
                          row.version
                            ? "font-medium text-foreground"
                            : "text-muted-foreground"
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            "size-1.5 rounded-full",
                            row.version
                              ? "bg-primary"
                              : "bg-muted-foreground/45"
                          )}
                        />
                        {row.version ? `V${row.version}` : "草稿"}
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        外部包
                      </span>
                    )}
                  </div>

                  <div
                    className="flex items-center justify-end gap-1.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {isAuthored ? (
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={busy}
                        render={
                          <Link href={authoredHref ?? "#"} prefetch={false} />
                        }
                        className="hidden h-7 px-2.5 text-xs sm:inline-flex"
                      >
                        编辑
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={busy}
                        className="hidden h-7 px-2.5 text-xs sm:inline-flex"
                        onClick={() => onInspect(row, true)}
                      >
                        详情
                      </Button>
                    )}

                    <DropdownMenu>
                      <DropdownMenuTrigger
                        disabled={busy}
                        render={
                          <Button
                            size="icon-xs"
                            variant="outline"
                            className="size-7"
                            aria-label={row.name + " 的操作"}
                          />
                        }
                      >
                        <MoreHorizontal aria-hidden />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuGroup>
                          {prefs && (
                            <DropdownMenuItem
                              onClick={() => onOpenEditTags(row, tags)}
                            >
                              <Tag className="size-3.5" />
                              编辑标签
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem onClick={() => onOpenUsage(row)}>
                            <FolderTree className="size-3.5" />
                            查看安装位置
                          </DropdownMenuItem>
                          {!isAuthored && (
                            <DropdownMenuItem
                              onClick={() => onOpenPackageReader(row)}
                            >
                              <Package className="size-3.5" />
                              弹窗阅读原包
                            </DropdownMenuItem>
                          )}
                          {row.origin && (
                            <DropdownMenuItem
                              onClick={() => onCheckUpdate(row)}
                            >
                              <GitCompare className="size-3.5" />
                              检查来源更新
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </article>
              )
            })}
          </div>
        </div>
      )}
    </section>
  )
}
