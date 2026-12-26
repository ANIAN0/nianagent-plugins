"use client"

import { useNoteResources } from "../comment-markdown"
import { MarkdownHtml } from "@/workbench/markdown-html"
import { CodeMirrorMarkdownSurface } from "@/workbench/codemirror-markdown-surface"
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react"
import type { EditorView } from "@codemirror/view"
import {
  Bold,
  Code,
  FileCode2,
  Heading2,
  Italic,
  Link2,
  List,
  Quote,
} from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { WorkbenchSegmented } from "@/ui/workbench-shell"
import { renderCommentMarkdown } from "@/workbench/markdown-renderer"
import { markdownReaderStyles } from "../readers/markdown"
import { useBackup } from "../use-editor-draft-guard"

type EditorMode = "edit" | "split" | "preview"

type FormatTool = {
  id: string
  label: string
  icon: ComponentType<{ className?: string }>
  apply: (view: EditorView) => void
}

function wrapSelection(
  view: EditorView,
  before: string,
  after: string,
  placeholder: string
) {
  const { from, to } = view.state.selection.main
  const selected = view.state.sliceDoc(from, to)
  const inner = selected || placeholder
  const insert = `${before}${inner}${after}`
  view.dispatch({
    changes: { from, to, insert },
    selection: {
      anchor: from + before.length,
      head: from + before.length + inner.length,
    },
  })
  view.focus()
}

function prefixLine(view: EditorView, prefix: string) {
  const { from } = view.state.selection.main
  const line = view.state.doc.lineAt(from)
  const insert = line.text.startsWith(prefix)
    ? line.text.slice(prefix.length)
    : `${prefix}${line.text}`
  view.dispatch({
    changes: { from: line.from, to: line.to, insert },
    selection: { anchor: line.from + insert.length },
  })
  view.focus()
}

const FORMAT_TOOLS: FormatTool[] = [
  {
    id: "h2",
    label: "二级标题",
    icon: Heading2,
    apply: (view) => prefixLine(view, "## "),
  },
  {
    id: "bold",
    label: "加粗",
    icon: Bold,
    apply: (view) => wrapSelection(view, "**", "**", "加粗文本"),
  },
  {
    id: "italic",
    label: "斜体",
    icon: Italic,
    apply: (view) => wrapSelection(view, "*", "*", "斜体文本"),
  },
  {
    id: "code",
    label: "行内代码",
    icon: Code,
    apply: (view) => wrapSelection(view, "`", "`", "code"),
  },
  {
    id: "codeblock",
    label: "代码块",
    icon: FileCode2,
    apply: (view) => wrapSelection(view, "\n```\n", "\n```\n", "// code"),
  },
  {
    id: "quote",
    label: "引用",
    icon: Quote,
    apply: (view) => prefixLine(view, "> "),
  },
  {
    id: "list",
    label: "无序列表",
    icon: List,
    apply: (view) => prefixLine(view, "- "),
  },
  {
    id: "link",
    label: "插入链接",
    icon: Link2,
    apply: (view) => wrapSelection(view, "[", "](https://)", "链接文字"),
  },
]

