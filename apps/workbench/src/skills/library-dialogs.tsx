"use client"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import { Button } from "@/ui/button"
import { Badge } from "@/ui/badge"
import { Input } from "@/ui/input"
import { Alert, AlertDescription } from "@/ui/alert"
import {
  Download,
  FileCode2,
  FolderTree,
  GitCompare,
  Package,
  Plus,
  Tag,
  X,
} from "lucide-react"
import { CopyButton, SkillSelect } from "./skill-controls"
import { SkillLoading } from "./skill-loading"

export type UsageItem = {
  projectName: string
  path: string
  resolved: string
  state: string
}

export type UpdatePlan = {
  previewId: string
  changes: string[]
  local: string[]
  affected: string[]
  conflicts: string[]
}

export type PackageDetail = {
  files: string[]
  file: string
  content: string
  binary: boolean
}

export function getInstallStateBadge(state: string): {
  label: string
  className: string
  variant: "outline" | "secondary" | "destructive"
} {
  const labels: Record<string, string> = {
    local: "本地目录",
    copy: "历史副本",
    sharedLink: "共享链接",
    source: "共享源",
    broken: "断链",
    unknownLink: "外部链接",
    redirected: "已改向",
    missing: "已缺失",
    missingManifest: "缺少说明文件",
    unreadable: "无法读取",
  }
  const label = labels[state] || state
  if (["broken", "missing", "missingManifest", "unreadable"].includes(state)) {
    return { label, variant: "destructive", className: "" }
  }
  if (state === "sharedLink" || state === "source") {
    return {
      label,
      variant: "secondary",
      className:
        "bg-status-success/12 text-status-success border-status-success/25",
    }
  }
  if (state === "unknownLink" || state === "redirected") {
    return {
      label,
      variant: "secondary",
      className:
        "bg-status-warning/15 text-status-warning border-status-warning/25",
    }
  }
  return { label, variant: "outline", className: "" }
}

function parseTags(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean)
    ),
  ]
}

