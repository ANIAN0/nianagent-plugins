"use client"

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react"
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands"
import { markdown, markdownLanguage } from "@codemirror/lang-markdown"
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language"
import { languages } from "@codemirror/language-data"
import { EditorState, Compartment } from "@codemirror/state"
import {
  EditorView,
  keymap,
  placeholder as cmPlaceholder,
} from "@codemirror/view"
import { tags } from "@lezer/highlight"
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
import { renderCommentMarkdown } from "../markdown-renderer"
import { markdownReaderStyles } from "../readers/markdown"
import {
  clearLocalDraft,
  readLocalDraft,
  writeLocalDraft,
} from "../use-editor-draft-guard"

type EditorMode = "edit" | "split" | "preview"

type LocalMarkdownDraft = {
  content: string
  summary: string
  updatedAt: number
}

const markdownHighlightStyle = HighlightStyle.define([
  {
    tag: tags.heading1,
    fontWeight: "700",
    fontSize: "1.2em",
    color: "var(--foreground)",
  },
  {
    tag: tags.heading2,
    fontWeight: "600",
    fontSize: "1.1em",
    color: "var(--foreground)",
  },
  { tag: tags.heading3, fontWeight: "600", color: "var(--foreground)" },
  { tag: tags.strong, fontWeight: "700", color: "var(--foreground)" },
  {
    tag: tags.emphasis,
    fontStyle: "italic",
    color: "var(--foreground)",
  },
  {
    tag: tags.strikethrough,
    textDecoration: "line-through",
    color: "var(--muted-foreground)",
  },
  {
    tag: tags.link,
    color: "var(--primary)",
    textDecoration: "underline",
  },
  { tag: tags.url, color: "var(--muted-foreground)" },
  {
    tag: tags.quote,
    color: "var(--muted-foreground)",
    fontStyle: "italic",
  },
  {
    tag: tags.monospace,
    color: "var(--primary)",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  },
  { tag: tags.keyword, color: "var(--primary)" },
  { tag: tags.string, color: "var(--status-success, #16a34a)" },
  { tag: tags.comment, color: "var(--muted-foreground)" },
  { tag: tags.meta, color: "var(--muted-foreground)" },
])

const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "transparent",
    color: "var(--foreground)",
    fontSize: "14px",
  },
  ".cm-scroller": {
    overflow: "auto",
    fontFamily:
      "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    lineHeight: "1.7",
    padding: "20px 24px",
  },
  ".cm-content": {
    minHeight: "360px",
    caretColor: "var(--primary)",
  },
  ".cm-line": {
    padding: "0",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-selectionBackground, ::selection": {
    backgroundColor: "color-mix(in srgb, var(--primary) 20%, transparent)",
  },
  ".cm-placeholder": {
    color: "var(--muted-foreground)",
  },
})

