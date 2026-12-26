"use client"

// 工作台 v2 协作视图（唯一产品入口，Q01/Q02）：
// 项目/目录/草稿导航 → 版本阅读（冻结块投影 + 锚点高亮 + 授权图片）→ 划选评论/整篇评论 →
// 回复与状态 → 版本比较与两版分别评论。未提交评论在切换版本与失败重试时保留。
import { loadVersions, VersionManager, type VersionPage } from "./version-manager"
import { Alert, AlertAction, AlertDescription } from "@/ui/alert"
import { Button } from "@/ui/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/ui/select"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu"
import { WorkbenchEmptyState, WorkbenchShell } from "@/ui/workbench-shell"
import {
  AlertCircle,
  MessageSquare,
  ArrowLeft,
  PanelLeft,
  Copy,
  MoreHorizontal,
  Pencil,
  Plus,
  FolderPlus,
  Link2,
  Check,
  X,
} from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  newRequestKey,
  v2Api,
  versionLabel,
  v2Message,
  type ConsensusStatus,
  type V2Block,
  type BoardCanvas,
  type V2Directory,
  type V2Draft,
  type V2Project,
  type V2Page,
  type V2Thread,
  type V2ThreadFilter,
} from "./v2-api"
import {
  kindLabel,
  readerFor,
  type ReaderFocusRequest,
} from "./reader-registry"
import {
  OrganizationEditor,
  type OrganizationAction,
} from "./organization-editor"
import { NavigationSidebar } from "./workspace-sidebar"
import { MarkdownEditor } from "./editors/markdown-editor"
import { BoardEditor } from "./editors/board-editor"
import {
  locateQuote,
  buildProjectionSpans,
  projectionOffsetFor,
} from "./readers/markdown"
import { blockDiff } from "./diff-utils"
import { CompareView, type CompareState } from "./compare-view"
import {
  CommentComposer,
  CreateDraftDialog,
  ThreadPanel,
  type ConfirmDialogRequest,
  type PendingComment,
  type ThreadDetail,
} from "./thread-panel"
import {
  buildLocalDraftKey,
  clearBackup,
  clearDraftBackups,
  useSessionDraft,
  useBeforeUnloadGuard,
} from "./use-editor-draft-guard"

const syncLocation = (
  draftId: string,
  versionId?: string,
  leftVersionId?: string
) => {
  const params = new URLSearchParams({ draft: draftId })
  if (versionId) params.set("version", versionId)
  if (leftVersionId) params.set("compare", leftVersionId)
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}#v2?${params}`
  )
}

const formatMarkdownLink = (title: string, url: string) =>
  `[${title.replace(/([[\]])/g, "\\$1")}](${url})`

/** AC18：全量分页收集——导航列表与版本列表必须完整，深链/搜索/选择器不得只看第一页。 */
const collectAll = async <T,>(
  fetchPage: (cursor?: string) => Promise<V2Page<T>>
): Promise<T[]> => {
  const items: T[] = []
  let cursor: string | undefined
  do {
    const page = await fetchPage(cursor)
    items.push(...page.items)
    cursor = page.nextCursor ?? undefined
  } while (cursor !== undefined)
  return items
}