export function MarkdownEditor({
  revision,
  versionId,
  initialMarkdown,
  draftStorageKey,
  saving,
  deletedExternally,
  onDirtyChange,
  onSave,
  onCancel,
}: {
  revision?: string
  versionId?: string
  initialMarkdown: string
  draftStorageKey: string
  saving: boolean
  deletedExternally: boolean
  onDirtyChange?: (dirty: boolean) => void
  onSave: (markdown: string, summary: string) => Promise<boolean>
  onCancel: () => void
}) {
  const [content, setContent] = useState(initialMarkdown)
  const [summary, setSummary] = useState("")
  const [preferredMode, setPreferredMode] = useState<EditorMode | null>(null)
  const [wide, setWide] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(min-width: 64rem)").matches
  )
  useEffect(() => {
    const query = window.matchMedia("(min-width: 64rem)")
    const update = () => setWide(query.matches)
    query.addEventListener("change", update)
    return () => query.removeEventListener("change", update)
  }, [])
  const mode = preferredMode ?? (wide ? "split" : "edit")
  const dirty = content !== initialMarkdown || summary.trim() !== ""
  const {
    candidate: recoverableDraft,
    choose,
    status,
  } = useBackup(draftStorageKey, revision ?? "empty", dirty, content, summary, deletedExternally)
  const viewRef = useRef<EditorView | null>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const syncingScrollRef = useRef<"editor" | "preview" | null>(null)

  const readOnly = saving || Boolean(recoverableDraft)

  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  useEffect(() => {
    return () => {
      onDirtyChange?.(false)
    }
  }, [onDirtyChange])

  const handleSave = useCallback(async () => {
    if (deletedExternally || readOnly || !content.trim()) return
    await onSave(content, summary.trim())
  }, [deletedExternally, readOnly, content, summary, onSave])

  // Ctrl/Cmd + S 快捷保存
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault()
        void handleSave()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [handleSave])

  const resources = useNoteResources(versionId, revision)
  const previewHtml = useMemo(() => renderCommentMarkdown(content), [content])

  const handleEditorScrollRatio = useCallback((ratio: number) => {
    const preview = previewRef.current
    if (!preview || syncingScrollRef.current === "preview") return
    syncingScrollRef.current = "editor"
    const max = preview.scrollHeight - preview.clientHeight
    if (max > 0) preview.scrollTop = ratio * max
    requestAnimationFrame(() => {
      if (syncingScrollRef.current === "editor") syncingScrollRef.current = null
    })
  }, [])

  const handlePreviewScroll = useCallback(() => {
    const preview = previewRef.current
    const view = viewRef.current
    if (!preview || !view || syncingScrollRef.current === "editor") return
    const maxPreview = preview.scrollHeight - preview.clientHeight
    const maxEditor = view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight
    if (maxPreview <= 0 || maxEditor <= 0) return
    syncingScrollRef.current = "preview"
    view.scrollDOM.scrollTop = (preview.scrollTop / maxPreview) * maxEditor
    requestAnimationFrame(() => {
      if (syncingScrollRef.current === "preview")
        syncingScrollRef.current = null
    })
  }, [])

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex flex-wrap items-center gap-2 border-b bg-card px-3 py-2 sm:px-4">
        <Input
          aria-label="修改说明"
          placeholder="修改说明（可选）…"
          className="h-8 min-w-36 flex-1 basis-40 text-xs md:max-w-xs"
          value={summary}
          disabled={readOnly}
          onChange={(event) => setSummary(event.target.value)}
        />
        <WorkbenchSegmented<EditorMode>
          ariaLabel="编辑视图模式"
          value={mode}
          onChange={setPreferredMode}
          options={[
            { value: "edit", label: "编辑" },
            { value: "split", label: "分栏" },
            { value: "preview", label: "预览" },
          ]}
        />
        <div className="ml-auto flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            className="px-2 text-xs"
            disabled={saving}
            onClick={onCancel}
          >
            {deletedExternally ? "放弃退出" : "取消"}
          </Button>
          {deletedExternally ? (
            <Button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(content)
                } catch {
                  window.alert("复制失败，请检查浏览器剪贴板权限。")
                }
              }}
            >
              复制正文
            </Button>
          ) : (
            <Button
              type="button"
              className="px-2 text-xs"
              title="保存工作稿 (Ctrl+S)"
              disabled={readOnly || !content.trim()}
              onClick={() => void handleSave()}
            >
              {saving ? "保存中…" : "保存工作稿"}
            </Button>
          )}
        </div>
      </div>

      {mode !== "preview" && (
        <div
          role="toolbar"
          aria-label="Markdown 格式工具栏"
          className="flex flex-wrap items-center gap-0.5 border-b bg-muted/30 px-4 py-1"
        >
          {FORMAT_TOOLS.map((tool) => {
            const Icon = tool.icon
            return (
              <Button
                key={tool.id}
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={tool.label}
                title={tool.label}
                disabled={readOnly}
                onClick={() => viewRef.current && tool.apply(viewRef.current)}
              >
                <Icon className="size-3.5" />
              </Button>
            )
          })}
          <span className="ml-auto hidden text-[11px] text-muted-foreground sm:inline">
            {deletedExternally ? "无法保存" : "Ctrl+S 保存"}{dirty ? " · 未保存" : ""}
          </span>
        </div>
      )}

      {status && (
        <p role="status" className="px-4 text-xs">
          {status}
        </p>
      )}
      {recoverableDraft && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 border-b bg-amber-500/10 px-4 py-1.5 text-xs text-amber-800 dark:text-amber-300"
        >
          <details className="min-w-0 flex-1">
            <summary>
              {recoverableDraft.revision !== revision
                ? "工作稿已变化，请对照后恢复到编辑器，再合并保存。"
                : "发现未保存内容，查看草稿"}{" "}
              · {new Date(recoverableDraft.updatedAt).toLocaleString()}
            </summary>
            <div className="grid max-h-60 overflow-auto break-all whitespace-pre-wrap md:grid-cols-2">
              <div>
                本地草稿
                <hr />
                {recoverableDraft.content}
              </div>
              <div>
                当前正文
                <hr />
                {initialMarkdown}
              </div>
            </div>
          </details>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                setContent(recoverableDraft.content)
                setSummary(recoverableDraft.summary ?? "")
                choose(true)
              }}
            >
              恢复草稿
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                choose(false)
              }}
            >
              丢弃
            </Button>
          </div>
        </div>
      )}

      <div
        className={
          mode === "split"
            ? "grid min-h-0 flex-1 grid-cols-1 divide-y lg:grid-cols-2 lg:divide-x lg:divide-y-0"
            : "flex min-h-0 flex-1 flex-col"
        }
      >
        {mode !== "preview" && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <CodeMirrorMarkdownSurface
              value={content}
              disabled={readOnly}
              onChange={setContent}
              onViewReady={(view) => {
                viewRef.current = view
                if (view && !recoverableDraft) {
                  if (
                    initialMarkdown === content &&
                    /^# [^\n]+\n\n$/.test(content)
                  ) {
                    view.dispatch({
                      selection: { anchor: view.state.doc.length },
                    })
                  }
                  view.focus()
                }
              }}
              onScrollRatio={
                mode === "split" ? handleEditorScrollRatio : undefined
              }
            />
          </div>
        )}
        {mode !== "edit" && (
          <div
            ref={previewRef}
            data-image-gallery=""
            onScroll={mode === "split" ? handlePreviewScroll : undefined}
            className="min-h-0 flex-1 overflow-auto bg-card px-8 py-6"
          >
            <div className="v2-block mx-auto max-w-3xl pb-12">
              {content.trim() ? (
                <MarkdownHtml
                  {...resources}
                  html={previewHtml}
                />
              ) : (
                <p className="text-sm text-muted-foreground">暂无预览内容</p>
              )}
            </div>
            <style>{markdownReaderStyles}</style>
          </div>
        )}
      </div>
    </div>
  )
}
