"use client"

import { useNoteResources } from "./comment-markdown"
import { MarkdownHtml } from "@/workbench/markdown-html"
import { versionOptionLabel, versionLabel } from "./v2-api"
import type { RefObject } from "react"
import { Button } from "@/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/ui/select"
import { inlineTextDiff, type CompareRow } from "./diff-utils"
import {
  markdownReaderStyles,
  pruneStructuralWhitespace,
  useMarkdownHighlights,
} from "./readers/markdown"
import { BoardReader } from "./readers/board"
import { UiReader } from "./readers/ui"
import {
  CommentComposer,
  ThreadCard,
  type PendingComment,
  type ThreadDetail,
} from "./thread-panel"
import type {
  BoardCanvas,
  BoardDiff,
  UiDiff,
  V2Block,
  V2Thread,
  V2VersionItem,
} from "./v2-api"

export type CompareSide = {
  revision: string
  versionId: string
  sequence: number
  kind: string
  blocks?: V2Block[]
  canvas?: BoardCanvas
  manifest?: { routes: Record<string, string> }
}

export type CompareState = {
  left: CompareSide
  right: CompareSide
  diff?: BoardDiff | UiDiff
}

function InlineDiffStrip({
  leftText,
  rightText,
}: {
  leftText: string
  rightText: string
}) {
  const segments = inlineTextDiff(leftText, rightText)
  if (!segments.some((s) => s.type !== "same")) return null
  return (
    <div
      aria-label="行内文本差异"
      className="mt-1 rounded border border-amber-500/30 bg-amber-500/5 px-2 py-1 text-xs leading-relaxed break-words text-muted-foreground"
    >
      {segments.map((seg, idx) => {
        if (seg.type === "del") {
          return (
            <del
              key={idx}
              className="rounded-xs bg-destructive/15 px-0.5 text-destructive line-through"
            >
              {seg.text}
            </del>
          )
        }
        if (seg.type === "add") {
          return (
            <ins
              key={idx}
              className="rounded-xs bg-emerald-500/15 px-0.5 text-emerald-700 no-underline dark:text-emerald-300"
            >
              {seg.text}
            </ins>
          )
        }
        return <span key={idx}>{seg.text}</span>
      })}
    </div>
  )
}

