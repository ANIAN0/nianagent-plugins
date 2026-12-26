"use client"

import { useRef, useState } from "react"
import {
  Check,
  SlidersHorizontal,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Trash2,
} from "lucide-react"
import { DialogContent as CommentDialogContent } from "@ui-sdk/react/dialog"
import { cn } from "cn"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu"
import { Button } from "@/ui/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import { Input } from "@/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/ui/select"
import { Textarea } from "@/ui/textarea"
import { CommentMarkdown } from "./comment-markdown"
import {
  newRequestKey,
  v2Api,
  versionLabel,
  v2Message,
  type V2Anchor,
  type V2Reply,
  type V2Thread,
  type V2ThreadFilter,
  type V2VersionItem,
} from "./v2-api"

export const authorLabel = (actor: string) =>
  actor === "local-user"
    ? "用户"
    : actor === "internal-pi"
      ? "内部 Agent"
      : `Agent ${actor.slice(0, 8)}`

export const anchorTitle = (anchor: V2Anchor) => {
  if (anchor.kind === "document") return "整篇评论"
  if (anchor.kind === "unresolved") return "定位不可用"
  if (anchor.kind === "board")
    return `${anchor.objectType === "edge" ? "连线" : anchor.objectType === "group" ? "分组" : "节点"} ${anchor.quote || anchor.objectId.slice(0, 8)}`
  if (anchor.kind === "ui")
    return `${anchor.page} · <${anchor.tag || "element"}> ${anchor.text || anchor.id || ""}`
  if (anchor.kind === "corrupt") return "定位快照损坏"
  if ("segments" in anchor)
    return anchor.segments.map((s) => s.quote).join(" … ")
  return anchor.quote
}

/** 待提交评论：body 与 requestKey 绑定保存；切换版本/提交失败不丢弃，重试复用同一 requestKey。 */
export type PendingComment = {
  revision: string
  versionId: string
  sequence: number
  target: Record<string, unknown>
  body: string
  requestKey: string
  scope: "reading" | "left" | "right"
}

export type ThreadDetail = {
  replies: V2Reply[]
  complete: boolean
  nextCursor: string | null
}

export type ConfirmDialogRequest = {
  title: string
  description: string
  confirmLabel?: string
  destructive?: boolean
  onConfirm: () => void | Promise<void>
}

