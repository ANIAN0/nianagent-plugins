"use client"

import { useState } from "react"
import { Button } from "@/ui/button"
import { CodeMirrorMarkdownSurface } from "./codemirror-markdown-surface"
import { MarkdownHtml } from "./markdown-html"
import { renderCommentMarkdown } from "./markdown-renderer"

export function MarkdownPreview({ text }: { text: string }) {
  return <MarkdownHtml html={renderCommentMarkdown(text)} />
}

export function MarkdownEditor({
  value,
  onChange,
  ariaLabel,
  placeholder,
  defaultMode,
  minHeightClass,
  disabled = false,
}: {
  value: string
  onChange: (text: string) => void
  ariaLabel: string
  placeholder?: string
  disabled?: boolean
  defaultMode?: "split"
  minHeightClass?: string
}) {
  const [preview, setPreview] = useState(defaultMode === "split")
  return (
    <div className="space-y-2">
      <Button
        variant="outline"
        size="sm"
        type="button"
        aria-pressed={preview}
        onClick={() => setPreview(!preview)}
      >
        预览
      </Button>
      <div
        className={`grid min-w-0 gap-3 ${minHeightClass ?? "h-72"} ${preview ? "grid-rows-2 lg:grid-cols-2 lg:grid-rows-1" : "grid-rows-1"}`}
      >
        <div className="min-h-0 min-w-0 overflow-hidden rounded-lg border">
          <CodeMirrorMarkdownSurface
            value={value}
            onChange={onChange}
            disabled={disabled}
            ariaLabel={ariaLabel}
            placeholder={placeholder}
          />
        </div>
        {preview && (
          <div className="min-h-0 min-w-0 overflow-auto rounded-lg border bg-muted/20 p-3 wrap-anywhere">
            <MarkdownPreview text={value} />
          </div>
        )}
      </div>
    </div>
  )
}
