"use client"

import { useMemo } from "react"
import { renderCommentMarkdown } from "./markdown-renderer"
export { safeCommentUrl, renderCommentMarkdown } from "./markdown-renderer"
import { cn } from "cn"

export function CommentMarkdown({
  content,
  className,
}: {
  content: string
  className?: string
}) {
  const html = useMemo(() => renderCommentMarkdown(content), [content])
  return (
    <div
      className={cn("v2-comment-md text-sm leading-relaxed", className)}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
