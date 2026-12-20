"use client"

import { useEffect, useRef, useState } from "react"
import { Button } from "@/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import { Input } from "@/ui/input"
import { Textarea } from "@/ui/textarea"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/ui/select"
import { api, type SkillDetail } from "./api"

export type PromptDialogConfig = {
  title: string
  label: string
  placeholder: string
  defaultValue?: string
  confirmLabel?: string
  destructive?: boolean
  onConfirm: (value: string) => Promise<boolean>
}

export function CreateSkillDialog({
  standalone = false,
  initialName,
  open,
  onOpenChange,
  onSubmit,
  error,
}: {
  standalone?: boolean
  initialName: string
  error: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onSubmit: (payload: {
    slug: string
    name: string
    description: string
    reason: string
  }) => Promise<boolean>
}) {
  const [slug, setSlug] = useState("")
  const [name, setName] = useState(initialName)
  const [description, setDescription] = useState("")
  const [reason, setReason] = useState("初始化 Skill")
  const [pending, setPending] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const leaving = useRef(false)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const keepButton = useRef<HTMLButtonElement>(null)
  const dirty =
    name !== initialName ||
    Boolean(slug || description) ||
    reason !== "初始化 Skill"
  useEffect(() => {
    if (!open || !dirty || pending) return
    const beforeLeave = (event: BeforeUnloadEvent) => {
      if (leaving.current) return
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", beforeLeave)
    return () => window.removeEventListener("beforeunload", beforeLeave)
  }, [open, dirty, pending])
  useEffect(() => {
    if (confirmDiscard) keepButton.current?.focus()
  }, [confirmDiscard])
  const keepEditing = () => {
    setConfirmDiscard(false)
    requestAnimationFrame(() => cancelButton.current?.focus())
  }
  const requestCancel = () => {
    if (pending) return
    if (confirmDiscard) keepEditing()
    else if (dirty) setConfirmDiscard(true)
    else onOpenChange(false)
  }
  const discardActions = (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground">
        放弃后，本次填写的内容将被清除。
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button ref={keepButton} variant="outline" onClick={keepEditing}>
          继续填写
        </Button>
        <Button
          variant="destructive"
          onClick={() => {
            leaving.current = true
            onOpenChange(false)
          }}
        >
          放弃填写
        </Button>
      </div>
    </div>
  )
  const normalizedSlug = slug.trim().toLowerCase()
  const validSlug = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]?$/.test(normalizedSlug)
  const invalidSlug = Boolean(slug) && !validSlug
  const canSubmit =
    Boolean(validSlug && name.trim() && description.trim()) && !pending

  const handleConfirm = async () => {
    if (!canSubmit) return
    setPending(true)
    try {
      const saved = await onSubmit({
        slug: normalizedSlug,
        name: name.trim(),
        description: description.trim(),
        reason: reason.trim() || "初始化 Skill",
      })
      if (!saved) return
      setSlug("")
      setName("")
      setDescription("")
      setReason("初始化 Skill")
    } finally {
      setPending(false)
    }
  }

  const fields = (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        void handleConfirm()
      }}
    >
      <div
        className={`grid min-w-0 items-start gap-4 p-1 sm:grid-cols-2 ${standalone ? "" : "max-h-[58dvh] overflow-auto"}`}
      >
        <label className="grid gap-2">
          <span className="skill-label">显示名称</span>
          <Input
            disabled={pending}
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：接口契约审查"
          />
        </label>
        <label className="grid gap-2">
          <span className="skill-label">英文标识</span>
          <Input
            disabled={pending}
            required
            autoCapitalize="none"
            spellCheck={false}
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            aria-label="英文标识"
            aria-invalid={invalidSlug}
            aria-describedby="skill-slug-help"
            placeholder="api-contract-review"
            className="font-mono"
          />
          <span
            id="skill-slug-help"
            className="sw-field-help"
            data-error={invalidSlug}
          >
            <span>
              {invalidSlug
                ? "标识格式无效。请用字母或数字开头，长度 1–64，可含连字符。"
                : "字母自动转为小写，可含数字和连字符。"}
            </span>
            <span>{normalizedSlug.length}/64</span>
          </span>
        </label>
        <label className="grid gap-2 sm:col-span-2">
          <span className="skill-label">触发描述</span>
          <Textarea
            disabled={pending}
            required
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="描述何时应该使用这个 Skill"
            rows={3}
          />
        </label>
        <label className="grid gap-2 sm:col-span-2">
          <span className="skill-label">创建原因（可选）</span>
          <Input
            disabled={pending}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
      </div>
      {error && (
        <p role="alert" className="text-xs break-all text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2 border-t pt-4">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending}
          ref={cancelButton}
          onClick={requestCancel}
        >
          取消
        </Button>
        <Button type="submit" size="sm" disabled={!canSubmit}>
          {pending ? "创建中…" : "创建草稿"}
        </Button>
      </div>
    </form>
  )
  if (standalone)
    return (
      <main className="sw-create">
        <section className="sw-create-sheet">
          <header className="sw-create-intro">
            <h1 className="text-2xl font-semibold">新建 Skill</h1>
            <div className="sw-draft-preview" aria-label="草稿预览">
              <code>{normalizedSlug ? normalizedSlug + "/" : ""}SKILL.md</code>
              <strong>{name.trim() || "未命名草稿"}</strong>
              <p>
                {description.trim() || "填写名称与触发描述，即可预览草稿。"}
              </p>
            </div>
          </header>
          {fields}
          {confirmDiscard && (
            <Dialog
              open
              onOpenChange={(next) => {
                if (!next) keepEditing()
              }}
            >
              <DialogContent className="sw-dialog sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>放弃这份草稿？</DialogTitle>
                </DialogHeader>
                {discardActions}
              </DialogContent>
            </Dialog>
          )}
        </section>
      </main>
    )
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) requestCancel()
      }}
    >
      <DialogContent className="sw-dialog sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {confirmDiscard ? "放弃这份草稿？" : "新建 Skill"}
          </DialogTitle>
        </DialogHeader>
        {confirmDiscard ? discardActions : fields}
      </DialogContent>
    </Dialog>
  )
}