export function ThreadPanel(props: {
  readOnly?: boolean
  className?: string
  currentVersionId?: string
  composing?: boolean
  onOpenFilters?: () => void
  filters: V2ThreadFilter
  authors: string[]
  canCommentDocument?: boolean
  onCommentDocument?: () => void
  onRequestConfirm?: (confirm: ConfirmDialogRequest) => void
  onFilters: (filters: V2ThreadFilter) => void
  threads: V2Thread[]
  details: Record<string, ThreadDetail>
  versions: V2VersionItem[]
  replyDrafts: Record<string, { body: string; requestKey: string }>
  pages: { complete: boolean; nextCursor: string | null }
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
  onLoadMore: () => Promise<void>
  onLoadReplies: (thread: V2Thread) => Promise<void>
}) {
  // 筛选在服务端分页之前执行，回复作者与后续页不能被本地过滤遗漏。
  const visible = props.threads
  const open = visible.filter((thread) => thread.status === "open")
  const resolved = visible.filter((thread) => thread.status === "resolved")
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [resolvedOpen, setResolvedOpen] = useState<boolean | undefined>()
  const showResolved = resolvedOpen ?? props.filters.status === "resolved"
  const authorItems = [
    { value: "__all__", label: "全部作者" },
    ...props.authors.map((item) => ({ value: item, label: authorLabel(item) })),
  ]
  const versionItems = [
    { value: "__all__", label: "全部版本" },
    ...props.versions.map((version) => ({
      value: version.id,
      label: versionLabel(version.sequence),
    })),
  ]
  const statusItems = [
    { value: "__all__", label: "全部状态" },
    { value: "open", label: "未解决" },
    { value: "resolved", label: "已解决" },
  ]
  return (
    <aside
      id="note-comments"
      aria-label="讨论"
      className={cn(
        "w-full min-w-0 overflow-auto bg-sidebar/40 p-4 xl:w-[352px] xl:border-l",
        props.composing && "pb-80",
        props.className
      )}
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
          <MessageSquare className="size-4 text-muted-foreground" />
          评论
          {open.length > 0 && (
            <span className="text-xs font-normal text-muted-foreground">
              {open.length}
              {!props.pages.complete && "+"} 待解决
            </span>
          )}
        </h2>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant={
              Object.values(props.filters).some(Boolean) ? "secondary" : "ghost"
            }
            size="icon-sm"
            aria-label="筛选评论"
            aria-expanded={filtersOpen}
            onClick={() => {
              if (!filtersOpen) props.onOpenFilters?.()
              setFiltersOpen((open) => !open)
            }}
          >
            <SlidersHorizontal className="size-4" />
          </Button>
          {props.canCommentDocument && props.onCommentDocument && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={props.onCommentDocument}
            >
              <MessageSquare className="size-3.5" />
              整篇评论
            </Button>
          )}
        </div>
      </div>
      <div
        className={
          filtersOpen
            ? "mb-4 grid grid-cols-1 gap-1.5 sm:grid-cols-3 xl:grid-cols-1"
            : "hidden"
        }
      >
        <Select
          value={props.filters.authorActor ?? "__all__"}
          items={authorItems}
          onValueChange={(value) =>
            props.onFilters({
              ...props.filters,
              authorActor: value === "__all__" ? undefined : value,
            })
          }
        >
          <SelectTrigger
            size="sm"
            aria-label="讨论作者"
            className="w-full min-w-0 text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">全部作者</SelectItem>
            {props.authors.map((item) => (
              <SelectItem key={item} value={item}>
                {authorLabel(item)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={props.filters.versionId ?? "__all__"}
          items={versionItems}
          onValueChange={(value) =>
            props.onFilters({
              ...props.filters,
              versionId: value === "__all__" ? undefined : value,
            })
          }
        >
          <SelectTrigger
            size="sm"
            aria-label="讨论版本"
            className="w-full min-w-0 text-xs"
          >
            <span className="truncate">
              {versionItems.find(
                (item) => item.value === (props.filters.versionId ?? "__all__")
              )?.label ?? "未知版本"}
            </span>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">全部版本</SelectItem>
            {props.versions.map((version) => (
              <SelectItem key={version.id} value={version.id}>
                {versionLabel(version.sequence)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={props.filters.status ?? "__all__"}
          items={statusItems}
          onValueChange={(value) => {
            setResolvedOpen(undefined)
            props.onFilters({
              ...props.filters,
              status: value === "__all__" ? undefined : value,
            })
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label="讨论状态"
            className="w-full min-w-0 text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">全部状态</SelectItem>
            <SelectItem value="open">未解决</SelectItem>
            <SelectItem value="resolved">已解决</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {props.threads.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {Object.values(props.filters).some(Boolean)
            ? "没有符合筛选条件的讨论。"
            : "暂无评论"}
        </p>
      )}
      {!props.threads.length && Object.values(props.filters).some(Boolean) && (
        <Button
          type="button"
          variant="link"
          className="px-0 text-xs"
          onClick={() => props.onFilters({})}
        >
          清除筛选
        </Button>
      )}
      {open.map((thread) => (
        <ThreadCard
          readOnly={props.readOnly}
          key={thread.id}
          thread={thread}
          detail={props.details[thread.id]}
          versions={props.versions}
          showVersion={thread.versionId !== props.currentVersionId}
          replyDraft={props.replyDrafts[thread.id]?.body ?? ""}
          onReplyDraft={props.onReplyDraft}
          onReply={props.onReply}
          onUpdateReply={props.onUpdateReply}
          onDeleteReply={props.onDeleteReply}
          onDeleteThread={props.onDeleteThread}
          onRequestConfirm={props.onRequestConfirm}
          onToggle={props.onToggle}
          onJump={props.onJump}
          onLoadReplies={props.onLoadReplies}
        />
      ))}
      {resolved.length > 0 && (
        <div className="mt-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mb-2 h-7 px-1.5 text-xs text-muted-foreground"
            aria-expanded={showResolved}
            onClick={() => setResolvedOpen(!showResolved)}
          >
            <ChevronRight
              className={`size-3.5 transition-transform ${showResolved ? "rotate-90" : ""}`}
            />
            已解决（{resolved.length}）
          </Button>
          {showResolved &&
            resolved.map((thread) => (
              <ThreadCard
                readOnly={props.readOnly}
                key={thread.id}
                thread={thread}
                detail={props.details[thread.id]}
                versions={props.versions}
                showVersion={thread.versionId !== props.currentVersionId}
                replyDraft={props.replyDrafts[thread.id]?.body ?? ""}
                onReplyDraft={props.onReplyDraft}
                onReply={props.onReply}
                onUpdateReply={props.onUpdateReply}
                onDeleteReply={props.onDeleteReply}
                onDeleteThread={props.onDeleteThread}
                onRequestConfirm={props.onRequestConfirm}
                onToggle={props.onToggle}
                onJump={props.onJump}
                onLoadReplies={props.onLoadReplies}
              />
            ))}
        </div>
      )}
      {!props.pages.complete && (
        <Button
          variant="outline"
          size="sm"
          className="mt-2 w-full"
          onClick={() => void props.onLoadMore()}
        >
          加载更多讨论
        </Button>
      )}
    </aside>
  )
}

export function ThreadCard(props: {
  readOnly?: boolean
  thread: V2Thread
  detail?: ThreadDetail
  versions: V2VersionItem[]
  replyDraft: string
  showVersion?: boolean
  onReplyDraft: (threadId: string, body: string) => void
  onReply: (thread: V2Thread) => Promise<boolean | undefined>
  onUpdateReply: (
    threadId: string,
    replyId: string,
    body: string
  ) => Promise<void>
  onDeleteReply: (threadId: string, replyId: string) => Promise<void>
  onDeleteThread: (thread: V2Thread) => Promise<void>
  onRequestConfirm?: (confirm: ConfirmDialogRequest) => void
  onToggle: (thread: V2Thread) => Promise<void>
  onJump?: (thread: V2Thread) => Promise<void>
  onLoadReplies?: (thread: V2Thread) => Promise<void>
}) {
  const { thread } = props
  const [replying, setReplying] = useState(false)
  const [sending, setSending] = useState(false)
  const [editingReplyId, setEditingReplyId] = useState<string | null>(null)
  const [editingBody, setEditingBody] = useState("")
  const [busyReplyId, setBusyReplyId] = useState<string | null>(null)
  const [deletingThread, setDeletingThread] = useState(false)
  const send = async () => {
    if (sending || !props.replyDraft.trim()) return
    setSending(true)
    try {
      if (await props.onReply(thread)) setReplying(false)
    } finally {
      setSending(false)
    }
  }
  const saveEdit = async (replyId: string) => {
    if (busyReplyId || !editingBody.trim()) return
    setBusyReplyId(replyId)
    try {
      await props.onUpdateReply(thread.id, replyId, editingBody)
      setEditingReplyId(null)
      setEditingBody("")
    } finally {
      setBusyReplyId(null)
    }
  }
  const executeDeleteReply = async (replyId: string) => {
    setBusyReplyId(replyId)
    try {
      await props.onDeleteReply(thread.id, replyId)
      if (editingReplyId === replyId) {
        setEditingReplyId(null)
        setEditingBody("")
      }
    } finally {
      setBusyReplyId(null)
    }
  }
  const removeReply = (replyId: string) => {
    if (busyReplyId) return
    if (props.onRequestConfirm) {
      props.onRequestConfirm({
        title: "删除评论",
        description: "确定删除这条评论？",
        confirmLabel: "删除",
        destructive: true,
        onConfirm: () => executeDeleteReply(replyId),
      })
      return
    }
    if (window.confirm("确定删除这条评论？")) void executeDeleteReply(replyId)
  }
  const executeDeleteThread = async () => {
    setDeletingThread(true)
    try {
      await props.onDeleteThread(thread)
    } finally {
      setDeletingThread(false)
    }
  }
  const removeThread = () => {
    if (deletingThread) return
    if (props.onRequestConfirm) {
      props.onRequestConfirm({
        title: "删除讨论",
        description: "确定删除整条讨论及其全部回复？此操作不可撤销。",
        confirmLabel: "删除",
        destructive: true,
        onConfirm: executeDeleteThread,
      })
      return
    }
    if (window.confirm("确定删除整条讨论及其全部回复？此操作不可撤销。")) {
      void executeDeleteThread()
    }
  }
  const first = props.detail?.replies[0]
  const canJump =
    props.onJump && ["markdown", "board", "ui"].includes(thread.anchor.kind)
  const menu = (reply?: V2Reply, root = false) =>
    props.readOnly ? null : (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={root ? "讨论操作" : "回复操作"}
            />
          }
        >
          <MoreHorizontal className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {reply && (
            <DropdownMenuItem
              disabled={Boolean(busyReplyId || editingReplyId)}
              onClick={() => {
                setEditingReplyId(reply.id)
                setEditingBody(reply.body)
              }}
            >
              <Pencil />
              {root ? "编辑评论" : "编辑回复"}
            </DropdownMenuItem>
          )}
          {reply && (
            <DropdownMenuItem
              variant="destructive"
              disabled={Boolean(busyReplyId || deletingThread)}
              onClick={() => removeReply(reply.id)}
            >
              <Trash2 />
              {root ? "仅删除这条评论" : "删除回复"}
            </DropdownMenuItem>
          )}
          {root && reply && <DropdownMenuSeparator />}
          {root && (
            <DropdownMenuItem
              variant="destructive"
              disabled={Boolean(busyReplyId || deletingThread)}
              onClick={removeThread}
            >
              <Trash2 />
              删除整条讨论
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  return (
    <div
      id={"discussion-" + thread.id}
      data-image-gallery=""
      tabIndex={-1}
      className="mb-4 border-b border-border/60 pb-4 text-sm [overflow-wrap:anywhere] last:border-0 focus:bg-muted/70 focus:outline-none"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate font-medium">
          {authorLabel(thread.authorActor)}
        </span>
        {props.showVersion && (
          <span className="mr-auto text-xs text-muted-foreground">
            {versionLabel(
              props.versions.find((item) => item.id === thread.versionId)
                ?.sequence
            )}
          </span>
        )}
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={props.readOnly || sending || deletingThread}
            onClick={() => void props.onToggle(thread)}
          >
            {thread.status === "open" ? (
              <>
                <Check className="size-4" />
                解决
              </>
            ) : (
              "重开"
            )}
          </Button>
          {menu(first, true)}
        </div>
      </div>
      {canJump ? (
        <button
          type="button"
          title="跳转到原文"
          onClick={() => void props.onJump?.(thread)}
          className="my-2 flex w-full items-center gap-2 border-l-2 border-primary/40 bg-primary/5 px-2 py-1.5 text-left text-xs leading-5 text-muted-foreground hover:bg-primary/10 hover:text-primary"
        >
          <span className="line-clamp-2 min-w-0 flex-1">
            {anchorTitle(thread.anchor)}
          </span>
          <ChevronRight className="size-3.5 shrink-0" />
        </button>
      ) : (
        <p className="my-1 text-xs text-muted-foreground">
          {anchorTitle(thread.anchor)}
        </p>
      )}
      {!props.detail &&
        (thread.body ? (
          <CommentMarkdown
            versionId={thread.versionId}
            revision={
              thread.createdRevision ??
              props.versions.find((v) => v.id === thread.versionId)?.artifactId
            }
            content={thread.body}
            className="mt-2"
          />
        ) : (
          <p role="status" className="text-xs text-muted-foreground">
            正在读取评论…
          </p>
        ))}
      {(props.detail?.replies ?? []).map((reply, index) => {
        const isEditing = !props.readOnly && editingReplyId === reply.id
        const isBusy = busyReplyId === reply.id
        return (
          <div key={reply.id} className={index > 0 ? "mt-3 border-l pl-3" : ""}>
            {(index > 0 || reply.authorActor !== thread.authorActor) && (
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                {authorLabel(reply.authorActor)}
                {index > 0 && menu(reply)}
              </div>
            )}
            {isEditing ? (
              <div className="mt-1.5 flex flex-col gap-2">
                <Textarea
                  autoFocus
                  aria-label="编辑评论内容"
                  className="max-h-56 min-h-20 w-full resize-y text-sm leading-relaxed"
                  disabled={isBusy}
                  value={editingBody}
                  onChange={(event) => setEditingBody(event.target.value)}
                  onKeyDown={(event) => {
                    if (isBusy || event.nativeEvent.isComposing) return
                    if (event.key === "Escape") {
                      event.preventDefault()
                      setEditingReplyId(null)
                      setEditingBody("")
                    }
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      editingBody.trim()
                    ) {
                      event.preventDefault()
                      void saveEdit(reply.id)
                    }
                  }}
                />
                <div className="flex items-center justify-end gap-1.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => {
                      setEditingReplyId(null)
                      setEditingBody("")
                    }}
                  >
                    取消
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={isBusy || !editingBody.trim()}
                    onClick={() => void saveEdit(reply.id)}
                  >
                    {isBusy ? "保存中…" : "保存"}
                  </Button>
                </div>
              </div>
            ) : (
              <CommentMarkdown
                versionId={thread.versionId}
                revision={
                  thread.createdRevision ??
                  props.versions.find((v) => v.id === thread.versionId)
                    ?.artifactId
                }
                content={reply.body}
                className="mt-1"
              />
            )}
            {reply.relatedVersionId && (
              <span className="text-xs text-blue-700 dark:text-blue-400">
                关联{" "}
                {versionLabel(
                  props.versions.find(
                    (item) => item.id === reply.relatedVersionId
                  )?.sequence
                )}
              </span>
            )}
          </div>
        )
      })}
      {props.detail && !props.detail.complete && (
        <Button
          variant="outline"
          size="sm"
          className="mt-1"
          onClick={() => void props.onLoadReplies?.(thread)}
        >
          加载更多回复
        </Button>
      )}
      {!props.readOnly && thread.status === "open" && !replying && (
        <Button
          size="sm"
          variant="ghost"
          className="mt-2 text-muted-foreground"
          onClick={() => setReplying(true)}
        >
          {props.replyDraft ? "继续回复" : "回复"}
        </Button>
      )}
      {!props.readOnly && thread.status === "open" && replying && (
        <div className="mt-3 flex flex-col gap-2">
          <Textarea
            className="max-h-56 min-h-24 w-full resize-y text-sm leading-relaxed"
            autoFocus
            aria-label="回复内容"
            placeholder="回复…"
            title="支持 Markdown，Enter 发送，Shift+Enter 换行"
            disabled={sending}
            value={props.replyDraft}
            onChange={(event) =>
              props.onReplyDraft(thread.id, event.target.value)
            }
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.nativeEvent.isComposing)
                setReplying(false)
              if (
                sending ||
                event.nativeEvent.isComposing ||
                !props.replyDraft.trim()
              )
                return
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault()
                void send()
              }
            }}
          />
          <div className="flex items-center justify-between gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={sending}
              onClick={() => setReplying(false)}
            >
              收起
            </Button>
            <Button
              variant="default"
              size="sm"
              disabled={sending || !props.replyDraft.trim()}
              onClick={() => void send()}
            >
              {sending ? "发送中…" : "发送"}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

export function CommentComposer(props: {
  title: string
  pending: PendingComment
  onBody: (body: string) => void
  onSubmit: () => Promise<void>
  onCancel: () => void
}) {
  const quote =
    typeof props.pending.target.exact === "string"
      ? props.pending.target.exact
      : Array.isArray(props.pending.target.segments)
        ? props.pending.target.segments
            .map((segment) =>
              typeof segment.exact === "string" ? segment.exact : ""
            )
            .filter(Boolean)
            .join("\n")
        : typeof props.pending.target.text === "string"
          ? props.pending.target.text
          : ""
  const [submitting, setSubmitting] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const submit = async () => {
    if (submitting) return
    setSubmitting(true)
    try {
      await props.onSubmit()
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <Dialog
      open
      modal={false}
      closeOnOutsidePress={false}
      dismissible={!submitting}
      onOpenChange={(open) => {
        if (!open && !submitting) props.onCancel()
      }}
    >
      <CommentDialogContent
        initialFocus="textarea"
        className="fixed bottom-4 left-1/2 z-50 max-h-[calc(100dvh-32px)] w-[min(560px,calc(100vw-32px))] -translate-x-1/2 overflow-auto rounded-xl border bg-card p-4 shadow-xl xl:right-[27px] xl:left-auto xl:w-[320px] xl:translate-x-0"
        onKeyDown={(event) => {
          if (submitting) return
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing &&
            event.target instanceof HTMLTextAreaElement &&
            props.pending.body.trim()
          ) {
            event.preventDefault()
            void submit()
          }
        }}
      >
        <div
          className={cn(
            "flex items-center justify-between gap-2",
            !collapsed && "mb-3"
          )}
        >
          <DialogTitle className="truncate text-xs font-medium text-muted-foreground">
            {props.title}
          </DialogTitle>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={collapsed ? "展开评论框" : "收起评论框"}
              title={collapsed ? "展开" : "收起以便查看正文"}
              onClick={() => setCollapsed((v) => !v)}
            >
              {collapsed ? (
                <ChevronUp className="size-3.5" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={submitting}
              onClick={props.onCancel}
            >
              取消
            </Button>
          </div>
        </div>
        {!collapsed && (
          <>
            {quote && (
              <blockquote className="mb-3 max-h-20 overflow-auto border-l-2 border-primary/30 pl-3 text-sm whitespace-pre-wrap text-muted-foreground">
                {quote}
              </blockquote>
            )}
            <Textarea
              className="max-h-64 min-h-24 w-full resize-y text-sm leading-relaxed"
              aria-label="评论内容"
              disabled={submitting}
              placeholder="添加评论…"
              title="支持 Markdown，Enter 提交，Shift+Enter 换行"
              value={props.pending.body}
              onChange={(event) => props.onBody(event.target.value)}
            />
            <div className="mt-3 flex justify-end">
              <Button
                variant="default"
                size="sm"
                disabled={submitting || !props.pending.body.trim()}
                onClick={() => void submit()}
              >
                {submitting ? "提交中…" : "提交"}
              </Button>
            </div>
          </>
        )}
      </CommentDialogContent>
    </Dialog>
  )
}

export function CreateDraftDialog({
  directoryId,
  onCreated,
  onClose,
}: {
  directoryId: string
  onCreated: (draftId: string) => Promise<void>
  onClose: () => void
}) {
  const [title, setTitle] = useState("")
  const [kind, setKind] = useState<"markdown" | "board">("markdown")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const attempt = useRef<{
    title: string
    kind: "markdown" | "board"
    createKey: string
    publishKey: string
    nodeId: string
  } | null>(null)
  const [created, setCreated] = useState(false)

  const submit = async () => {
    if (saving || !title.trim()) return
    setSaving(true)
    setError("")
    try {
      const cleanTitle = title.trim()
      if (
        attempt.current?.title !== cleanTitle ||
        attempt.current.kind !== kind
      ) {
        attempt.current = {
          title: cleanTitle,
          kind,
          createKey: newRequestKey(),
          publishKey: newRequestKey(),
          nodeId: newRequestKey(),
        }
      }
      const { createKey, publishKey, nodeId } = attempt.current
      const draft = await v2Api.createDraft({
        directoryId,
        kind,
        title: cleanTitle,
        requestKey: createKey,
      })
      setCreated(true)
      if (kind === "markdown") {
        await v2Api.saveDocument({
          draftId: draft.id,
          baseRevision: "empty",
          markdown: `# ${cleanTitle}\n\n`,
          requestKey: publishKey,
        })
      } else {
        await v2Api.saveDocument({
          draftId: draft.id,
          baseRevision: "empty",
          canvas: {
            nodes: [
              {
                id: nodeId,
                type: "text",
                x: 160,
                y: 120,
                width: 240,
                height: 100,
                text: cleanTitle,
              },
            ],
            edges: [],
          },
          requestKey: publishKey,
        })
      }
      await onCreated(draft.id)
    } catch (cause) {
      setError(v2Message(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <DialogHeader>
            <DialogTitle>新建笔记</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                内容类型
              </span>
              <Select
                value={kind}
                items={[
                  { value: "markdown", label: "文档（Markdown）" },
                  { value: "board", label: "白板（无限画布）" },
                ]}
                disabled={saving || created}
                onValueChange={(value) =>
                  setKind(value as "markdown" | "board")
                }
              >
                <SelectTrigger aria-label="草稿类型" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="markdown">文档（Markdown）</SelectItem>
                  <SelectItem value="board">白板（无限画布）</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="create-draft-title"
                className="text-xs font-medium text-muted-foreground"
              >
                标题
              </label>
              <Input
                id="create-draft-title"
                autoFocus
                placeholder="输入笔记标题…"
                value={title}
                maxLength={120}
                disabled={saving || created}
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={onClose}
            >
              取消
            </Button>
            <Button type="submit" size="sm" disabled={saving || !title.trim()}>
              {saving ? "创建中…" : "创建并开始编写"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
