"use client"

import { useEffect, useRef } from "react"
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands"
import { markdown, markdownLanguage } from "@codemirror/lang-markdown"
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language"
import { languages } from "@codemirror/language-data"
import { Annotation, Compartment, EditorState, Transaction } from "@codemirror/state"
import {
  EditorView,
  keymap,
  placeholder as cmPlaceholder,
} from "@codemirror/view"
import { tags } from "@lezer/highlight"

const externalSync = Annotation.define<boolean>()
const editable = new Compartment()
const attributes = new Compartment()

const editingMode = (disabled: boolean) => [
  EditorView.editable.of(!disabled),
  EditorState.readOnly.of(disabled),
]

const editorAttributes = (ariaLabel: string, placeholder: string) => [
  EditorView.contentAttributes.of({ "aria-label": ariaLabel }),
  cmPlaceholder(placeholder),
]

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
  const onViewReadyRef = useRef(onViewReady)
  const onChangeRef = useRef(onChange)
  const onScrollRatioRef = useRef(onScrollRatio)

  useEffect(() => {
    onViewReadyRef.current = onViewReady
  }, [onViewReady])

  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  useEffect(() => {
    onScrollRatioRef.current = onScrollRatio
  }, [onScrollRatio])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const state = EditorState.create({
      doc: value,
      extensions: [
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        syntaxHighlighting(markdownHighlightStyle),
        EditorView.lineWrapping,
        editorTheme,
        attributes.of(editorAttributes(ariaLabel, placeholder)),
        editable.of(editingMode(disabled)),
        EditorView.updateListener.of((update) => {
          if (
            update.transactions.some(
              (tr) => tr.docChanged && !tr.annotation(externalSync)
            )
          ) {
            onChangeRef.current(update.state.doc.toString())
          }
        }),
      ],
    })

    const view = new EditorView({ state, parent: host })
    viewRef.current = view
    onViewReadyRef.current?.(view)

    const scroller = view.scrollDOM
    const handleScroll = () => {
      const max = scroller.scrollHeight - scroller.clientHeight
      if (max > 0) onScrollRatioRef.current?.(scroller.scrollTop / max)
    }
    scroller.addEventListener("scroll", handleScroll, { passive: true })

    return () => {
      scroller.removeEventListener("scroll", handleScroll)
      onViewReadyRef.current?.(null)
      view.destroy()
      viewRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: attributes.reconfigure(editorAttributes(ariaLabel, placeholder)),
    })
  }, [ariaLabel, placeholder])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: editable.reconfigure(editingMode(disabled)),
    })
  }, [disabled])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current !== value) {
      view.dispatch({
        annotations: [externalSync.of(true), Transaction.addToHistory.of(false)],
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