export function ExportSkillDialog({
  detail,
  onClose,
  onExported,
}: {
  detail: SkillDetail
  onClose: () => void
  onExported: (notice: string) => void
}) {
  const [targetDir, setTargetDir] = useState(detail.skill.exportDir)
  const [version, setVersion] = useState("0")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const parent = targetDir.trim()
  const separator = parent.includes("\\") ? "\\" : "/"
  const skillDir = parent
    ? parent.replace(/[/\\]+$/, "") + separator + detail.skill.slug
    : detail.skill.slug

  const handleExport = async () => {
    if (!parent || pending) return
    setPending(true)
    setError("")
    try {
      const result = await api<{
        skillDir: string
        cleanupPending: boolean
        backupPath?: string
      }>("/api/skills/" + encodeURIComponent(detail.skill.id) + "/export", {
        method: "POST",
        body: JSON.stringify({
          targetDir: parent,
          revision: detail.skill.revision,
          versionNumber: Number(version),
        }),
      })
      const cleanup = result.cleanupPending
        ? "。已保留待核对的目录：" + result.backupPath
        : "。"
      onExported("已导出至 " + result.skillDir + cleanup)
      onClose()
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
    >
      <DialogContent className="sw-dialog sm:max-w-md">
        <DialogHeader>
          <DialogTitle>导出 Skill</DialogTitle>
          <DialogDescription>
            将整体替换目标目录，清除选定版本中不存在的文件。
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex min-w-0 flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            void handleExport()
          }}
        >
          <label htmlFor="export-version" className="skill-label">
            导出版本
          </label>
          <Select value={version} onValueChange={setVersion} disabled={pending}>
            <SelectTrigger id="export-version" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="0">当前草稿</SelectItem>
                {detail.versions.map(({ versionNumber }) => (
                  <SelectItem key={versionNumber} value={String(versionNumber)}>
                    V{versionNumber}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <label htmlFor="export-parent" className="skill-label">
            导出父目录
          </label>
          <Input
            id="export-parent"
            placeholder="导出父目录绝对路径"
            value={targetDir}
            disabled={pending}
            onChange={(event) => setTargetDir(event.target.value)}
          />
          {parent && (
            <p className="text-xs break-all text-muted-foreground">
              {skillDir}
            </p>
          )}
          {error && (
            <p role="alert" className="text-xs break-all text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={onClose}
            >
              取消
            </Button>
            <Button type="submit" size="sm" disabled={!parent || pending}>
              {pending ? "导出中…" : "导出并替换"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function PromptReasonDialog({
  config,
  error,
  onClose,
}: {
  error: string
  config: PromptDialogConfig | null
  onClose: () => void
}) {
  const [value, setValue] = useState(() => config?.defaultValue ?? "")

  const [pending, setPending] = useState(false)
  const handleSubmit = async () => {
    const trimmed = value.trim()
    if (pending || !trimmed || !config) return
    setPending(true)
    try {
      if (await config.onConfirm(trimmed)) onClose()
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog
      open={Boolean(config)}
      onOpenChange={(open) => !open && !pending && onClose()}
    >
      <DialogContent className="sw-dialog sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{config?.title}</DialogTitle>
        </DialogHeader>
        <label htmlFor="skill-action-reason" className="skill-label">
          {config?.label}
        </label>
        <Input
          id="skill-action-reason"
          disabled={pending}
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault()
              handleSubmit()
            }
          }}
          placeholder={config?.placeholder}
          className="h-8 text-xs"
        />
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="button"
            size="sm"
            variant={config?.destructive ? "destructive" : "default"}
            disabled={pending || !value.trim()}
            onClick={handleSubmit}
          >
            {pending ? "处理中…" : config?.confirmLabel || "确认"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ConfirmDeleteSkillDialog({
  error,
  skillName,
  onClose,
  onConfirm,
}: {
  error: string
  skillName: string | null
  onClose: () => void
  onConfirm: () => Promise<boolean>
}) {
  const [pending, setPending] = useState(false)
  return (
    <Dialog
      open={Boolean(skillName)}
      onOpenChange={(open) => !open && !pending && onClose()}
    >
      <DialogContent className="sw-dialog sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>删除 Skill</DialogTitle>
        </DialogHeader>
        <p className="text-xs leading-relaxed text-muted-foreground">
          确定要删除「
          <span className="font-medium text-foreground">{skillName}</span>
          」及其全部版本和历史记录吗？此操作不可撤销。
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={pending}
            onClick={async () => {
              setPending(true)
              try {
                if (await onConfirm()) onClose()
              } finally {
                setPending(false)
              }
            }}
          >
            {pending ? "删除中…" : "确认删除"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