export function CompareView(props: {
  readOnly?: boolean
  compare: CompareState
  versions: V2VersionItem[]
  rows: CompareRow[]
  leftThreads: V2Thread[]
  rightThreads: V2Thread[]
  details: Record<string, ThreadDetail>
  replyDrafts: Record<string, { body: string; requestKey: string }>
  leftRef: RefObject<HTMLDivElement | null>
  rightRef: RefObject<HTMLDivElement | null>
  onChangeCompare?: (leftVersionId: string, rightVersionId: string) => void
  onSelect: (scope: "left" | "right") => void
  onCommentDocument: (scope: "left" | "right") => void
  onTargetSelect: (
    scope: "left" | "right",
    target: Record<string, unknown>
  ) => void
  onPendingBody: (body: string) => void
  onSubmit: () => Promise<void>
  onCancel: () => void
  onReplyDraft: (threadId: string, body: string) => void
  onReply: (thread: V2Thread) => Promise<boolean | undefined>
  onUpdateReply: (
    threadId: string,
    replyId: string,
    body: string
  ) => Promise<void>
  onDeleteReply: (threadId: string, replyId: string) => Promise<void>
  onDeleteThread: (thread: V2Thread) => Promise<void>
  onToggle: (thread: V2Thread) => Promise<void>
  onJump: (thread: V2Thread) => Promise<void>
  pending: PendingComment | null
}) {
  const { compare, rows } = props
  const resources = {
    left: useNoteResources(compare.left.versionId, compare.left.revision),
    right: useNoteResources(compare.right.versionId, compare.right.revision),
  }
  useMarkdownHighlights(
    props.leftRef,
    compare.left.blocks ?? [],
    props.leftThreads,
    "v2-left-anchor",
    compare.left.revision
  )
  useMarkdownHighlights(
    props.rightRef,
    compare.right.blocks ?? [],
    props.rightThreads,
    "v2-right-anchor",
    compare.right.revision
  )
  const isBoard = compare.left.kind === "board"
  const versionItems = props.versions.map((item) => ({
    value: item.id,
    label: versionOptionLabel(item),
  }))

  const column = (side: "left" | "right") => {
    const ref = side === "left" ? props.leftRef : props.rightRef
    const threads = side === "left" ? props.leftThreads : props.rightThreads
    const currentVersionId = compare[side].versionId
    const otherVersionId =
      side === "left" ? compare.right.versionId : compare.left.versionId

    return (
      <div className="flex min-w-0 flex-col">
        <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
          {props.onChangeCompare && props.versions.length >= 2 ? (
            <Select
              value={currentVersionId}
              items={versionItems}
              onValueChange={(nextId) => {
                if (nextId === currentVersionId) return
                if (side === "left")
                  props.onChangeCompare?.(nextId, otherVersionId)
                else props.onChangeCompare?.(otherVersionId, nextId)
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label={side === "left" ? "左侧对比版本" : "右侧对比版本"}
                className="h-7 max-w-52 bg-card text-xs font-semibold"
              >
                <span>{versionLabel(compare[side].sequence)}</span>
              </SelectTrigger>
              <SelectContent>
                {props.versions.map((item) => (
                  <SelectItem
                    key={item.id}
                    value={item.id}
                    className="max-w-[min(20rem,80vw)] [overflow-wrap:anywhere]"
                    disabled={item.id === otherVersionId}
                  >
                    {versionOptionLabel(item)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <p className="text-sm font-semibold">
              {versionLabel(compare[side].sequence)}
            </p>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={props.readOnly}
            onClick={() => props.onCommentDocument(side)}
          >
            整篇评论
          </Button>
        </div>
        <div
          ref={ref}
          data-image-gallery=""
          className={`min-h-0 flex-1 rounded border bg-card ${
            isBoard || compare.left.kind === "ui"
              ? "overflow-hidden"
              : "overflow-auto p-2"
          }`}
          onMouseUp={() => props.onSelect(side)}
        >
          {compare.left.kind === "ui" ? (
            <div className="flex h-full min-h-96 flex-col">
              <UiReader
                key={compare[side].revision}
                version={{
                  versionId: compare[side].versionId,
                  revision: compare[side].revision,
                  sequence: compare[side].sequence,
                  kind: "ui",
                  manifest: compare[side].manifest,
                }}
                threads={threads}
                containerRef={ref}
                onSelect={() => props.onSelect(side)}
                onTargetSelect={
                  props.readOnly
                    ? undefined
                    : (target) => props.onTargetSelect(side, target)
                }
                compact
              />
            </div>
          ) : isBoard ? (
            <div className="flex h-full min-h-72 flex-col">
              <BoardReader
                version={{
                  versionId: compare[side].versionId,
                  revision: compare[side].revision,
                  sequence: compare[side].sequence,
                  kind: "board",
                  canvas: compare[side].canvas,
                }}
                threads={threads}
                containerRef={ref}
                onSelect={() => props.onSelect(side)}
                onTargetSelect={
                  props.readOnly
                    ? undefined
                    : (target) => props.onTargetSelect(side, target)
                }
                compact
              />
            </div>
          ) : (
            rows.map((row, index) => {
              const block = side === "left" ? row.left : row.right
              const tone =
                row.status === "changed"
                  ? "bg-amber-500/10"
                  : row.status ===
                      (side === "left" ? "left-only" : "right-only")
                    ? "bg-emerald-500/10"
                    : row.status === "same"
                      ? ""
                      : "bg-destructive/10"
              return (
                <div
                  key={index}
                  className={`rounded px-1 ${tone} ${row.status === "same" ? "" : "my-0.5"}`}
                >
                  {block ? (
                    <>
                      <MarkdownHtml
                        {...resources[side]}
                        prepare={pruneStructuralWhitespace}
                        className="v2-block mb-1"
                        data-block={block.index}
                        data-block-kind={block.type}
                        html={block.html}
                      />
                      {side === "right" &&
                        row.status === "changed" &&
                        row.left &&
                        row.right && (
                          <InlineDiffStrip
                            leftText={row.left.text}
                            rightText={row.right.text}
                          />
                        )}
                    </>
                  ) : (
                    <p className="py-2 text-center text-[11px] text-muted-foreground">
                      此版本无对应段落
                    </p>
                  )}
                </div>
              )
            })
          )}
          <style>{markdownReaderStyles}</style>
        </div>
        <div className="mt-1 max-h-40 overflow-auto border-t pt-1">
          {threads.length === 0 ? (
            <p className="px-1 text-[11px] text-muted-foreground">
              本版暂无讨论
            </p>
          ) : (
            threads.map((thread) => (
              <ThreadCard
                readOnly={props.readOnly}
                key={thread.id}
                thread={thread}
                detail={props.details[thread.id]}
                versions={props.versions}
                replyDraft={props.replyDrafts[thread.id]?.body ?? ""}
                onReplyDraft={props.onReplyDraft}
                onReply={props.onReply}
                onUpdateReply={props.onUpdateReply}
                onDeleteReply={props.onDeleteReply}
                onDeleteThread={props.onDeleteThread}
                onToggle={props.onToggle}
                showVersion={false}
                onJump={props.onJump}
              />
            ))
          )}
        </div>
      </div>
    )
  }

  const boardDiff =
    isBoard && props.compare.diff && "contentChanged" in props.compare.diff
      ? props.compare.diff
      : null
  const uiDiff =
    compare.left.kind === "ui" &&
    props.compare.diff &&
    "changed" in props.compare.diff
      ? props.compare.diff
      : null
  const diffGroups: {
    title: string
    tone: string
    items: BoardDiff[keyof BoardDiff]
  }[] = boardDiff
    ? [
        {
          title: "新增",
          tone: "text-emerald-600 dark:text-emerald-400",
          items: boardDiff.added,
        },
        {
          title: "删除",
          tone: "text-red-600 dark:text-red-400",
          items: boardDiff.removed,
        },
        {
          title: "内容变化",
          tone: "text-amber-600 dark:text-amber-400",
          items: boardDiff.contentChanged,
        },
        {
          title: "连接变化",
          tone: "text-sky-600 dark:text-sky-400",
          items: boardDiff.connectionChanged,
        },
        {
          title: "布局变化",
          tone: "text-violet-600 dark:text-violet-400",
          items: boardDiff.layoutChanged,
        },
      ]
    : []
  const uiDiffGroups: {
    title: string
    tone: string
    items: { page: string }[]
  }[] = uiDiff
    ? [
        {
          title: "新增页面",
          tone: "text-emerald-600 dark:text-emerald-400",
          items: uiDiff.added,
        },
        {
          title: "删除页面",
          tone: "text-red-600 dark:text-red-400",
          items: uiDiff.removed,
        },
        {
          title: "入口变化",
          tone: "text-amber-600 dark:text-amber-400",
          items: uiDiff.changed,
        },
      ]
    : []

  return (
    <div className="flex min-h-0 flex-1 flex-col p-2">
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-auto md:grid-cols-2">
        {column("left")}
        {column("right")}
      </div>
      {boardDiff && (
        <div className="mt-2 max-h-40 overflow-auto rounded border p-2 text-xs">
          {diffGroups.map((group) =>
            group.items.length === 0 ? null : (
              <div key={group.title} className="mb-1">
                <p className={`font-medium ${group.tone}`}>
                  {group.title}（{group.items.length}）
                </p>
                {group.items.map((item) => (
                  <p key={item.id} className="truncate text-muted-foreground">
                    {item.text}
                    {item.after && item.before ? "（变化详情见两侧画布）" : ""}
                  </p>
                ))}
              </div>
            )
          )}
        </div>
      )}
      {uiDiff && uiDiffGroups.some((group) => group.items.length > 0) && (
        <div className="mt-2 max-h-40 overflow-auto rounded border p-2 text-xs">
          {uiDiffGroups.map((group) =>
            group.items.length === 0 ? null : (
              <div key={group.title} className="mb-1">
                <p className={`font-medium ${group.tone}`}>
                  {group.title}（{group.items.length}）
                </p>
                {group.items.map((item) => (
                  <p
                    key={item.page}
                    className="truncate font-mono text-muted-foreground"
                  >
                    {item.page}
                  </p>
                ))}
              </div>
            )
          )}
        </div>
      )}
      {!props.readOnly && props.pending && (
        <CommentComposer
          title={
            (props.pending.target.kind === "document"
              ? "整篇评论 · "
              : "定位评论 · ") + versionLabel(props.pending.sequence)
          }
          pending={props.pending}
          onBody={props.onPendingBody}
          onSubmit={props.onSubmit}
          onCancel={props.onCancel}
        />
      )}
    </div>
  )
}
