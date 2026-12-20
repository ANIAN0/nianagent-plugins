"use client"

import { MarkdownHtml } from "./markdown-html"
import { useMemo } from "react"
import { renderCommentMarkdown } from "./markdown-renderer"
export { safeCommentUrl, renderCommentMarkdown } from "./markdown-renderer"
import { cn } from "cn"

export function CommentMarkdown({
  content,
  revision,
  versionId,
  className,
}: {
  content: string
  revision?: string
  versionId?: string
  className?: string
}) {
  const html = useMemo(() => renderCommentMarkdown(content), [content])
  return (
    <MarkdownHtml
      className={cn("v2-comment-md text-sm leading-relaxed", className)}
      html={html}
      versionId={versionId}
      revision={revision}
      allowLocal
    />
  )
}
