"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands"
import { markdown, markdownLanguage } from "@codemirror/lang-markdown"
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language"
import { languages } from "@codemirror/language-data"
import { EditorState, Compartment } from "@codemirror/state"
import { EditorView, keymap, placeholder as cmPlaceholder } from "@codemirror/view"
import { tags } from "@lezer/highlight"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { WorkbenchSegmented } from "@/ui/workbench-shell"
import { renderCommentMarkdown } from "../markdown-renderer"
import { markdownReaderStyles } from "../readers/markdown"

type EditorMode = "edit" | "split" | "preview"

const markdownHighlightStyle = HighlightStyle.define([
  { tag: tags.heading1, fontWeight: "700", fontSize: "1.2em", color: "var(--foreground)" },
  { tag: tags.heading2, fontWeight: "600", fontSize: "1.1em", color: "var(--foreground)" },
  { tag: tags.heading3, fontWeight: "600", color: "var(--foreground)" },
  { tag: tags.strong, fontWeight: "700", color: "var(--foreground)" },
  { tag: tags.emphasis, fontStyle: "italic", color: "var(--foreground)" },
  { tag: tags.strikethrough, textDecoration: "line-through", color: "var(--muted-foreground)" },
  { tag: tags.link, color: "var(--primary)", textDecoration: "underline" },
  { tag: tags.url, color: "var(--muted-foreground)" },
  { tag: tags.quote, color: "var(--muted-foreground)", fontStyle: "italic" },
  { tag: tags.monospace, color: "var(--primary)", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" },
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
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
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

function CodeMirrorMarkdownSurface({
  value,
  disabled,
  onChange,
}: {
  value: string
  disabled: boolean
  onChange: (next: string) => void
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const editableCompartmentRef = useRef<Compartment | null>(null)
  const onChangeRef = useRef(onChange)

  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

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
        cmPlaceholder("# 标题\n\n在此输入 Markdown 内容…"),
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
    return () => {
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
      aria-label="Markdown 正文编辑"
      className="h-full min-h-0 w-full flex-1 overflow-hidden bg-card"
    />
  )
}

export function MarkdownEditor({
  initialMarkdown,
  saving,
  onSave,
  onCancel,
}: {
  initialMarkdown: string
  saving: boolean
  onSave: (markdown: string, summary: string) => Promise<void>
  onCancel: () => void
}) {
  const [content, setContent] = useState(initialMarkdown)
  const [summary, setSummary] = useState("")
  const [mode, setMode] = useState<EditorMode>("split")

  const previewHtml = useMemo(
    () => renderCommentMarkdown(content),
    [content]
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex flex-wrap items-center gap-2 border-b bg-card px-4 py-2.5">
        <Input
          aria-label="版本说明"
          placeholder="版本更新说明（可选）…"
          className="h-8 max-w-xs text-xs"
          value={summary}
          disabled={saving}
          onChange={(event) => setSummary(event.target.value)}
        />
        <WorkbenchSegmented
          ariaLabel="编辑视图模式"
          value={mode}
          onChange={setMode}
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
            disabled={saving}
            onClick={onCancel}
          >
            取消
          </Button>
          <Button
            type="button"
            disabled={saving || !content.trim()}
            onClick={() => void onSave(content, summary.trim())}
          >
            {saving ? "发布中…" : "发布新版本"}
          </Button>
        </div>
      </div>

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
              disabled={saving}
              onChange={setContent}
            />
          </div>
        )}
        {mode !== "edit" && (
          <div className="min-h-0 flex-1 overflow-auto bg-card px-8 py-6">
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