export function V2Workspace() {
  const [projects, setProjects] = useState<V2Project[]>([])
  const [directories, setDirectories] = useState<V2Directory[]>([])
  const [drafts, setDrafts] = useState<V2Draft[]>([])
  const [draftId, setDraftId] = useState<string | null>(null)
  const [kindFilter, setKindFilter] = useState<
    "" | "markdown" | "board" | "ui"
  >("")
  const [search, setSearch] = useState("")
  const [historyPage, setHistoryPage] = useState<VersionPage>({
    items: [],
    complete: true,
    nextCursor: null,
  })
  const versions = historyPage.items
  const [commentsOpen, setCommentsOpen] = useState(false)
  const [version, setVersion] = useState<{
    revision: string
    versionId: string
    sequence: number
    kind: string
    rawMarkdown?: string
    blocks: V2Block[]
    canvas?: BoardCanvas
    manifest?: { routes: Record<string, string> }
  } | null>(null)
  const [threads, setThreads] = useState<V2Thread[]>([])
  const [threadFilters, setThreadFilters] = useState<V2ThreadFilter>({})
  const [threadAuthors, setThreadAuthors] = useState<string[]>([])
  const threadQuery = useRef<V2ThreadFilter>({})
  const threadQueryRevision = useRef(0)
  const [threadPages, setThreadPages] = useState<{
    complete: boolean
    nextCursor: string | null
  }>({ complete: true, nextCursor: null })
  const [details, setDetails] = useState<Record<string, ThreadDetail>>({})
  const [reviewRevision, setReviewRevision] = useState(0)
  const [compare, setCompare] = useState<CompareState | null>(null)
  const [comments, setComments, commentIssue] = useSessionDraft<
    Record<string, PendingComment | null>
  >("notes:comments", {})
  const pending = draftId ? (comments[draftId] ?? null) : null
  const setPending = (next: React.SetStateAction<PendingComment | null>) => {
    if (draftId)
      setComments((old) => ({
        ...old,
        [draftId]:
          typeof next === "function" ? next(old[draftId] ?? null) : next,
      }))
  }
  // AC19：回复草稿携带 requestKey——响应丢失重试复用同键，不重复提交
  const [replyDrafts, setReplyDrafts, replyIssue] = useSessionDraft<
    Record<string, { draftId: string | null; body: string; requestKey: string }>
  >("notes:replies", {})
  const [archivedDrafts, setArchivedDrafts] = useState<V2Draft[]>([])
  // AC19-二轮：跳转定位目标（白板对象/页面+元素描述）；由 jumpToThread 设置，Reader 消费
  // AC19-七轮：定位请求由父层创建并持有（requestId 身份）；成功/失败/取消均按身份消费，
  // 比较进入、手动换版、换草稿时撤销 pending——阅读器重挂载不会复活已终态请求。
  const [focusRequest, setFocusRequest] = useState<ReaderFocusRequest | null>(
    null
  )
  const [error, setError] = useState("")
  const [copiedReference, setCopiedReference] = useState("")
  const [copiedLink, setCopiedLink] = useState("")
  const [autoNotice, setAutoNotice] = useState("")
  const [selectionConfirm, setSelectionConfirm] = useState<{
    scope: PendingComment["scope"]
    revision: string
    target: Record<string, unknown>
    quoteText: string
    copied?: boolean
    x: number
    y: number
  } | null>(null)
  const [confirmState, setConfirmState] = useState<ConfirmDialogRequest | null>(
    null
  )
  const [confirmBusy, setConfirmBusy] = useState(false)
  const selectionBubbleRef = useRef<HTMLDivElement>(null)
  const autoNoticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  )
  const [loading, setLoading] = useState(true)
  const [contentLoading, setContentLoading] = useState(false)
  const [creation, setCreation] = useState<OrganizationAction | null>(null)
  const readerRef = useRef<HTMLDivElement>(null)
  const leftRef = useRef<HTMLDivElement>(null)
  const rightRef = useRef<HTMLDivElement>(null)
  const navigationRevision = useRef(0)
  const organizationQueryRevision = useRef(0)
  const syncCursor = useRef<number | null>(null)
  useEffect(
    () => () => {
      navigationRevision.current++
      organizationQueryRevision.current++
    },
    []
  )

  // 编辑会话保留笔记元数据，导航同步移除条目时不卸载未保存的编辑器。
  const [editorDraft, setEditorDraft] = useState<V2Draft | null>(null)
  const editingContent = editorDraft !== null
  const listedDraft = [...drafts, ...archivedDrafts].find((item) => item.id === draftId)
  const deletedExternally = editingContent && !listedDraft
  const draft = listedDraft ?? editorDraft
  const draftProject = draft
    ? (projects.find((item) => item.id === draft.projectId) ?? null)
    : null
  const draftDirectory = draft
    ? (directories.find((item) => item.id === draft.directoryId) ?? null)
    : null
  const archived = archivedDrafts.some((item) => item.id === draftId)
  const viewingHead = !version || version.sequence === 0
  const referenceVersion = compare ? compare.right : version
  const referenceParams =
    draft && referenceVersion && (compare || referenceVersion.sequence > 0)
      ? new URLSearchParams({
          draft: draft.id,
          version: referenceVersion.versionId,
          ...(compare ? { compare: compare.left.versionId } : {}),
        })
      : draft
        ? new URLSearchParams({ draft: draft.id })
        : null
  const currentOpenUrl =
    draft && referenceParams
      ? `${window.location.origin}${window.location.pathname}#v2?${referenceParams}`
      : ""
  const markdownLinkText =
    draft && currentOpenUrl
      ? formatMarkdownLink(draft.title, currentOpenUrl)
      : ""
  const referenceText =
    draft && referenceVersion && referenceParams
      ? JSON.stringify(
          {
            projectId: draft.projectId,
            draftId: draft.id,
            title: draft.title,
            versionId: referenceVersion.versionId,
            sequence: referenceVersion.sequence,
            ...(compare ? { compareVersionId: compare.left.versionId } : {}),
            openUrl: currentOpenUrl,
          },
          null,
          2
        )
      : ""
  const flashNotice = useCallback((message: string) => {
    setAutoNotice(message)
    if (autoNoticeTimer.current) clearTimeout(autoNoticeTimer.current)
    autoNoticeTimer.current = setTimeout(() => setAutoNotice(""), 4000)
  }, [])
  useEffect(
    () => () => {
      if (autoNoticeTimer.current) clearTimeout(autoNoticeTimer.current)
    },
    []
  )
  const [staleNotice, setStaleNotice] = useState(false)
  const [syncIssue, setSyncIssue] = useState("")
  const [navigationOpen, setNavigationOpen] = useState(false)
  const [editorDirty, setEditorDirty] = useState(false)
  const hasReplies = Object.values(replyDrafts).some((x) => x.body.trim())
  useBeforeUnloadGuard(
    (editingContent && editorDirty) ||
      hasReplies ||
      Object.values(comments).some((x) => x?.body.trim())
  )
  const [conflict, setConflict] = useState<{
    latest: NonNullable<typeof version>
    local: string
  } | null>(null)
  const [mergeBase, setMergeBase] = useState<string | null>(null)
  const [freshEditor, resetEditor] = useState(0)
  const pendingSave = useRef<{
    signature: string
    requestKey: string
  } | null>(null)
  const [publishing, setPublishing] = useState(false)
  const [createDraftTarget, setCreateDraftTarget] = useState<{
    directoryId: string
    projectId: string
  } | null>(null)

  const refreshThreads = useCallback(
    async (targetDraftId: string, revision = navigationRevision.current) => {
      const queryRevision = ++threadQueryRevision.current
      const page = await v2Api.listThreads(targetDraftId, threadQuery.current)
      if (
        revision !== navigationRevision.current ||
        queryRevision !== threadQueryRevision.current
      )
        return page.items
      // One owner loads reply details; refreshed rows invalidate their cached text.
      setDetails((previous) => {
        const next = { ...previous }
        for (const item of page.items) delete next[item.id]
        return next
      })
      setThreads(page.items)
      setThreadAuthors(page.authorActors)
      setThreadPages({ complete: page.complete, nextCursor: page.nextCursor })
      setReviewRevision(page.reviewRevision)
      return page.items
    },
    []
  )

  const loadVersion = useCallback(
    async (
      targetDraftId: string,
      versionId?: string,
      revision = ++navigationRevision.current
    ) => {
      setContentLoading(true)
      try {
        const data = await v2Api.readVersion(targetDraftId, versionId)
        if (revision !== navigationRevision.current) return null
        syncLocation(
          targetDraftId,
          data.sequence === 0 ? undefined : data.versionId
        )
        setVersion({
          revision: data.revision,
          versionId: data.versionId,
          sequence: data.sequence,
          kind: data.kind,
          rawMarkdown: data.rawMarkdown,
          blocks: data.blocks,
          canvas: data.canvas,
          manifest: data.manifest,
        })
        setStaleNotice(false)
        return data
      } catch (cause) {
        if (revision !== navigationRevision.current) return null
        throw cause
      } finally {
        if (revision === navigationRevision.current) setContentLoading(false)
      }
    },
    []
  )

  const fetchNavigationTree = useCallback(async () => {
    const [projectItems, draftItems, archivedItems] = await Promise.all([
      Promise.all(
        [false, true].map((archived) =>
          collectAll((cursor) => v2Api.listProjects({ cursor, archived }))
        )
      ).then((pages) => pages.flat()),
      collectAll((cursor) => v2Api.listDrafts({ cursor })),
      collectAll((cursor) => v2Api.listDrafts({ cursor, archived: true })),
    ])
    const directoryPages = await Promise.all(
      projectItems.map((project) =>
        Promise.all(
          [false, true].map((archived) =>
            collectAll((cursor) =>
              v2Api.listDirectories({
                projectId: project.id,
                cursor,
                archived,
              })
            )
          )
        ).then((pages) => pages.flat())
      )
    )
    const folders = directoryPages.flat()
    const byId = new Map(folders.map((dir) => [dir.id, dir]))
    const archivedProjects = new Set(
      projectItems.filter((item) => item.archivedAt).map((item) => item.id)
    )
    function ancestorArchived(dir: V2Directory) {
      if (archivedProjects.has(dir.projectId)) return true
      let parent = dir.parentId
      const seen = new Set<string>()
      while (parent) {
        const item = byId.get(parent)
        if (!item || item.archivedAt || seen.has(parent)) return true
        seen.add(parent)
        parent = item.parentId
      }
      return false
    }
    return {
      projects: projectItems,
      drafts: draftItems,
      archivedDrafts: archivedItems,
      directories: folders.map((dir) => ({
        ...dir,
        ancestorArchived: ancestorArchived(dir),
      })),
    }
  }, [])

  // 首次进入：草稿列表 + 深链（openUrl：#v2?draft=&version=&compare=）
  useEffect(() => {
    const params = new URLSearchParams(
      window.location.hash.replace(/^#v2\??/, "")
    )
    const linkedDraft = params.get("draft")
    const linkedVersion = params.get("version") || undefined
    ;(async () => {
      const organizationRevision = ++organizationQueryRevision.current
      try {
        // 先读取服务端同步基线游标，避免首屏加载完成后长轮询再重复拉取同一份导航数据。
        const baseline = await v2Api.syncVersion().catch(() => null)
        if (baseline) syncCursor.current = baseline.version
        // AC18：项目/草稿/目录全量分页（默认仅未归档）；归档草稿另取一列供恢复浏览与深链解析
        const navigationTree = await fetchNavigationTree()
        if (organizationRevision === organizationQueryRevision.current) {
          setProjects(navigationTree.projects)
          setDrafts(navigationTree.drafts)
          setArchivedDrafts(navigationTree.archivedDrafts)
          setDirectories(navigationTree.directories)
        }
        // 深链精确定位：链接草稿在未归档与归档两列中解析；不存在则显式报错，绝不静默换草稿
        const allDrafts = [
          ...navigationTree.drafts,
          ...navigationTree.archivedDrafts,
        ]
        const linked = linkedDraft
          ? allDrafts.find((item) => item.id === linkedDraft)
          : undefined
        if (linkedDraft && !linked) {
          setError("深链草稿不存在或已删除。")
          setLoading(false)
          return
        }
        // A plain entry opens the workspace home, not an arbitrary stored draft.
        // Explicit links still load their exact version and report missing content.
        const target = linked?.id
        if (!target) {
          setLoading(false)
          return
        }
        setDraftId(target)
        const [versionPage, threadPage] = await Promise.all([
          loadVersions(target, false, [
            linkedVersion,
            params.get("compare") ?? undefined,
          ]),
          v2Api.listThreads(target),
        ])
        setHistoryPage(versionPage)
        setThreads(threadPage.items)
        setThreadAuthors(threadPage.authorActors)
        setThreadPages({
          complete: threadPage.complete,
          nextCursor: threadPage.nextCursor,
        })
        setReviewRevision(threadPage.reviewRevision)
        if (versionPage.items.length > 0)
          if (
            linkedVersion &&
            !versionPage.items.some((item) => item.id === linkedVersion)
          ) {
            setError(
              "指定版本不存在或已移入回收站。请返回工作稿后从版本管理中恢复。"
            )
          } else await loadVersion(target, linkedVersion ?? versionPage.items[0]?.id)
        if (
          linkedVersion &&
          versionPage.items.some((item) => item.id === linkedVersion) &&
          params.get("compare")
        ) {
          const compareResult = await v2Api.compare(
            target,
            params.get("compare")!,
            linkedVersion
          )
          const [leftVersion, rightVersion] = await Promise.all([
            v2Api.readVersion(target, compareResult.left.versionId),
            v2Api.readVersion(target, compareResult.right.versionId),
          ])
          if (
            compareResult.left.revision !== leftVersion.revision ||
            compareResult.right.revision !== rightVersion.revision
          )
            throw new Error("比较期间正文已变化，请重新比较。")
          syncLocation(target, linkedVersion, params.get("compare")!)
          setCompare({
            left: {
              versionId: compareResult.left.versionId,
              sequence: compareResult.left.sequence,
              kind: compareResult.kind,
              revision: leftVersion.revision,
              blocks: leftVersion.blocks,
              canvas: leftVersion.canvas,
              manifest: leftVersion.manifest,
            },
            right: {
              versionId: compareResult.right.versionId,
              sequence: compareResult.right.sequence,
              kind: compareResult.kind,
              revision: rightVersion.revision,
              blocks: rightVersion.blocks,
              canvas: rightVersion.canvas,
              manifest: rightVersion.manifest,
            },
            diff: compareResult.diff,
          })
        }
      } catch (err) {
        setError(v2Message(err))
      } finally {
        setLoading(false)
      }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const reloadDraft = useCallback(
    async (
      targetDraftId: string,
      versionId?: string,
      comparison?: CompareState | null
    ) => {
      const revision = ++navigationRevision.current
      setError("")
      setContentLoading(true)
      try {
        const [versionPage] = await Promise.all([
          loadVersions(targetDraftId, false, [
            versionId,
            threadQuery.current.versionId,
          ]),
          refreshThreads(targetDraftId, revision),
        ])
        if (revision !== navigationRevision.current) return
        setHistoryPage(versionPage)
        if (versionPage.items.length > 0)
          await loadVersion(targetDraftId, versionId, revision)
        else setVersion(null)
        if (comparison && revision === navigationRevision.current)
          syncLocation(
            targetDraftId,
            comparison.right.versionId,
            comparison.left.versionId
          )
        if (revision !== navigationRevision.current) return
        setStaleNotice(false)
        return versionPage.items.length > 0
      } catch (err) {
        if (revision === navigationRevision.current) setError(v2Message(err))
      } finally {
        if (revision === navigationRevision.current) setContentLoading(false)
      }
    },
    [loadVersion, refreshThreads]
  )

  // 线程正文：首屏拉取每条线程的第一页回复
  useEffect(() => {
    const missing = threads.filter((thread) => !details[thread.id])
    if (missing.length === 0) return
    let cancelled = false
    ;(async () => {
      try {
        const loaded = await Promise.all(
          missing.map(async (thread) => {
            const detail = await v2Api.readThread(thread.id)
            return [
              thread.id,
              {
                replies: detail.replies.items,
                complete: detail.replies.complete,
                nextCursor: detail.replies.nextCursor,
              },
            ] as const
          })
        )
        if (!cancelled)
          setDetails((prev) => ({ ...prev, ...Object.fromEntries(loaded) }))
      } catch (err) {
        if (!cancelled) setError(v2Message(err))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [threads]) // eslint-disable-line react-hooks/exhaustive-deps

  // AC19-七轮：定位结果按请求身份消费（身份不符/已终态忽略）；失败显式呈现
  const reportFocus = (
    requestId: string,
    outcome: "delivered" | "failed",
    message?: string
  ) => {
    setFocusRequest((prev) => {
      if (!prev || prev.requestId !== requestId || prev.status !== "pending")
        return prev
      if (outcome === "failed" && message) setError(message)
      return { ...prev, status: outcome, message: message ?? prev.message }
    })
  }
  // 取消点：手动换版、换草稿撤销 pending（cancelled 为明确终态）；进入比较的撤销
  // 在 loadCompare 内完成（避免 effect 内同步 setState）

  // 锚点高亮：当前版本线程的持久化快照渲染 <mark>（阅读器内实现）
  const versionThreads = useMemo(
    () =>
      threads
        .filter(
          (thread) =>
            thread.versionId === version?.versionId ||
            (viewingHead &&
              thread.status === "open" &&
              thread.anchor.kind === "markdown")
        )
        .map((thread) =>
          thread.versionId === version?.versionId
            ? thread
            : {
                ...thread,
                createdRevision: thread.createdRevision ?? "historical",
              }
        ),
    [threads, version, viewingHead]
  )

  // 阅读与对比页共用相同的选区映射。引文和前后文始终从当前版本原文截取。
  const selectionTarget = (
    container: HTMLElement | null,
    sideBlocks: V2Block[]
  ): Record<string, unknown> | null => {
    const selection = window.getSelection()
    if (
      !selection ||
      selection.isCollapsed ||
      selection.rangeCount === 0 ||
      !container
    )
      return null
    if (
      !container.contains(selection.anchorNode) ||
      !container.contains(selection.focusNode)
    )
      return null
    const range = selection.getRangeAt(0)
    const blocks = Array.from(
      container.querySelectorAll<HTMLElement>("[data-block]")
    )
    const touched: {
      block: number
      exact: string
      prefix: string
      suffix: string
    }[] = []
    for (const element of blocks) {
      if (!range.intersectsNode(element)) continue
      const blockIndex = Number(element.dataset.block)
      const frozen = sideBlocks.find((block) => block.index === blockIndex)
      if (!frozen) return null
      const startInside = element.contains(range.startContainer)
      const endInside = element.contains(range.endContainer)
      // 浏览器有时将选区结束点放在下一段开头，空交集不参与校验。
      if (startInside || endInside) {
        const overlap = range.cloneRange()
        if (!startInside) overlap.setStart(element, 0)
        if (!endInside) overlap.setEnd(element, element.childNodes.length)
        if (!overlap.toString().trim()) continue
      }
      if (element.querySelector("pre[hidden] > code.language-mermaid")) continue
      const projection = buildProjectionSpans(element, frozen.text)
      if (!projection) {
        setError("所选区域与当前版本的正文不同，请刷新后重新选择。")
        return null
      }
      const { spans, toFrozen } = projection
      const cps = [...frozen.text]
      const from = startInside
        ? projectionOffsetFor(
            spans,
            range.startContainer,
            range.startOffset,
            "start"
          )
        : null
      const to = endInside
        ? projectionOffsetFor(spans, range.endContainer, range.endOffset, "end")
        : null
      if ((startInside && from === null) || (endInside && to === null)) {
        setError("无法识别选区边界，请从正文文字开始和结束划选。")
        return null
      }
      const start = from === null ? 0 : toFrozen(from, "start")
      const end = to === null ? cps.length : toFrozen(to, "end")
      if (end <= start) continue
      const exact = cps.slice(start, end).join("")
      if (!exact.trim()) continue
      const prefix = cps.slice(Math.max(0, start - 16), start).join("")
      const suffix = cps.slice(end, end + 16).join("")
      touched.push({ block: blockIndex, exact, prefix, suffix })
    }
    if (touched.length === 0) return null
    return touched.length === 1
      ? {
          block: touched[0].block,
          exact: touched[0].exact,
          prefix: touched[0].prefix,
          suffix: touched[0].suffix,
        }
      : { segments: touched }
  }

  const proposeSelectionComment = (scope: PendingComment["scope"]) => {
    const container =
      scope === "reading"
        ? readerRef.current
        : scope === "left"
          ? leftRef.current
          : rightRef.current
    const sideBlocks =
      scope === "left"
        ? (compare?.left.blocks ?? [])
        : scope === "right"
          ? (compare?.right.blocks ?? [])
          : (version?.blocks ?? [])
    const target = selectionTarget(container, sideBlocks)
    if (!target) {
      setSelectionConfirm(null)
      return
    }
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0) {
      setSelectionConfirm(null)
      return
    }
    const rect = selection.getRangeAt(0).getBoundingClientRect()
    const quoteText = selection.toString()
    const x = Math.min(
      Math.max(rect.left + rect.width / 2, 88),
      window.innerWidth - 88
    )
    const y = rect.top > 56 ? rect.top - 10 : rect.bottom + 42
    setSelectionConfirm({
      scope,
      revision:
        (scope === "reading" ? version : compare?.[scope])?.revision ?? "",
      target,
      quoteText,
      x,
      y,
    })
  }

  useEffect(() => {
    if (!selectionConfirm) return
    const onMouseDown = (event: MouseEvent) => {
      if (
        selectionBubbleRef.current &&
        selectionBubbleRef.current.contains(event.target as Node)
      )
        return
      setSelectionConfirm(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectionConfirm(null)
    }
    const onScroll = () => setSelectionConfirm(null)
    const scrollContainers = [
      readerRef.current,
      leftRef.current,
      rightRef.current,
    ].filter((el): el is HTMLDivElement => Boolean(el))
    window.addEventListener("mousedown", onMouseDown)
    window.addEventListener("keydown", onKeyDown)
    for (const el of scrollContainers)
      el.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      window.removeEventListener("mousedown", onMouseDown)
      window.removeEventListener("keydown", onKeyDown)
      for (const el of scrollContainers)
        el.removeEventListener("scroll", onScroll)
    }
  }, [selectionConfirm])

  const beginComment = (
    scope: PendingComment["scope"],
    overrideTarget?: Record<string, unknown>,
    options?: { versionId?: string }
  ) => {
    if (archived) {
      setError("归档笔记只读，请先恢复。")
      return
    }
    const targetRevision = (scope === "reading" ? version : compare?.[scope])
      ?.revision
    if (!targetRevision) return
    const targetVersionId =
      options?.versionId ??
      (scope === "left"
        ? compare?.left.versionId
        : scope === "right"
          ? compare?.right.versionId
          : version?.versionId)
    if (!targetVersionId) return
    const targetSequence =
      scope === "left"
        ? compare?.left.sequence
        : scope === "right"
          ? compare?.right.sequence
          : version?.sequence
    const container =
      scope === "reading"
        ? readerRef.current
        : scope === "left"
          ? leftRef.current
          : rightRef.current
    const sideBlocks =
      scope === "left"
        ? (compare?.left.blocks ?? [])
        : scope === "right"
          ? (compare?.right.blocks ?? [])
          : (version?.blocks ?? [])
    const target = overrideTarget ?? selectionTarget(container, sideBlocks)
    // 无有效选区时静默返回，不打断阅读，也不丢弃已打开的评论输入；整篇评论走显式按钮
    if (!target) return
    const applyTarget = () => {
      if (
        scope === "reading" &&
        window.matchMedia("(min-width: 80rem)").matches
      )
        setCommentsOpen(true)
      setError("")
      setPending((prev) =>
        prev &&
        prev.revision === targetRevision &&
        prev.versionId === targetVersionId &&
        JSON.stringify(prev.target) === JSON.stringify(target)
          ? { ...prev, scope }
          : {
              versionId: targetVersionId,
              revision: targetRevision,
              sequence: targetSequence ?? 0,
              target,
              body: prev?.body ?? "",
              requestKey: newRequestKey(),
              scope,
            }
      )
    }
    // AC19：更换评论目标不丢未提交正文——有输入时先确认
    if (
      pending &&
      pending.body.trim() &&
      (pending.versionId !== targetVersionId ||
        JSON.stringify(pending.target) !== JSON.stringify(target))
    ) {
      setConfirmState({
        title: "更换评论目标",
        description: "将保留已输入的评论正文，改为关联新目标。",
        confirmLabel: "确定更换",
        destructive: true,
        onConfirm: applyTarget,
      })
      return
    }
    applyTarget()
  }

  const submitComment = async () => {
    if (!pending || !draftId) return
    const submitted = pending
    const revision = navigationRevision.current
    try {
      await v2Api.createThread({
        versionId: pending.versionId,
        revision: pending.revision,
        target: pending.target,
        body: pending.body,
        requestKey: pending.requestKey,
      })
      setPending((current) =>
        current?.requestKey === submitted.requestKey ? null : current
      )
      if (revision === navigationRevision.current)
        await reloadDraft(draftId, version?.versionId, compare)
    } catch (err) {
      // 提交失败保留输入与请求键，可原样重试（响应丢失不重复提交）
      setError(v2Message(err))
    }
  }

  const submitReply = async (thread: V2Thread) => {
    const revision = navigationRevision.current
    const draft = replyDrafts[thread.id]
    const body = draft?.body ?? ""
    if (!body.trim()) return false
    // AC19：requestKey 随草稿首次输入生成并保留到成功，响应丢失重试同键不重复提交
    const requestKey = draft?.requestKey ?? newRequestKey()
    try {
      await v2Api.addReply({ threadId: thread.id, body, requestKey })
      setReplyDrafts((prev) => {
        if (prev[thread.id]?.requestKey !== requestKey) return prev
        const next = { ...prev }
        delete next[thread.id]
        return next
      })
      const detail = await v2Api.readThread(thread.id)
      if (revision !== navigationRevision.current) return
      setDetails((prev) => ({
        ...prev,
        [thread.id]: {
          replies: detail.replies.items,
          complete: detail.replies.complete,
          nextCursor: detail.replies.nextCursor,
        },
      }))
      if (draftId) await refreshThreads(draftId, revision)
      return true
    } catch (err) {
      setError(v2Message(err))
      return false
    }
  }

  const toggleStatus = async (thread: V2Thread) => {
    const revision = navigationRevision.current
    try {
      await v2Api.setThreadStatus(
        thread.id,
        thread.status === "open" ? "resolved" : "open",
        newRequestKey()
      )
      if (draftId && revision === navigationRevision.current)
        await refreshThreads(draftId, revision)
    } catch (err) {
      if (revision === navigationRevision.current) setError(v2Message(err))
    }
  }

  const updateReply = async (
    threadId: string,
    replyId: string,
    body: string
  ) => {
    const revision = navigationRevision.current
    try {
      await v2Api.updateReply({
        replyId,
        body,
        requestKey: newRequestKey(),
      })
      const detail = await v2Api.readThread(threadId)
      if (revision !== navigationRevision.current) return
      setDetails((prev) => ({
        ...prev,
        [threadId]: {
          replies: detail.replies.items,
          complete: detail.replies.complete,
          nextCursor: detail.replies.nextCursor,
        },
      }))
      if (draftId) await refreshThreads(draftId, revision)
    } catch (err) {
      if (revision === navigationRevision.current) setError(v2Message(err))
      throw err
    }
  }

  const deleteReply = async (threadId: string, replyId: string) => {
    const revision = navigationRevision.current
    try {
      const result = await v2Api.deleteReply({
        replyId,
        requestKey: newRequestKey(),
      })
      if (revision !== navigationRevision.current) return
      if (result.threadDeleted) {
        setDetails((prev) => {
          const next = { ...prev }
          delete next[threadId]
          return next
        })
      } else {
        const detail = await v2Api.readThread(threadId)
        if (revision !== navigationRevision.current) return
        setDetails((prev) => ({
          ...prev,
          [threadId]: {
            replies: detail.replies.items,
            complete: detail.replies.complete,
            nextCursor: detail.replies.nextCursor,
          },
        }))
      }
      if (draftId) await refreshThreads(draftId, revision)
    } catch (err) {
      if (revision === navigationRevision.current) setError(v2Message(err))
    }
  }

  const deleteThread = async (thread: V2Thread) => {
    const revision = navigationRevision.current
    try {
      await v2Api.deleteThread({
        threadId: thread.id,
        requestKey: newRequestKey(),
      })
      if (revision !== navigationRevision.current) return
      setDetails((prev) => {
        const next = { ...prev }
        delete next[thread.id]
        return next
      })
      if (draftId) await refreshThreads(draftId, revision)
    } catch (err) {
      if (revision === navigationRevision.current) setError(v2Message(err))
    }
  }

  const loadMoreThreads = async () => {
    if (!draftId || threadPages.nextCursor === null) return
    const revision = navigationRevision.current
    const queryRevision = threadQueryRevision.current
    try {
      const page = await v2Api.listThreads(draftId, {
        ...threadQuery.current,
        cursor: threadPages.nextCursor,
      })
      if (
        revision !== navigationRevision.current ||
        queryRevision !== threadQueryRevision.current
      )
        return
      setThreads((prev) => [...prev, ...page.items])
      setThreadPages({ complete: page.complete, nextCursor: page.nextCursor })
    } catch (err) {
      setError(v2Message(err))
    }
  }

  const loadMoreReplies = async (thread: V2Thread) => {
    const current = details[thread.id]
    if (!current || current.nextCursor === null) return
    try {
      const detail = await v2Api.readThread(thread.id, current.nextCursor)
      setDetails((prev) => ({
        ...prev,
        [thread.id]: {
          replies: [...current.replies, ...detail.replies.items],
          complete: detail.replies.complete,
          nextCursor: detail.replies.nextCursor,
        },
      }))
    } catch (err) {
      setError(v2Message(err))
    }
  }

  const reloadNavigation = useCallback(async () => {
    const revision = ++organizationQueryRevision.current
    try {
      const navigationTree = await fetchNavigationTree()
      if (revision !== organizationQueryRevision.current) return
      setProjects(navigationTree.projects)
      setDrafts(navigationTree.drafts)
      setArchivedDrafts(navigationTree.archivedDrafts)
      setDirectories(navigationTree.directories)
      return navigationTree
    } catch (err) {
      if (revision !== organizationQueryRevision.current) return
      throw err
    }
  }, [fetchNavigationTree])

  const applySelectDraft = useCallback(
    (next: string | null, startEditing?: V2Draft) => {
      navigationRevision.current++
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}#v2${next ? `?draft=${encodeURIComponent(next)}` : ""}`
      )
      setError("")
      setStaleNotice(false)
      setContentLoading(false)
      setNavigationOpen(false)
      setCommentsOpen(false)
      setEditorDraft(null)
      setEditorDirty(false)
      setDraftId(next)
      threadQuery.current = {}
      threadQueryRevision.current++
      setThreadFilters({})
      setThreadAuthors([])
      setThreads([])
      setDetails({})
      setHistoryPage({ items: [], complete: true, nextCursor: null })
      setThreadPages({ complete: true, nextCursor: null })
      setVersion(null)
      setCompare(null)
      setMergeBase(null)
      setConflict(null)
      setSelectionConfirm(null)
      setFocusRequest(null)
      if (next) {
        const loaded = reloadDraft(next)
        const revision = navigationRevision.current
        void loaded.then((ready) => {
          if (ready && startEditing && revision === navigationRevision.current)
            setEditorDraft(startEditing)
        })
      }
    },
    [reloadDraft]
  )

  const liveStateRef = useRef({
    draftId,
    version,
    versions,
    editingContent,
    editorDirty,
    compare,
    reviewRevision,
  })
  useEffect(() => {
    liveStateRef.current = {
      draftId,
      version,
      versions,
      editingContent,
      editorDirty,
      compare,
      reviewRevision,
    }
  })

  // 复用宿主长轮询通知：首屏加载完成后基于服务端基线游标启动；
  // 连接异常由 syncIssue 负责指数退避重连，数据读取错误统一归口到 error，不伪装成断网重试。
  // 阅读最新版时自动无感更新正文、版本与评论；编辑态或查看历史版本时不打断，仅轻提示。
  useEffect(() => {
    if (loading) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let retryDelay = 2000
    const poll = async () => {
      let result: { version: number }
      try {
        if (syncCursor.current === null) {
          const baseline = await v2Api.syncVersion(controller.signal)
          if (controller.signal.aborted) return
          result = baseline
        } else
          result = await v2Api.waitForChanges(
            syncCursor.current,
            controller.signal
          )
        if (controller.signal.aborted) return
      } catch (cause) {
        if (controller.signal.aborted) return
        setSyncIssue(`实时同步已断开：${v2Message(cause)}`)
        const wait = retryDelay
        retryDelay = Math.min(retryDelay * 2, 30000)
        timer = setTimeout(() => void poll(), wait)
        return
      }

      try {
        if (result.version !== syncCursor.current) {
          const snap = liveStateRef.current
          const revision = navigationRevision.current
          const tree = await reloadNavigation()
          if (
            !tree ||
            revision !== navigationRevision.current ||
            controller.signal.aborted
          ) {
            if (!controller.signal.aborted)
              timer = setTimeout(() => void poll(), 500)
            return
          }
          const id = snap.draftId
          if (id) {
            const meta = [...tree.drafts, ...tree.archivedDrafts].find(
              (d) => d.id === id
            )
            if (!meta) {
              const current = liveStateRef.current
              if (current.draftId === id && !(current.editingContent && current.editorDirty)) {
                applySelectDraft(null)
                flashNotice("该笔记已被删除。")
              }
            } else {
              const pins = [
                snap.version?.versionId,
                snap.compare?.left.versionId,
                snap.compare?.right.versionId,
                threadQuery.current.versionId,
              ]
              const latest = await loadVersions(
                id,
                false,
                pins,
                controller.signal,
                Math.max(50, snap.versions.length - 1)
              )
              if (
                revision !== navigationRevision.current ||
                controller.signal.aborted
              ) {
                if (!controller.signal.aborted)
                  timer = setTimeout(() => void poll(), 500)
                return
              }
              setHistoryPage(latest)
              const visible = new Set(latest.items.map((item) => item.id))
              const invalid =
                threadQuery.current.versionId &&
                !visible.has(threadQuery.current.versionId) &&
                pins[3] === threadQuery.current.versionId
              if (invalid) {
                threadQuery.current = {}
                setThreadFilters({})
              }
              if (invalid || meta.reviewRevision !== snap.reviewRevision)
                await refreshThreads(id, revision)
              const head = latest.items[0]
              const current = liveStateRef.current
              if (
                head &&
                revision === navigationRevision.current &&
                !controller.signal.aborted &&
                current.draftId === id
              ) {
                const removed = current.compare
                  ? [current.compare.left, current.compare.right].some(
                      (side) => !visible.has(side.versionId)
                    )
                  : current.version && !visible.has(current.version.versionId)
                if (removed && !current.editingContent) {
                  setCompare(null)
                  setFocusRequest(null)
                  await loadVersion(id, head.id, revision)
                  flashNotice("查看的版本已移入回收站，已返回工作稿。")
                } else if (current.compare) {
                  if (
                    [current.compare.left, current.compare.right].some(
                      (side) =>
                        side.versionId === head.id &&
                        side.revision !== head.artifactId
                    )
                  )
                    setStaleNotice(true)
                } else if (
                  (!current.version || current.version.sequence === 0) &&
                  current.version?.revision !== head.artifactId
                ) {
                  if (current.editingContent) setStaleNotice(true)
                  else await loadVersion(id, head.id, revision)
                }
              }
            }
          }
          syncCursor.current = result.version
        }
        setSyncIssue("")
        retryDelay = 2000
        if (!controller.signal.aborted) void poll()
      } catch (cause) {
        if (controller.signal.aborted) return
        setSyncIssue("更新未完成，当前内容可能过期。" + v2Message(cause))
        timer = setTimeout(() => void poll(), retryDelay)
        retryDelay = Math.min(retryDelay * 2, 30000)
      }
    }
    void poll()
    return () => {
      controller.abort()
      if (timer) clearTimeout(timer)
    }
  }, [loading, reloadNavigation, loadVersion, flashNotice, refreshThreads, applySelectDraft])

  const patchDraft = useCallback(
    async (
      draftId: string,
      patch: {
        title?: string
        directoryId?: string
        archived?: boolean
        consensusStatus?: ConsensusStatus
        baseRevision?: string
        metadataRevision: number
      },
      requestKey: string
    ) => {
      setError("")
      try {
        const revision = navigationRevision.current
        await v2Api.updateDraft({ draftId, requestKey, ...patch })
        if (
          patch.consensusStatus === "agreed" &&
          revision === navigationRevision.current
        )
          await reloadDraft(draftId)
        await reloadNavigation()
        return true
      } catch (err) {
        setError(v2Message(err))
        return false
      }
    },
    [reloadNavigation, reloadDraft]
  )

  const copyDraftLink = useCallback(
    async (targetDraft: V2Draft) => {
      const url = `${window.location.origin}${window.location.pathname}#v2?draft=${encodeURIComponent(targetDraft.id)}`
      const text = formatMarkdownLink(targetDraft.title, url)
      try {
        await navigator.clipboard.writeText(text)
        flashNotice(`已复制链接：${targetDraft.title}`)
      } catch {
        setError("无法写入剪贴板，请允许浏览器访问剪贴板后重试。")
      }
    },
    [flashNotice]
  )

  async function quickSnapshot() {
    if (!draft || !version || version.sequence || archived || publishing) return
    const rev = navigationRevision.current
    const input = {
      draftId: draft.id,
      baseRevision: version.revision,
      snapshot: true,
    }
    const signature = JSON.stringify(input)
    const requestKey =
      pendingSave.current?.signature === signature
        ? pendingSave.current.requestKey
        : newRequestKey()
    pendingSave.current = { signature, requestKey }
    try {
      setPublishing(true)
      const result = await v2Api.saveDocument({ ...input, requestKey })
      if (rev !== navigationRevision.current) return
      pendingSave.current = null
      flashNotice("已留存 " + versionLabel(result.sequence))
      await reloadDraft(draft.id)
    } catch (e) {
      setError(v2Message(e))
    } finally {
      setPublishing(false)
    }
  }

  const saveWorkingCopy = useCallback(
    async (payload: {
      markdown?: string
      canvas?: BoardCanvas
      summary: string
    }) => {
      if (deletedExternally || !draft || (draft.kind !== "markdown" && draft.kind !== "board"))
        return false
      if (
        version &&
        !mergeBase &&
        !payload.summary &&
        ((payload.markdown !== undefined &&
          payload.markdown === version.rawMarkdown) ||
          (payload.canvas !== undefined &&
            JSON.stringify(payload.canvas) === JSON.stringify(version.canvas)))
      ) {
        clearBackup(draft.id, draft.kind)
        setConflict(null)
        setEditorDraft(null)
        setEditorDirty(false)
        return true
      }
      const revision = navigationRevision.current
      const input = {
        draftId: draft.id,
        baseRevision: mergeBase ?? version?.revision ?? "empty",
        ...(payload.markdown !== undefined
          ? { markdown: payload.markdown }
          : {}),
        ...(payload.canvas !== undefined ? { canvas: payload.canvas } : {}),
        ...(payload.summary ? { summary: payload.summary } : {}),
      }
      const signature = JSON.stringify(input)
      const requestKey =
        pendingSave.current?.signature === signature
          ? pendingSave.current.requestKey
          : newRequestKey()
      pendingSave.current = { signature, requestKey }
      setPublishing(true)
      setError("")
      try {
        if (archived) throw new Error("归档后不能保存，请先恢复。")
        const result = await v2Api.saveDocument({ ...input, requestKey })
        clearBackup(draft.id, draft.kind)
        if (revision !== navigationRevision.current) return true
        pendingSave.current = null
        setConflict(null)
        setMergeBase(null)
        setEditorDirty(false)
        setEditorDraft(null)
        const versionPage = await loadVersions(draft.id)
        if (revision !== navigationRevision.current) return true
        setHistoryPage(versionPage)
        await loadVersion(draft.id, result.versionId, revision)
        await reloadNavigation()
        return true
      } catch (err) {
        if (!pendingSave.current) {
          setError("工作稿已保存，请刷新以读取最新内容。")
          return true
        }
        if (revision === navigationRevision.current) {
          setError(v2Message(err))
          if (
            err instanceof Error &&
            "code" in err &&
            err.code === "version_conflict"
          ) {
            const latest = await v2Api
              .readVersion(draft.id, undefined)
              .catch(() => null)
            if (latest && revision === navigationRevision.current)
              setConflict({
                latest,
                local:
                  payload.markdown ?? JSON.stringify(payload.canvas, null, 2),
              })
          }
        }
      } finally {
        setPublishing(false)
      }
      return false
    },
    [draft, version, loadVersion, reloadNavigation, mergeBase, archived, deletedExternally]
  )

  const requestCancelEditing = useCallback(() => {
    if (editorDirty) {
      setConfirmState({
        title: "放弃未保存的修改",
        description: "当前编辑内容尚未保存，确定退出编辑？",
        confirmLabel: "放弃修改",
        destructive: true,
        onConfirm: () => {
          if (draft && (draft.kind === "markdown" || draft.kind === "board"))
            clearBackup(draft.id, draft.kind)
          if (deletedExternally) {
            applySelectDraft(null)
            return
          }
          setMergeBase(null)
          setConflict(null)
          setEditorDraft(null)
          setEditorDirty(false)
        },
      })
      return
    }
    if (deletedExternally) {
      applySelectDraft(null)
      return
    }
    setConflict(null)
    setMergeBase(null)
    setEditorDraft(null)
  }, [editorDirty, draft, deletedExternally, applySelectDraft])

  const selectDraft = useCallback(
    (next: string | null, startEditing?: V2Draft) => {
      // AC19：切换草稿不丢未提交正文与未保存编辑内容——有输入先确认
      if ((editingContent && editorDirty) || pending?.body.trim()) {
        setConfirmState({
          title: "切换草稿",
          description:
            editingContent && editorDirty
              ? "当前修改尚未保存，确定切换文档？"
              : "当前评论尚未提交，将保留在此标签页中。",
          confirmLabel: "确定切换",
          destructive: true,
          onConfirm: () => applySelectDraft(next, startEditing),
        })
        return
      }
      applySelectDraft(next, startEditing)
    },
    [editingContent, editorDirty, pending, applySelectDraft]
  )

  const deleteDraft = useCallback(
    async (targetDraftId: string, requestKey: string) => {
      setError("")
      try {
        if (
          (targetDraftId === draftId && editorDirty) ||
          comments[targetDraftId]?.body.trim() ||
          Object.values(replyDrafts).some(
            (item) => item.draftId === targetDraftId && item.body.trim()
          )
        ) {
          if (
            !window.confirm(
              "存在未保存的编辑、评论或回复。永久删除后无法继续提交这篇笔记的草稿，确定删除？"
            )
          )
            return false
        }
        await v2Api.deleteDraft({ draftId: targetDraftId, requestKey })
        const cleared = clearDraftBackups(targetDraftId)
        setReplyDrafts((old) =>
          Object.fromEntries(
            Object.entries(old).filter(
              ([, item]) => item.draftId !== targetDraftId
            )
          )
        )
        setComments((old) => {
          const next = { ...old }
          delete next[targetDraftId]
          return next
        })
        if (draftId === targetDraftId) applySelectDraft(null)
        await reloadNavigation()
        if (cleared) flashNotice("草稿已永久删除")
        else setError("草稿已删除，但浏览器暂存清理失败。")
        return true
      } catch (err) {
        setError(v2Message(err))
        return false
      }
    },
    [
      draftId,
      applySelectDraft,
      reloadNavigation,
      flashNotice,
      editorDirty,
      comments,
      replyDrafts,
      setReplyDrafts,
      setComments,
    ]
  )

  const loadCompare = async (leftVersionId: string, rightVersionId: string) => {
    if (!draftId) return
    const revision = ++navigationRevision.current
    setContentLoading(true)
    threadQuery.current = {}
    setThreadFilters({})
    try {
      setError("")
      // AC19-七轮：进入比较撤销 pending 定位请求（cancelled 为明确终态，返回阅读不复活）
      setFocusRequest((prev) =>
        prev && prev.status === "pending"
          ? {
              ...prev,
              status: "cancelled",
              message: "进入比较，定位请求已撤销。",
            }
          : prev
      )
      const [result, leftVersion, rightVersion, all] = await Promise.all([
        v2Api.compare(draftId, leftVersionId, rightVersionId),
        v2Api.readVersion(draftId, leftVersionId),
        v2Api.readVersion(draftId, rightVersionId),
        loadVersions(draftId, false, [], undefined, Infinity),
        refreshThreads(draftId, revision),
      ])
      if (revision !== navigationRevision.current) return
      if (
        result.left.revision !== leftVersion.revision ||
        result.right.revision !== rightVersion.revision
      )
        throw new Error("比较期间正文已变化，请重新比较。")
      setHistoryPage(all)
      syncLocation(draftId, rightVersionId, leftVersionId)
      setStaleNotice(false)
      setCompare({
        left: {
          versionId: result.left.versionId,
          sequence: result.left.sequence,
          kind: result.kind,
          revision: leftVersion.revision,
          blocks: leftVersion.blocks,
          canvas: leftVersion.canvas,
          manifest: leftVersion.manifest,
        },
        right: {
          versionId: result.right.versionId,
          sequence: result.right.sequence,
          kind: result.kind,
          revision: rightVersion.revision,
          blocks: rightVersion.blocks,
          canvas: rightVersion.canvas,
          manifest: rightVersion.manifest,
        },
        diff: result.diff,
      })
    } catch (err) {
      if (revision === navigationRevision.current) setError(v2Message(err))
    } finally {
      if (revision === navigationRevision.current) setContentLoading(false)
    }
  }

  const jumpToThread = async (thread: V2Thread) => {
    const revision = ++navigationRevision.current
    setFocusRequest(null)
    if (!window.matchMedia("(min-width: 80rem)").matches) setCommentsOpen(false)
    setError("")
    try {
      // AC19：三种不可跳转语义显式提示（unresolved 未配置 / corrupt 损坏），不静默
      if (thread.anchor.kind === "unresolved") {
        setError("该评论没有定位信息，无法跳转。")
        return
      }
      if (thread.anchor.kind === "corrupt") {
        setError("该评论的定位快照已损坏，无法跳转；请维护者检查数据。")
        return
      }
      setCompare(null)
      // AC19-三轮：跨版本校验使用新加载的版本数据（旧 state 在 await 后已过期）
      const anchor = thread.anchor
      const current =
        thread.versionId === version?.versionId ||
        (viewingHead && anchor.kind === "markdown" && version)
          ? version
          : draftId
            ? await loadVersion(draftId, thread.versionId, revision)
            : null
      if (!current || revision !== navigationRevision.current) return
      if (anchor.kind === "board") {
        // AC19-二轮：白板对象视口定位——先识别对象是否存在，不存在显式呈现
        const canvas = current.canvas
        if (!canvas) return
        const exists =
          canvas.nodes.some((item) => item.id === anchor.objectId) ||
          canvas.edges.some((item) => item.id === anchor.objectId)
        if (!exists) {
          setError("定位对象在该版本画布中不存在，无法定位。")
          return
        }
        setFocusRequest({
          requestId: newRequestKey(),
          versionId: thread.versionId,
          status: "pending",
          target: { objectId: anchor.objectId },
        })
        return
      }
      if (anchor.kind === "ui") {
        // AC19-二轮：UI 元素定位——页面必须在版本路由清单内，缺失显式不可定位
        const routes = current.manifest?.routes ?? {}
        if (anchor.page && !routes[anchor.page]) {
          setError(`目标页面 ${anchor.page} 不在该版本路由清单中，无法定位。`)
          return
        }
        setFocusRequest({
          requestId: newRequestKey(),
          versionId: thread.versionId,
          status: "pending",
          target: {
            page: anchor.page,
            tag: anchor.tag,
            id: anchor.id,
            text: anchor.text,
          },
        })
        return
      }
      const firstBlock =
        anchor.kind === "markdown"
          ? locateQuote(
              anchor,
              current.blocks ?? [],
              thread.versionId !== current.versionId ||
                Boolean(
                  thread.createdRevision &&
                  thread.createdRevision !== current.revision
                )
            )[0]?.block
          : null
      if (firstBlock === undefined) {
        setError("原文已变更或有多处匹配，无法准确定位。评论中保留了原始引用。")
        return
      }
      if (firstBlock !== null && firstBlock !== undefined) {
        requestAnimationFrame(() => {
          if (revision !== navigationRevision.current) return
          readerRef.current
            ?.querySelector(`[data-block="${firstBlock}"]`)
            ?.scrollIntoView({ block: "center" })
        })
      }
    } catch (err) {
      if (revision === navigationRevision.current) setError(v2Message(err))
    }
  }

  if (loading)
    return <p className="p-6 text-sm text-muted-foreground">加载中…</p>

  const openCount = threads.filter((thread) => thread.status === "open").length
  const commentCount =
    openCount && !Object.values(threadFilters).some(Boolean)
      ? String(openCount) + (threadPages.complete ? "" : "+")
      : ""
  const hasProjects =
    projects.length > 0 || drafts.length > 0 || archivedDrafts.length > 0
  const activeProjects = projects.filter((project) => !project.archivedAt)
  const soleProject =
    !drafts.length && activeProjects.length === 1 ? activeProjects[0] : null
  const folders = soleProject
    ? directories.filter(
        (directory) =>
          !directory.archivedAt &&
          !directory.ancestorArchived &&
          directory.projectId === soleProject.id
      )
    : []
  const sidebar = (
    <NavigationSidebar
      projects={projects}
      directories={directories}
      drafts={drafts}
      archivedDrafts={archivedDrafts}
      draftId={draftId}
      kindFilter={kindFilter}
      search={search}
      onKindFilter={setKindFilter}
      onSearch={setSearch}
      onSelectDraft={(id) => {
        selectDraft(id)
        setNavigationOpen(false)
      }}
      onPatchDraft={patchDraft}
      onDeleteDraft={deleteDraft}
      onCopyDraftLink={copyDraftLink}
      onRefresh={async () => {
        await reloadNavigation()
      }}
      onCreateDraft={(directoryId, projectId) =>
        setCreateDraftTarget({ directoryId, projectId })
      }
      onCreateProject={() => setCreation({ kind: "createProject" })}
    />
  )

  return (
    <WorkbenchShell
      title="笔记工作台"
      compactHeader
      mastWidth="var(--notes-nav-width)"
      headerAction={
        hasProjects && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="新建项目"
            title="新建项目"
            className="text-muted-foreground hover:text-foreground"
            onClick={() => setCreation({ kind: "createProject" })}
          >
            <FolderPlus className="size-4" />
          </Button>
        )
      }
      sidebarBody={sidebar}
      topbarLeft={
        <div className="flex min-w-0 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={hasProjects ? "md:hidden" : "hidden"}
            aria-label="项目与草稿"
            aria-expanded={navigationOpen}
            aria-controls="workbench-navigation"
            onClick={() => setNavigationOpen((open) => !open)}
          >
            <PanelLeft className="size-4" />
          </Button>
          {draft ? (
            <div className="flex min-w-0 items-center gap-2">
              {(draftProject || draftDirectory) && (
                <span className="hidden max-w-48 truncate text-xs text-muted-foreground xl:inline">
                  {[draftProject?.name, draftDirectory?.name]
                    .filter(Boolean)
                    .join(" / ")}
                  <span className="mx-1.5 text-border">/</span>
                </span>
              )}
              <strong
                title={draft.title}
                className="truncate text-sm font-semibold tracking-tight text-foreground"
              >
                {draft.title}
              </strong>
            </div>
          ) : (
            <span className="text-sm font-medium text-muted-foreground md:hidden">
              笔记工作台
            </span>
          )}
        </div>
      }
      topbarActions={
        <>
          {contentLoading && (
            <span
              role="status"
              className="hidden text-xs text-muted-foreground xl:inline"
            >
              正在读取…
            </span>
          )}
          {staleNotice && !editingContent && (
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                draftId &&
                void (compare
                  ? loadCompare(compare.left.versionId, compare.right.versionId)
                  : reloadDraft(draftId))
              }
            >
              正文有更新，刷新
            </Button>
          )}
          {draft && version && viewingHead && !compare && !editingContent && (
            <Select
              disabled={
                contentLoading ||
                archived ||
                publishing ||
                version.revision !== versions[0]?.artifactId
              }
              value={draft.consensusStatus ?? "discussing"}
              items={[
                { value: "discussing", label: "讨论中" },
                { value: "pending_confirm", label: "待确认" },
                { value: "agreed", label: "已达成共识" },
              ]}
              onValueChange={(nextStatus) => {
                void patchDraft(
                  draft.id,
                  {
                    consensusStatus: nextStatus as ConsensusStatus,
                    baseRevision: version.revision,
                    metadataRevision: draft.metadataRevision,
                  },
                  newRequestKey()
                )
              }}
            >
              <SelectTrigger
                aria-label="共识状态"
                variant="ghost"
                className="text-xs max-sm:gap-1 max-sm:px-1"
              >
                <span>
                  {draft.consensusStatus === "agreed"
                    ? "已达成共识"
                    : draft.consensusStatus === "pending_confirm"
                      ? "待确认"
                      : "讨论中"}
                </span>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="discussing">讨论中</SelectItem>
                <SelectItem value="pending_confirm">待确认</SelectItem>
                <SelectItem value="agreed">已达成共识</SelectItem>
              </SelectContent>
            </Select>
          )}
          {draft && version && !compare && !editingContent && (
            <VersionManager
              onVersions={setHistoryPage}
              key={draft.id}
              draftId={draft.id}
              current={version}
              historyPage={historyPage}
              disabled={publishing || contentLoading}
              archived={archived}
              onView={(id) => {
                setFocusRequest(null)
                void reloadDraft(draft.id, id)
              }}
              onCompare={(left, right) => void loadCompare(left, right)}
              onChange={(message, removed) => {
                flashNotice(message)
                if (removed && removed === threadQuery.current.versionId) {
                  threadQuery.current = {}
                  setThreadFilters({})
                }
                if (removed === version.versionId) setFocusRequest(null)
                void reloadDraft(
                  draft.id,
                  removed === version.versionId ? undefined : version.versionId
                )
              }}
            />
          )}
          {draft && version && !compare && !editingContent && (
            <div className="ml-1 flex items-center border-l pl-1 max-sm:ml-0">
              <Button
                variant={commentsOpen ? "secondary" : "ghost"}
                className="gap-1 px-2 text-xs max-sm:px-1.5"
                aria-label={
                  commentsOpen
                    ? "收起评论"
                    : commentCount
                      ? `展开评论，${commentCount} 条待解决`
                      : "展开评论"
                }
                title={commentsOpen ? "收起评论" : "展开评论"}
                aria-expanded={commentsOpen}
                aria-controls="note-comments"
                onClick={() => setCommentsOpen((open) => !open)}
              >
                {commentsOpen && <ArrowLeft className="size-4 xl:hidden" />}
                <MessageSquare
                  className={commentsOpen ? "hidden size-4 xl:block" : "size-4"}
                />
                <span className="hidden xl:inline">评论</span>
                <span className="hidden sm:inline xl:hidden">
                  {commentsOpen ? "正文" : "评论"}
                </span>
                {!commentsOpen && commentCount}
              </Button>
            </div>
          )}
          {draft && !viewingHead && !compare && !editingContent && (
            <Button
              className="text-xs"
              onClick={() => void reloadDraft(draft.id)}
            >
              返回工作稿
            </Button>
          )}
          {draft &&
            viewingHead &&
            !archived &&
            !publishing &&
            version &&
            (draft.kind === "markdown" || draft.kind === "board") &&
            !compare &&
            !contentLoading &&
            !editingContent && (
              <Button
                type="button"
                className="px-3 text-xs max-sm:px-2"
                onClick={() => setEditorDraft(draft)}
              >
                <Pencil className="size-3.5 max-sm:hidden" />
                编辑
              </Button>
            )}
          {compare && (
            <Button
              type="button"
              variant="outline"
              className="px-3 text-xs"
              onClick={() => {
                setCompare(null)
                if (draftId) void reloadDraft(draftId, version?.versionId)
              }}
            >
              <ArrowLeft className="size-3.5" />
              返回阅读
            </Button>
          )}
          {draft && (markdownLinkText || referenceText) && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label="更多草稿操作"
                    title="更多草稿操作"
                  />
                }
              >
                <MoreHorizontal className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {version && !editingContent && !compare && (
                  <>
                    {viewingHead && !archived && (
                      <DropdownMenuItem
                        disabled={publishing || contentLoading}
                        onClick={() => void quickSnapshot()}
                      >
                        留存历史版本
                      </DropdownMenuItem>
                    )}
                    {versions[1] && (
                      <DropdownMenuItem
                        onClick={() =>
                          void loadCompare(versions[1].id, versions[0].id)
                        }
                      >
                        比较工作稿与最近版本
                      </DropdownMenuItem>
                    )}
                    {versions[2] && (
                      <DropdownMenuItem
                        onClick={() =>
                          void loadCompare(versions[2].id, versions[1].id)
                        }
                      >
                        比较最近两个历史版本
                      </DropdownMenuItem>
                    )}
                  </>
                )}
                {markdownLinkText && (
                  <DropdownMenuItem
                    onClick={async () => {
                      const revision = navigationRevision.current
                      try {
                        await navigator.clipboard.writeText(markdownLinkText)
                        if (revision === navigationRevision.current) {
                          setCopiedLink(markdownLinkText)
                          flashNotice(`已复制链接：${draft?.title ?? ""}`)
                        }
                      } catch {
                        if (revision === navigationRevision.current)
                          setError(
                            "无法写入剪贴板，请允许浏览器访问剪贴板后重试。"
                          )
                      }
                    }}
                  >
                    {copiedLink === markdownLinkText ? (
                      <Check className="size-4" />
                    ) : (
                      <Link2 className="size-4" />
                    )}
                    {copiedLink === markdownLinkText
                      ? "已复制链接"
                      : "复制链接"}
                  </DropdownMenuItem>
                )}
                {referenceText && (
                  <DropdownMenuItem
                    onClick={async () => {
                      const revision = navigationRevision.current
                      try {
                        await navigator.clipboard.writeText(referenceText)
                        if (revision === navigationRevision.current)
                          setCopiedReference(referenceText)
                      } catch {
                        if (revision === navigationRevision.current)
                          setError(
                            "无法写入剪贴板，请允许浏览器访问剪贴板后重试。"
                          )
                      }
                    }}
                  >
                    <Copy className="size-4" />
                    {copiedReference === referenceText
                      ? "已复制引用"
                      : "复制引用 JSON"}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </>
      }
    >
      {creation && (
        <OrganizationEditor
          action={creation}
          directories={directories}
          onRefresh={async () => {
            await reloadNavigation()
          }}
          onClose={() => setCreation(null)}
        />
      )}
      {navigationOpen && hasProjects && (
        <div
          id="workbench-navigation"
          className="shrink-0 border-b bg-sidebar p-3 md:hidden"
        >
          <div className="max-h-[50vh] overflow-y-auto">{sidebar}</div>
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
        {archived && (
          <p role="status" className="border-b px-4 py-2 text-xs">
            已归档 · 只读。恢复后可继续编辑和讨论。
          </p>
        )}
        {(commentIssue || replyIssue) && (
          <p role="alert">评论暂存失败，请在离开前复制输入内容。</p>
        )}
        {deletedExternally && (
          <p className="shrink-0 px-4 py-2 text-sm text-destructive" role="alert">
            原笔记已被删除，无法继续保存。请先复制内容，退出后将丢失本地修改。
          </p>
        )}
        {!deletedExternally && editingContent && staleNotice && (
          <p className="px-4 py-2 text-xs" role="status">
            工作稿已更新。本地修改已保留，保存时将检查冲突。
          </p>
        )}
        {!deletedExternally && conflict && editingContent && draft && (
          <section className="max-h-[45vh] shrink-0 overflow-auto border-b p-3 text-sm">
            <p role="alert">
              保存冲突。对照最新内容，在编辑器中合并。采用本地内容也需再次保存。
            </p>
            <div className="grid grid-cols-2 gap-3">
              <pre className="break-all whitespace-pre-wrap">
                冲突时的本地修改
                <hr />
                {conflict.local}
              </pre>
              <pre className="break-all whitespace-pre-wrap">
                最新工作稿
                <hr />
                {conflict.latest.rawMarkdown ??
                  JSON.stringify(conflict.latest.canvas, null, 2)}
              </pre>
            </div>
            <div className="sticky bottom-0 flex flex-wrap gap-2 bg-background py-2">
              <Button
                disabled={
                  archived ||
                  publishing ||
                  mergeBase === conflict.latest.revision
                }
                onClick={() => {
                  setMergeBase(conflict.latest.revision)
                  setStaleNotice(false)
                  setError("")
                }}
              >
                {mergeBase === conflict.latest.revision
                  ? "合并后请再次保存"
                  : "保留本地内容，手动合并"}
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  if (!window.confirm("确定放弃本地修改并载入最新工作稿？"))
                    return
                  clearBackup(
                    draft.id,
                    draft.kind === "board" ? "board" : "markdown"
                  )
                  setVersion(conflict.latest)
                  setConflict(null)
                  setMergeBase(null)
                  resetEditor((n) => n + 1)
                  setStaleNotice(false)
                  setError("")
                }}
              >
                采用最新内容
              </Button>
            </div>
          </section>
        )}
        {pending &&
          versions.some(
            (item) =>
              item.id === pending.versionId &&
              item.artifactId !== pending.revision
          ) && (
            <p className="border-b p-2 text-xs" role="alert">
              评论原文已变化，请重新选择目标。输入的评论将保留。
            </p>
          )}
        {syncIssue && (
          <p
            role="status"
            className="border-b bg-amber-500/10 px-4 py-2 text-xs text-amber-700 dark:text-amber-300"
          >
            {syncIssue}；连接恢复后自动同步。
          </p>
        )}
        {error && (
          <div className="border-b px-4 py-2">
            <Alert className="border-destructive/40 bg-destructive/5 py-1.5 text-destructive">
              <AlertCircle className="size-4" />
              <AlertDescription className="text-xs text-destructive">
                {error}
              </AlertDescription>
              <AlertAction>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="关闭错误提示"
                  onClick={() => setError("")}
                >
                  <X className="size-3.5" />
                </Button>
              </AlertAction>
            </Alert>
          </div>
        )}
        {!draft ? (
          <main className="wb-main flex flex-1 items-center justify-center">
            <div className="w-full max-w-lg">
              <WorkbenchEmptyState
                title={
                  !hasProjects
                    ? "还没有项目"
                    : drafts.length
                      ? "选择一篇笔记"
                      : soleProject && !folders.length
                        ? "还没有目录"
                        : "还没有笔记"
                }
                action={
                  !hasProjects ? (
                    <Button
                      onClick={() => setCreation({ kind: "createProject" })}
                    >
                      <FolderPlus />
                      新建项目
                    </Button>
                  ) : soleProject && !folders.length ? (
                    <Button
                      onClick={() =>
                        setCreation({
                          kind: "createDirectory",
                          projectId: soleProject.id,
                        })
                      }
                    >
                      <FolderPlus />
                      新建目录
                    </Button>
                  ) : soleProject && folders.length === 1 ? (
                    <Button
                      onClick={() =>
                        setCreateDraftTarget({
                          projectId: soleProject.id,
                          directoryId: folders[0].id,
                        })
                      }
                    >
                      <Plus />
                      新建笔记
                    </Button>
                  ) : (
                    <Button
                      className="md:hidden"
                      variant="outline"
                      onClick={() => setNavigationOpen(true)}
                    >
                      <PanelLeft className="size-4" />
                      打开项目
                    </Button>
                  )
                }
              />
            </div>
          </main>
        ) : editingContent &&
          draft &&
          (draft.kind === "markdown" || draft.kind === "board") ? (
          draft.kind === "markdown" ? (
            <MarkdownEditor
              versionId={version?.versionId}
              revision={version?.revision ?? "empty"}
              key={draft.id + freshEditor}
              initialMarkdown={
                version?.rawMarkdown ??
                version?.blocks.map((block) => block.text).join("\n\n") ??
                `# ${draft.title}\n\n`
              }
              draftStorageKey={buildLocalDraftKey(draft.id, "markdown")}
              saving={publishing}
              deletedExternally={deletedExternally}
              onDirtyChange={setEditorDirty}
              onSave={(markdown, summary) =>
                saveWorkingCopy({ markdown, summary })
              }
              onCancel={requestCancelEditing}
            />
          ) : (
            <BoardEditor
              key={draft.id + freshEditor}
              revision={version?.revision ?? "empty"}
              draftStorageKey={buildLocalDraftKey(draft.id, "board")}
              initialCanvas={
                version?.canvas ?? {
                  nodes: [
                    {
                      id: `node-${crypto.randomUUID().slice(0, 8)}`,
                      type: "text",
                      x: 120,
                      y: 120,
                      width: 240,
                      height: 100,
                      text: draft.title,
                    },
                  ],
                  edges: [],
                }
              }
              saving={publishing}
              deletedExternally={deletedExternally}
              onDirtyChange={setEditorDirty}
              onSave={(canvas, summary) =>
                saveWorkingCopy({ canvas, summary }).then(() => undefined)
              }
              onCancel={requestCancelEditing}
            />
          )
        ) : compare ? (
          <CompareView
            readOnly={archived}
            compare={compare}
            versions={versions}
            rows={
              compare.left.kind === "markdown"
                ? blockDiff(
                    compare.left.blocks ?? [],
                    compare.right.blocks ?? []
                  )
                : []
            }
            leftThreads={threads.filter(
              (thread) => thread.versionId === compare.left.versionId
            )}
            rightThreads={threads.filter(
              (thread) => thread.versionId === compare.right.versionId
            )}
            details={details}
            replyDrafts={replyDrafts}
            leftRef={leftRef}
            rightRef={rightRef}
            onChangeCompare={(leftId, rightId) =>
              void loadCompare(leftId, rightId)
            }
            onSelect={(scope) => proposeSelectionComment(scope)}
            onCommentDocument={(scope) =>
              beginComment(scope, { kind: "document" })
            }
            onTargetSelect={(scope, target) =>
              beginComment(scope, target, {
                versionId:
                  scope === "left"
                    ? compare.left.versionId
                    : compare.right.versionId,
              })
            }
            onPendingBody={(body) =>
              setPending((prev) =>
                prev
                  ? {
                      ...prev,
                      body,
                      requestKey:
                        prev.body === body ? prev.requestKey : newRequestKey(),
                    }
                  : prev
              )
            }
            onSubmit={submitComment}
            onCancel={() => setPending(null)}
            onReplyDraft={(threadId, body) =>
              setReplyDrafts((prev) => ({
                ...prev,
                // 修改正文代表新请求；原文未变的失败重试沿用原键。
                [threadId]: {
                  draftId,
                  body,
                  requestKey:
                    prev[threadId]?.body === body
                      ? prev[threadId].requestKey
                      : newRequestKey(),
                },
              }))
            }
            onReply={submitReply}
            onUpdateReply={updateReply}
            onDeleteReply={deleteReply}
            onDeleteThread={deleteThread}
            onToggle={toggleStatus}
            onJump={jumpToThread}
            pending={pending}
          />
        ) : (
          <div className="flex min-h-0 flex-1">
            <div
              className={
                commentsOpen && version
                  ? "hidden min-h-0 min-w-0 flex-1 flex-col xl:flex"
                  : "flex min-h-0 min-w-0 flex-1 flex-col"
              }
            >
              {(() => {
                const Reader = readerFor(draft.kind)
                if (!version)
                  return (
                    <div
                      role="status"
                      className="flex flex-1 flex-col items-start gap-3 p-6 text-sm text-muted-foreground"
                    >
                      <p>
                        {contentLoading
                          ? "正在读取版本…"
                          : versions.length
                            ? "版本尚未加载成功。请根据错误提示处理后重新打开。"
                            : draft.kind === "ui"
                              ? "等待 Agent 导入界面"
                              : "暂无正文"}
                      </p>
                      {!contentLoading && versions.length > 0 && (
                        <Button
                          onClick={() => {
                            void reloadDraft(draft.id)
                          }}
                        >
                          返回工作稿
                        </Button>
                      )}
                      {!contentLoading &&
                        !archived &&
                        versions.length === 0 &&
                        (draft.kind === "markdown" ||
                          draft.kind === "board") && (
                          <Button
                            size="sm"
                            onClick={() => setEditorDraft(draft)}
                          >
                            <Plus data-icon="inline-start" />
                            开始编写
                          </Button>
                        )}
                    </div>
                  )
                if (!Reader)
                  return (
                    <p className="flex-1 p-6 text-sm text-muted-foreground">
                      {kindLabel(draft.kind)}阅读器未接入。
                    </p>
                  )
                return (
                  <Reader
                    key={version.revision}
                    version={version}
                    threads={versionThreads}
                    containerRef={readerRef}
                    onSelect={() => proposeSelectionComment("reading")}
                    onOpenThread={(id) => {
                      setCommentsOpen(true)
                      requestAnimationFrame(() => {
                        const card = document.getElementById("discussion-" + id)
                        card?.scrollIntoView({ block: "center" })
                        card?.focus({ preventScroll: true })
                      })
                    }}
                    // AC01：普通阅读模式的白板节点/边与 UI 元素评论接线——目标绑定当前阅读
                    // 版本身份（beginComment 在点击时刻取 version?.versionId 固化到 pending）
                    onTargetSelect={
                      archived
                        ? undefined
                        : (target) => beginComment("reading", target)
                    }
                    focusRequest={focusRequest}
                    onReport={reportFocus}
                    onEdit={
                      !archived && draft.kind === "board" && viewingHead
                        ? () => setEditorDraft(draft)
                        : undefined
                    }
                  />
                )
              })()}
            </div>
            <ThreadPanel
              readOnly={archived}
              onOpenFilters={() => {
                if (!draftId || historyPage.complete) return
                const revision = navigationRevision.current
                void loadVersions(draftId, false, [], undefined, Infinity)
                  .then((items) => {
                    if (revision === navigationRevision.current)
                      setHistoryPage(items)
                  })
                  .catch((err) => {
                    if (revision === navigationRevision.current)
                      setError(v2Message(err))
                  })
              }}
              composing={Boolean(pending)}
              currentVersionId={version?.versionId}
              className={
                commentsOpen && version
                  ? "min-h-0 flex-1 xl:flex-none"
                  : "hidden"
              }
              filters={threadFilters}
              authors={threadAuthors}
              canCommentDocument={Boolean(
                !archived && draft && version && !compare && !editingContent
              )}
              onCommentDocument={() =>
                beginComment("reading", { kind: "document" })
              }
              onRequestConfirm={setConfirmState}
              onFilters={(filters) => {
                threadQuery.current = filters
                setThreadFilters(filters)
                if (draftId)
                  void refreshThreads(draftId).catch((cause) =>
                    setError(v2Message(cause))
                  )
              }}
              threads={threads}
              details={details}
              versions={versions}
              replyDrafts={replyDrafts}
              pages={threadPages}
              onReplyDraft={(threadId, body) =>
                setReplyDrafts((prev) => ({
                  ...prev,
                  // 修改正文代表新请求；原文未变的失败重试沿用原键。
                  [threadId]: {
                    draftId,
                    body,
                    requestKey:
                      prev[threadId]?.body === body
                        ? prev[threadId].requestKey
                        : newRequestKey(),
                  },
                }))
              }
              onReply={submitReply}
              onUpdateReply={updateReply}
              onDeleteReply={deleteReply}
              onDeleteThread={deleteThread}
              onToggle={toggleStatus}
              onJump={jumpToThread}
              onLoadMore={loadMoreThreads}
              onLoadReplies={loadMoreReplies}
            />
          </div>
        )}
        {autoNotice && (
          <div
            role="status"
            className="fixed right-5 bottom-5 z-40 flex items-center gap-1.5 rounded-lg border border-border/80 bg-popover px-3 py-2 text-xs font-medium text-popover-foreground shadow-md"
          >
            <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>{autoNotice}</span>
          </div>
        )}
        {selectionConfirm && (
          <div
            ref={selectionBubbleRef}
            role="toolbar"
            aria-label="划词操作"
            className="fixed z-30 flex -translate-x-1/2 -translate-y-full items-center gap-0.5 rounded-lg border border-border/80 bg-popover p-1 text-popover-foreground shadow-md"
            style={{ left: selectionConfirm.x, top: selectionConfirm.y }}
          >
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="px-2 text-xs font-medium"
              onMouseDown={(event) => event.preventDefault()}
              onClick={async () => {
                const picked = selectionConfirm
                if (!picked.quoteText) return
                try {
                  await navigator.clipboard.writeText(picked.quoteText)
                  setSelectionConfirm((prev) =>
                    prev === picked ? { ...prev, copied: true } : prev
                  )
                  setTimeout(() => {
                    setSelectionConfirm((prev) => (prev?.copied ? null : prev))
                  }, 700)
                } catch {
                  setSelectionConfirm(null)
                  setError("无法写入剪贴板，请允许浏览器访问剪贴板后重试。")
                }
              }}
            >
              {selectionConfirm.copied ? (
                <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <Copy className="size-3.5" />
              )}
              {selectionConfirm.copied ? "已复制" : "复制"}
            </Button>
            <span aria-hidden="true" className="h-4 w-px bg-border" />
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="px-2 text-xs font-medium"
              onMouseDown={(event) => event.preventDefault()}
              disabled={archived}
              onClick={() => {
                const picked = selectionConfirm
                setSelectionConfirm(null)
                if (
                  picked.revision !==
                  (picked.scope === "reading"
                    ? version
                    : compare?.[picked.scope]
                  )?.revision
                ) {
                  setError("正文已变化，请重新选择。")
                  return
                }
                beginComment(picked.scope, picked.target)
              }}
            >
              <MessageSquare className="size-3.5" />
              评论
            </Button>
          </div>
        )}
        {!archived && pending && !compare && (
          <CommentComposer
            title={
              pending.target.kind === "document"
                ? `整篇评论 · ${versionLabel(pending.sequence)}`
                : `定位评论 · ${versionLabel(pending.sequence)}`
            }
            pending={pending}
            onBody={(body) =>
              setPending((prev) =>
                prev
                  ? {
                      ...prev,
                      body,
                      requestKey:
                        prev.body === body ? prev.requestKey : newRequestKey(),
                    }
                  : prev
              )
            }
            onSubmit={submitComment}
            onCancel={() => setPending(null)}
          />
        )}
        {createDraftTarget && (
          <CreateDraftDialog
            directoryId={createDraftTarget.directoryId}
            onCreated={async (createdId) => {
              setCreateDraftTarget(null)
              const tree = await reloadNavigation()
              selectDraft(createdId, tree?.drafts.find((item) => item.id === createdId))
            }}
            onClose={() => setCreateDraftTarget(null)}
          />
        )}
        {confirmState && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open && !confirmBusy) setConfirmState(null)
            }}
          >
            <DialogContent className="sm:max-w-sm">
              <DialogHeader>
                <DialogTitle>{confirmState.title}</DialogTitle>
              </DialogHeader>
              <p className="text-sm leading-relaxed text-muted-foreground">
                {confirmState.description}
              </p>
              <DialogFooter>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={confirmBusy}
                  onClick={() => setConfirmState(null)}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  variant={confirmState.destructive ? "destructive" : "default"}
                  disabled={confirmBusy}
                  onClick={async () => {
                    if (confirmBusy) return
                    setConfirmBusy(true)
                    try {
                      await confirmState.onConfirm()
                      setConfirmState(null)
                    } finally {
                      setConfirmBusy(false)
                    }
                  }}
                >
                  {confirmBusy
                    ? "处理中…"
                    : (confirmState.confirmLabel ?? "确定")}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </div>
    </WorkbenchShell>
  )
}