export function CodeMirrorMarkdownSurface({
  ariaLabel = "Markdown 正文编辑",
  placeholder = "# 标题\n\n在此输入 Markdown 内容…",
  value,
  disabled,
  onChange,
  onViewReady,
  onScrollRatio,
}: {
  ariaLabel?: string
  placeholder?: string
  value: string
  disabled: boolean
  onChange: (next: string) => void
  onViewReady?: (view: EditorView | null) => void
  onScrollRatio?: (ratio: number) => void
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const editableCompartmentRef = useRef<Compartment | null>(null)
  const onChangeRef = useRef(onChange)
  const onScrollRatioRef = useRef(onScrollRatio)

  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  useEffect(() => {
    onScrollRatioRef.current = onScrollRatio
  }, [onScrollRatio])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const editableCompartment = new Compartment()
    editableCompartmentRef.current = editableCompartment

    const state = EditorState.create({
      doc: value,
      extensions: [
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        syntaxHighlighting(markdownHighlightStyle),
        EditorView.lineWrapping,
        editorTheme,
        EditorView.contentAttributes.of({ "aria-label": ariaLabel }),
        cmPlaceholder(placeholder),
        editableCompartment.of(EditorView.editable.of(!disabled)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString())
          }
        }),
      ],
    })

    const view = new EditorView({ state, parent: host })
    viewRef.current = view
    onViewReady?.(view)

    const scroller = view.scrollDOM
    const handleScroll = () => {
      const max = scroller.scrollHeight - scroller.clientHeight
      if (max > 0) onScrollRatioRef.current?.(scroller.scrollTop / max)
    }
    scroller.addEventListener("scroll", handleScroll, { passive: true })

    return () => {
      scroller.removeEventListener("scroll", handleScroll)
      onViewReady?.(null)
      view.destroy()
      viewRef.current = null
      editableCompartmentRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const view = viewRef.current
    const compartment = editableCompartmentRef.current
    if (!view || !compartment) return
    view.dispatch({
      effects: compartment.reconfigure(EditorView.editable.of(!disabled)),
    })
  }, [disabled])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      })
    }
  }, [value])

  return (
    <div
      ref={hostRef}
      className="h-full min-h-0 w-full flex-1 overflow-hidden bg-card"
    />
  )
}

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
  initialMarkdown,
  draftStorageKey,
  saving,
  onDirtyChange,
  onSave,
  onCancel,
}: {
  initialMarkdown: string
  draftStorageKey?: string
  saving: boolean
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
  const [recoverableDraft, setRecoverableDraft] =
    useState<LocalMarkdownDraft | null>(() => {
      if (!draftStorageKey) return null
      const cached = readLocalDraft<LocalMarkdownDraft>(draftStorageKey)
      if (
        cached &&
        typeof cached.content === "string" &&
        typeof cached.summary === "string" &&
        (cached.content !== initialMarkdown || Boolean(cached.summary?.trim()))
      ) {
        return cached
      }
      return null
    })

  const viewRef = useRef<EditorView | null>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const syncingScrollRef = useRef<"editor" | "preview" | null>(null)

  const readOnly = saving || Boolean(recoverableDraft)
  const dirty = content !== initialMarkdown || summary.trim() !== ""

  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  useEffect(() => {
    return () => {
      onDirtyChange?.(false)
    }
  }, [onDirtyChange])

  // 自动暂存到本地，避免意外关闭丢稿
  useEffect(() => {
    if (!draftStorageKey || recoverableDraft) return
    if (!dirty) {
      clearLocalDraft(draftStorageKey)
      return
    }
    const timer = window.setTimeout(() => {
      writeLocalDraft<LocalMarkdownDraft>(draftStorageKey, {
        content,
        summary,
        updatedAt: Date.now(),
      })
    }, 500)
    return () => window.clearTimeout(timer)
  }, [draftStorageKey, content, summary, dirty, recoverableDraft])

  const handleSave = useCallback(async () => {
    if (readOnly || !content.trim()) return
    if (!(await onSave(content, summary.trim()))) return
    if (draftStorageKey) clearLocalDraft(draftStorageKey)
  }, [readOnly, content, summary, onSave, draftStorageKey])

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
            取消
          </Button>
          <Button
            type="button"
            className="px-2 text-xs"
            title="保存工作稿 (Ctrl+S)"
            disabled={readOnly || !content.trim()}
            onClick={() => void handleSave()}
          >
            {saving ? "保存中…" : "保存工作稿"}
          </Button>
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
            Ctrl+S 保存{dirty ? " · 未保存" : ""}
          </span>
        </div>
      )}

      {recoverableDraft && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 border-b bg-amber-500/10 px-4 py-1.5 text-xs text-amber-800 dark:text-amber-300"
        >
          <span>检测到上次未保存的本地草稿，是否恢复？</span>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                setContent(recoverableDraft.content)
                setSummary(recoverableDraft.summary ?? "")
                setRecoverableDraft(null)
              }}
            >
              恢复草稿
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                if (draftStorageKey) clearLocalDraft(draftStorageKey)
                setRecoverableDraft(null)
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
            onScroll={mode === "split" ? handlePreviewScroll : undefined}
            className="min-h-0 flex-1 overflow-auto bg-card px-8 py-6"
          >
            <div className="v2-block mx-auto max-w-3xl pb-12">
              {content.trim() ? (
                <div dangerouslySetInnerHTML={{ __html: previewHtml }} />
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
