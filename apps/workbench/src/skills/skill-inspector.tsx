"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import {
  ArrowUpRight,
  Check,
  FileCode2,
  FolderOpen,
  FolderTree,
  GitCompare,
  Layers,
  Plus,
  RefreshCw,
  Tag,
  X,
} from "lucide-react"
import { openLocalPath } from "./management-client"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Alert, AlertDescription } from "@/ui/alert"
import { CopyButton, SkillSelect } from "./skill-controls"
import {
  getInstallStateBadge,
  type PackageDetail,
  type UsageItem,
} from "./library-dialogs"
import { cn } from "cn"

export type InspectorSkill = {
  id: string
  name: string
  slug: string
  version?: number
  description?: string
  origin?: string
  subdir?: string
  source: string
}

export function SkillInspector({
  skill,
  isAuthored,
  authoredHref,
  tags,
  allTags,
  busy,
  onSaveTags,
  packageDetail,
  loadingPackage,
  packageError,
  onSelectFile,
  usageItems,
  loadingUsage,
  usageError,
  onRetryUsage,
  onCheckUpdate,
  onClose,
}: {
  skill: InspectorSkill
  isAuthored: boolean
  authoredHref?: string
  tags: string[]
  allTags: string[]
  busy: boolean
  onSaveTags: (tags: string[]) => Promise<void>
  packageDetail?: PackageDetail
  loadingPackage: boolean
  packageError: string
  onSelectFile: (path: string) => void
  usageItems?: UsageItem[]
  loadingUsage: boolean
  usageError: string
  onRetryUsage: () => void
  onCheckUpdate?: () => void
  onClose: () => void
}) {
  const [editingTags, setEditingTags] = useState(false)
  const [tagInput, setTagInput] = useState("")
  const [savingTags, setSavingTags] = useState(false)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        if (editingTags) {
          setEditingTags(false)
        } else {
          onClose()
        }
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [editingTags, onClose])

  const suggestions = allTags.filter((t) => !tags.includes(t))

  async function commitAddTag(raw: string) {
    const additions = raw
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (additions.length === 0) return
    const next = [...new Set([...tags, ...additions])]
    setSavingTags(true)
    try {
      await onSaveTags(next)
      setTagInput("")
    } finally {
      setSavingTags(false)
    }
  }

  async function removeTag(target: string) {
    setSavingTags(true)
    try {
      await onSaveTags(tags.filter((t) => t !== target))
    } finally {
      setSavingTags(false)
    }
  }

  return (
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 z-30 bg-background/60 backdrop-blur-[1px] xl:hidden"
      />
      <aside aria-label={`${skill.name} 详情`} className="sw-inspector">
        {/* Inspector Header */}
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="grid min-w-0 gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold tracking-[-0.01em] [overflow-wrap:anywhere] text-foreground">
                {skill.name}
              </h2>
              {isAuthored ? (
                <Badge
                  variant={skill.version ? "secondary" : "outline"}
                  className={cn(
                    "h-5 px-1.5 text-[11px] font-medium tabular-nums",
                    skill.version &&
                      "border-primary/25 bg-primary/10 text-primary"
                  )}
                >
                  {skill.version ? `V${skill.version}` : "草稿"}
                </Badge>
              ) : (
                <Badge variant="outline" className="h-5 px-1.5 text-[11px]">
                  外部包
                </Badge>
              )}
            </div>
            {(skill.slug || skill.origin) && (
              <div className="flex min-w-0 items-center gap-1">
                <code className="truncate font-mono text-xs text-muted-foreground">
                  {isAuthored ? skill.slug : skill.origin || skill.slug}
                </code>
                <CopyButton
                  value={isAuthored ? skill.slug : skill.origin || skill.slug}
                  label={isAuthored ? "复制标识" : "复制来源"}
                  className="size-6 shrink-0"
                />
              </div>
            )}
          </div>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onClose}
            title="关闭详情（Esc）"
            aria-label="关闭详情"
            className="shrink-0 text-muted-foreground hover:text-foreground"
          >
            <X className="size-4" />
          </Button>
        </div>

        {/* Inspector Action Bar */}
        <div className="flex flex-wrap items-center gap-2 border-b border-border/70 bg-muted/20 px-5 py-2.5">
          {isAuthored && authoredHref && (
            <Button
              size="sm"
              className="h-8 flex-1"
              disabled={busy}
              render={<Link href={authoredHref} />}
            >
              打开编辑器
              <ArrowUpRight className="size-3.5" />
            </Button>
          )}
          {!isAuthored && skill.origin && onCheckUpdate && (
            <Button
              size="sm"
              variant="outline"
              className="h-8 flex-1"
              disabled={busy}
              onClick={onCheckUpdate}
            >
              <GitCompare className="size-3.5" />
              检查来源更新
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            className="h-8"
            disabled={busy || savingTags}
            onClick={() => setEditingTags((v) => !v)}
          >
            <Tag className="size-3.5" />
            {editingTags ? "完成标签" : "管理标签"}
          </Button>
        </div>

        {/* Inspector Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Description */}
          <section className="grid gap-1.5">
            <h3 className="text-xs font-medium text-muted-foreground">说明</h3>
            {skill.description ? (
              <p className="text-[13px] leading-relaxed [overflow-wrap:anywhere] text-foreground">
                {skill.description}
              </p>
            ) : (
              <p className="text-[13px] text-muted-foreground/75">暂无说明。</p>
            )}
          </section>

          {/* Inline Tags */}
          <section className="grid gap-2 border-t border-border/70 pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">
                标签
              </h3>
              {!editingTags && (
                <button
                  type="button"
                  disabled={busy || savingTags}
                  onClick={() => setEditingTags(true)}
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                >
                  <Plus className="size-3" />
                  添加
                </button>
              )}
            </div>

            {tags.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {tags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-card px-2 text-xs text-foreground"
                  >
                    <span>{tag}</span>
                    {editingTags && (
                      <button
                        type="button"
                        disabled={busy || savingTags}
                        aria-label={`移除标签 ${tag}`}
                        onClick={() => void removeTag(tag)}
                        className="rounded-sm text-muted-foreground transition-colors hover:text-destructive"
                      >
                        <X className="size-3" />
                      </button>
                    )}
                  </span>
                ))}
              </div>
            ) : (
              !editingTags && (
                <p className="text-xs text-muted-foreground/75">未设置标签</p>
              )
            )}

            {editingTags && (
              <div className="grid gap-2 rounded-lg border border-border bg-card p-2.5">
                <form
                  className="flex gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void commitAddTag(tagInput)
                  }}
                >
                  <Input
                    autoFocus
                    disabled={busy || savingTags}
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    placeholder="输入标签，回车添加…"
                    className="h-8 flex-1 text-xs"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={busy || savingTags || !tagInput.trim()}
                    className="h-8 px-3"
                  >
                    <Check className="size-3.5" />
                  </Button>
                </form>
                {suggestions.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {suggestions.slice(0, 10).map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        disabled={busy || savingTags}
                        onClick={() => void commitAddTag(tag)}
                        className="inline-flex h-6 items-center gap-1 rounded border border-border/80 bg-muted/40 px-2 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:bg-accent hover:text-foreground"
                      >
                        <Plus className="size-3" />
                        {tag}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Package Files (External Skill) */}
          {!isAuthored && (
            <section className="grid gap-2.5 border-t border-border/70 pt-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <FileCode2 className="size-3.5" />
                  包内文件
                </h3>
                {packageDetail && (
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {packageDetail.files.length} 个文件
                  </span>
                )}
              </div>

              {packageError && (
                <Alert>
                  <AlertDescription className="text-xs">
                    {packageError}
                  </AlertDescription>
                </Alert>
              )}

              {loadingPackage && !packageDetail && (
                <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-4 text-xs text-muted-foreground">
                  <RefreshCw className="size-3.5 animate-spin" />
                  正在读取包内容…
                </div>
              )}

              {packageDetail && (
                <div className="grid gap-2">
                  <div className="flex items-center gap-1.5">
                    <div className="min-w-0 flex-1">
                      <SkillSelect
                        label="选择包内文件"
                        value={packageDetail.file}
                        options={packageDetail.files.map(
                          (f) => [f, f] as const
                        )}
                        disabled={busy || loadingPackage}
                        onChange={onSelectFile}
                      />
                    </div>
                    {!packageDetail.binary && packageDetail.content && (
                      <CopyButton
                        value={packageDetail.content}
                        label="复制文件内容"
                        className="h-9 w-9 shrink-0 border border-border bg-card"
                      />
                    )}
                  </div>

                  {packageDetail.binary ? (
                    <div className="rounded-lg border border-dashed border-border bg-card px-3 py-6 text-center text-xs text-muted-foreground">
                      二进制文件，不支持文本预览。
                    </div>
                  ) : (
                    <pre className="max-h-72 overflow-auto rounded-lg border border-border bg-card p-3 font-mono text-xs leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap text-foreground">
                      {packageDetail.content || "（空文件）"}
                    </pre>
                  )}
                </div>
              )}
            </section>
          )}

          {/* Project Installations */}
          <section className="grid gap-2.5 border-t border-border/70 pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <FolderTree className="size-3.5" />
                项目安装位置
              </h3>
              {usageItems && (
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {usageItems.length} 处
                </span>
              )}
            </div>

            {usageError && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs text-destructive">
                <span className="min-w-0 truncate">{usageError}</span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={onRetryUsage}
                >
                  重试
                </Button>
              </div>
            )}

            {loadingUsage && !usageItems && (
              <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-3 text-xs text-muted-foreground">
                <RefreshCw className="size-3.5 animate-spin" />
                正在检查项目安装…
              </div>
            )}

            {usageItems && usageItems.length === 0 && (
              <div className="flex items-center gap-2 rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
                <Layers className="size-3.5 shrink-0 opacity-70" />
                <span>尚未分发到任何已登记项目</span>
              </div>
            )}

            {usageItems && usageItems.length > 0 && (
              <div className="grid gap-2">
                {usageItems.map((item) => {
                  const badge = getInstallStateBadge(item.state)
                  return (
                    <div
                      key={`${item.projectName}-${item.path}`}
                      className="grid gap-1.5 rounded-lg border border-border bg-card p-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium text-foreground">
                          {item.projectName}
                        </span>
                        <Badge
                          variant={badge.variant}
                          className={cn(
                            "h-5 px-1.5 text-[11px]",
                            badge.className
                          )}
                        >
                          {badge.label}
                        </Badge>
                      </div>
                      <div className="flex items-center justify-between gap-1.5 rounded bg-muted/50 px-2 py-1">
                        <code className="min-w-0 font-mono text-[11px] break-all text-muted-foreground">
                          {item.path}
                        </code>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            title="打开所在目录"
                            aria-label="打开所在目录"
                            className="size-6 text-muted-foreground hover:text-foreground"
                            onClick={() =>
                              void openLocalPath(item.path).catch((e) =>
                                window.alert(String(e))
                              )
                            }
                          >
                            <FolderOpen className="size-3.5" />
                          </Button>
                          <CopyButton
                            value={item.path}
                            label="复制安装路径"
                            className="size-6 shrink-0"
                          />
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        </div>
      </aside>
    </>
  )
}
