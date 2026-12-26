"use client"

import { MarkdownHtml } from "@/workbench/markdown-html"
import { useMemo } from "react"
import { renderCommentMarkdown } from "@/workbench/markdown-renderer"
export { safeCommentUrl, renderCommentMarkdown } from "@/workbench/markdown-renderer"
import { cn } from "cn"

import { assetUrl, openLocalPath } from "./v2-api"

export function useNoteResources(versionId?: string, revision?: string) {
  return useMemo(
    () => ({
      resolveAsset: versionId && revision
        ? (path: string) => assetUrl(versionId, revision, path)
        : undefined,
      openLocalPath,
    }),
    [versionId, revision]
  )
}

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
  const resources = useNoteResources(versionId, revision)
  const html = useMemo(() => renderCommentMarkdown(content), [content])
  return (
    <MarkdownHtml
      className={cn("v2-comment-md text-sm leading-relaxed", className)}
      html={html}
      {...resources}
    />
  )
}