export function EditTagsDialog({
  skillName,
  value,
  allTags,
  busy,
  onChange,
  onSave,
  onClose,
}: {
  skillName: string
  value: string
  allTags: string[]
  busy: boolean
  onChange: (next: string) => void
  onSave: (tags: string[]) => void
  onClose: () => void
}) {
  const parsed = parseTags(value)
  const suggestions = allTags.filter((t) => !parsed.includes(t))

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sw-dialog sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <Tag className="size-4 text-primary" />
            编辑「{skillName}」标签
          </DialogTitle>
          <DialogDescription>
            使用逗号分隔多个标签，可用于在库列表中快速筛选。
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (!busy) onSave(parsed)
          }}
        >
          <div className="grid gap-2">
            <Input
              autoFocus
              disabled={busy}
              aria-label="标签，以逗号分隔"
              placeholder="例如：frontend, react, workflow"
              className="h-9 text-xs"
              value={value}
              onChange={(e) => onChange(e.target.value)}
            />
            {parsed.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {parsed.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-muted/50 px-2 text-xs text-foreground"
                  >
                    <span>{tag}</span>
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`移除标签 ${tag}`}
                      onClick={() =>
                        onChange(parsed.filter((t) => t !== tag).join(", "))
                      }
                      className="rounded-sm text-muted-foreground transition-colors hover:text-destructive"
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
          {suggestions.length > 0 && (
            <div className="grid gap-2 border-t border-border pt-3">
              <span className="text-xs font-medium text-muted-foreground">
                点击添加已有标签
              </span>
              <div className="flex flex-wrap gap-1.5">
                {suggestions.slice(0, 12).map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    disabled={busy}
                    onClick={() => onChange([...parsed, tag].join(", "))}
                    className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-card px-2 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:bg-accent hover:text-foreground"
                  >
                    <Plus className="size-3" />
                    {tag}
                  </button>
                ))}
              </div>
            </div>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={onClose}
            >
              取消
            </Button>
            <Button type="submit" disabled={busy}>
              保存标签
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function UsageDialog({
  skillName,
  items,
  onClose,
}: {
  skillName: string
  items: UsageItem[]
  onClose: () => void
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sw-dialog sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <FolderTree className="size-4 text-primary" />
            「{skillName}」安装位置
          </DialogTitle>
          <DialogDescription>
            {items.length > 0
              ? `已在 ${items.length} 个项目位置检测到此 Skill`
              : "暂无任何已登记项目安装此 Skill"}
          </DialogDescription>
        </DialogHeader>
        {items.length > 0 ? (
          <div className="grid max-h-[52dvh] gap-2.5 overflow-y-auto pr-1">
            {items.map((item) => {
              const badge = getInstallStateBadge(item.state)
              return (
                <div
                  key={`${item.projectName}-${item.path}`}
                  className="grid gap-1.5 rounded-lg border border-border bg-muted/25 p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-foreground">
                      {item.projectName}
                    </span>
                    <Badge variant={badge.variant} className={badge.className}>
                      {badge.label}
                    </Badge>
                  </div>
                  <div className="flex items-center justify-between gap-2 rounded-md bg-background/70 px-2.5 py-1.5">
                    <code className="min-w-0 font-mono text-xs break-all text-muted-foreground">
                      {item.path}
                    </code>
                    <CopyButton value={item.path} label="复制安装路径" />
                  </div>
                  {item.resolved && item.resolved !== item.path && (
                    <div className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
                      <span className="shrink-0">指向：</span>
                      <code className="min-w-0 font-mono break-all">
                        {item.resolved}
                      </code>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
            可前往「分发与预设」将此 Skill 链接到目标项目。
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function UpdatePreviewDialog({
  skillName,
  plan,
  decisions,
  busy,
  onDecisionsChange,
  onRecompare,
  onApply,
  onClose,
}: {
  skillName: string
  plan: UpdatePlan
  decisions: Record<string, string>
  busy: boolean
  onDecisionsChange: (next: Record<string, string>) => void
  onRecompare: () => void
  onApply: () => void
  onClose: () => void
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sw-dialog sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <GitCompare className="size-4 text-primary" />
            更新预览：{skillName}
          </DialogTitle>
          <DialogDescription>
            核对上游变更与本地差异，确认后将更新共享源。
          </DialogDescription>
        </DialogHeader>
        <div className="grid max-h-[56dvh] gap-3 overflow-y-auto pr-1">
          <div className="grid gap-1.5 rounded-lg border border-border bg-muted/20 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-foreground">
                上游变更
              </span>
              <Badge variant="outline">{plan.changes.length} 项</Badge>
            </div>
            {plan.changes.length > 0 ? (
              <ul className="grid gap-1 font-mono text-xs text-muted-foreground">
                {plan.changes.map((line, i) => (
                  <li key={i} className="break-all">
                    {line}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">无上游变更</p>
            )}
          </div>

          <div className="grid gap-1.5 rounded-lg border border-border bg-muted/20 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-foreground">
                本地改动
              </span>
              <Badge variant="outline">{plan.local.length} 项</Badge>
            </div>
            {plan.local.length > 0 ? (
              <ul className="grid gap-1 font-mono text-xs text-muted-foreground">
                {plan.local.map((line, i) => (
                  <li key={i} className="break-all">
                    {line}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">无本地改动</p>
            )}
          </div>

          <div className="grid gap-1.5 rounded-lg border border-border bg-muted/20 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-foreground">
                受影响的项目位置
              </span>
              <Badge variant="outline">{plan.affected.length} 项</Badge>
            </div>
            {plan.affected.length > 0 ? (
              <ul className="grid gap-1 font-mono text-xs text-muted-foreground">
                {plan.affected.map((line, i) => (
                  <li key={i} className="break-all">
                    {line}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">无受影响位置</p>
            )}
          </div>

          {plan.conflicts.length > 0 && (
            <div className="grid gap-2.5 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
              <span className="text-xs font-semibold text-destructive">
                存在 {plan.conflicts.length} 处文件冲突，请选择保留策略
              </span>
              {plan.conflicts.map((path) => (
                <div
                  key={path}
                  className="grid gap-1.5 rounded-md border border-border bg-card p-2.5"
                >
                  <code className="font-mono text-xs break-all text-foreground">
                    {path}
                  </code>
                  <SkillSelect
                    label={"处理冲突：" + path}
                    value={decisions[path] || ""}
                    placeholder="请选择保留版本…"
                    options={[
                      ["local", "保留本地版本"],
                      ["library", "使用上游版本"],
                    ]}
                    disabled={busy}
                    onChange={(value) =>
                      onDecisionsChange({ ...decisions, [path]: value })
                    }
                  />
                </div>
              ))}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            取消
          </Button>
          {plan.conflicts.length > 0 ? (
            <Button
              disabled={busy || plan.conflicts.some((path) => !decisions[path])}
              onClick={onRecompare}
            >
              重新预览
            </Button>
          ) : (
            <Button
              disabled={busy || !plan.changes.length}
              onClick={onApply}
            >
              更新共享源
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function PackageReaderDialog({
  skillName,
  detail,
  fileError,
  reading,
  busy,
  onSelectFile,
  onClose,
}: {
  skillName: string
  detail: PackageDetail
  fileError: string
  reading: boolean
  busy: boolean
  onSelectFile: (path: string) => void
  onClose: () => void
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        variant="reader"
        className="sw-dialog sw-reader max-w-5xl"
      >
        <DialogHeader className="border-b border-border bg-card px-5 py-3.5 pr-12">
          <DialogTitle className="flex items-center gap-2.5 text-base break-all">
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
              <Package className="size-4" />
            </span>
            <span>{skillName}</span>
            <Badge variant="outline" className="ml-1 font-normal">
              {detail.files.length} 个文件
            </Badge>
          </DialogTitle>
        </DialogHeader>
        {fileError && (
          <div className="px-5 pt-3">
            <Alert>
              <AlertDescription>{fileError}</AlertDescription>
            </Alert>
          </div>
        )}
        <div className="grid min-h-0 flex-1 overflow-auto md:grid-cols-[15.5rem_minmax(0,1fr)]">
          <nav
            aria-label="原包文件"
            className="flex max-h-40 flex-col gap-0.5 overflow-y-auto border-b border-border bg-sidebar p-2 md:max-h-[66dvh] md:border-r md:border-b-0"
          >
            {detail.files.map((path) => {
              const active = path === detail.file
              return (
                <Button
                  key={path}
                  variant={active ? "secondary" : "ghost"}
                  disabled={busy}
                  aria-current={active ? "page" : undefined}
                  className="h-auto justify-start gap-2 rounded-md px-2.5 py-1.5 text-left font-mono text-xs break-all whitespace-normal"
                  onClick={() => onSelectFile(path)}
                >
                  <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />
                  <span>{path}</span>
                </Button>
              )
            })}
          </nav>
          <div className="flex min-h-0 flex-col overflow-hidden md:max-h-[66dvh]">
            <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/20 px-5 py-2.5">
              <code className="min-w-0 font-mono text-xs break-all text-muted-foreground">
                {detail.file}
              </code>
              {!reading && !detail.binary && (
                <CopyButton value={detail.content} label="复制文件内容" />
              )}
            </div>
            <div className="min-h-0 flex-1 overflow-auto px-5 py-4 md:px-6">
              {reading ? (
                <SkillLoading label="正在读取文件" shape="document" />
              ) : detail.binary ? (
                <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border p-6">
                  <p className="text-sm text-muted-foreground">
                    此文件为二进制资源，无法直接文本预览。
                  </p>
                  <a
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted"
                    download={detail.file.split(/[\\/]/).pop()}
                    href={"data:application/octet-stream;base64," + detail.content}
                  >
                    <Download className="size-3.5" />
                    下载二进制文件
                  </a>
                </div>
              ) : (
                <pre className="font-mono text-[13px] leading-6 text-foreground [overflow-wrap:anywhere] whitespace-pre-wrap">
                  {detail.content}
                </pre>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
