"use client"

// 工作台 v2 协作视图（唯一产品入口，Q01/Q02）：
// 项目/目录/草稿导航 → 版本阅读（冻结块投影 + 锚点高亮 + 授权图片）→ 划选评论/整篇评论 →
// 回复与状态 → 版本比较与两版分别评论。未提交评论在切换版本与失败重试时保留。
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
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu"
import { WorkbenchEmptyState, WorkbenchShell } from "@/ui/workbench-shell"
import {
  AlertCircle,
  MessageSquare,
  ArrowLeft,
  GitCompareArrows,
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
  loadAssetUrl,
  newRequestKey,
  v2Api,
  versionOptionLabel,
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
  type V2VersionItem,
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

/** AC19：版本列表全量（游标为数字序号）。 */
const collectAllVersions = async (
  draftId: string
): Promise<V2VersionItem[]> => {
  const items: V2VersionItem[] = []
  let cursor: number | undefined
  do {
    const page = await v2Api.listVersions(draftId, cursor)
    if (cursor === undefined && page.workingCopy) items.push(page.workingCopy)
    items.push(...page.items)
    cursor = typeof page.nextCursor === "number" ? page.nextCursor : undefined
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
  const [versions, setVersions] = useState<V2VersionItem[]>([])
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
  const [pending, setPending] = useState<PendingComment | null>(null)
  // AC19：回复草稿携带 requestKey——响应丢失重试复用同键，不重复提交
  const [replyDrafts, setReplyDrafts] = useState<
    Record<string, { body: string; requestKey: string }>
  >({})
  const [archivedDrafts, setArchivedDrafts] = useState<V2Draft[]>([])
  const [, setCompareWith] = useState<string>("")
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
  const assetUrlsRef = useRef<string[]>([])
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

  const draft =
    [...drafts, ...archivedDrafts].find((item) => item.id === draftId) ?? null
  const draftProject = draft
    ? (projects.find((item) => item.id === draft.projectId) ?? null)
    : null
  const draftDirectory = draft
    ? (directories.find((item) => item.id === draft.directoryId) ?? null)
    : null
  const viewingHead = !version || version.versionId === versions[0]?.id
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
  const [editingContent, setEditingContent] = useState(false)
  const [editorDirty, setEditorDirty] = useState(false)
  useBeforeUnloadGuard(editingContent && editorDirty)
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
    return {
      projects: projectItems,
      drafts: draftItems,
      archivedDrafts: archivedItems,
      directories: directoryPages.flat(),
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
        const [versionItems, threadPage] = await Promise.all([
          collectAllVersions(target),
          v2Api.listThreads(target),
        ])
        setVersions(versionItems)
        setThreads(threadPage.items)
        setThreadAuthors(threadPage.authorActors)
        setThreadPages({
          complete: threadPage.complete,
          nextCursor: threadPage.nextCursor,
        })
        setReviewRevision(threadPage.reviewRevision)
        if (versionItems.length > 0)
          await loadVersion(target, linkedVersion ?? versionItems[0]?.id)
        if (linkedVersion && params.get("compare")) {
          const compareResult = await v2Api.compare(
            target,
            params.get("compare")!,
            linkedVersion
          )
          const [leftVersion, rightVersion] = await Promise.all([
            v2Api.readVersion(target, compareResult.left.versionId),
            v2Api.readVersion(target, compareResult.right.versionId),
          ])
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
        const [versionItems] = await Promise.all([
          collectAllVersions(targetDraftId),
          refreshThreads(targetDraftId, revision),
        ])
        if (revision !== navigationRevision.current) return
        setVersions(versionItems)
        if (versionItems.length > 0)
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
        return versionItems.length > 0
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

  // 图片：授权 fetch → blob URL（token 不进入 URL）；阅读区与比较两侧共用
  useEffect(() => {
    const containers = [
      readerRef.current,
      leftRef.current,
      rightRef.current,
    ].filter(Boolean) as HTMLElement[]
    if (containers.length === 0) return
    const images = containers.flatMap((container) =>
      Array.from(
        container.querySelectorAll<HTMLImageElement>("img[data-asset]")
      )
    )
    if (images.length === 0) return
    let cancelled = false
    ;(async () => {
      // 比较模式下图片归属各自侧版本；阅读模式归属当前版本
      const sideOf = (image: HTMLImageElement) =>
        leftRef.current?.contains(image)
          ? compare?.left.versionId
          : rightRef.current?.contains(image)
            ? compare?.right.versionId
            : version?.versionId
      for (const image of images) {
        const path = image.getAttribute("data-asset") ?? ""
        const ownerVersionId = sideOf(image)
        if (!ownerVersionId) continue
        try {
          const url = await loadAssetUrl(ownerVersionId, path)
          if (cancelled) {
            URL.revokeObjectURL(url)
            return
          }
          assetUrlsRef.current.push(url)
          image.src = url
          image.removeAttribute("data-asset")
        } catch {
          image.setAttribute("alt", `资源缺失：${path}`)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [version, compare])

  useEffect(
    () => () => {
      for (const url of assetUrlsRef.current.splice(0)) URL.revokeObjectURL(url)
    },
    []
  )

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

  // 划选评论：从选区反推块与码点范围；跨块生成有序 segments（阅读区与比较两侧共用）
  // 划选评论：从选区经投影 spans 反推块与码点范围；跨块生成有序 segments
  //（阅读区与比较两侧共用；表格块经行/列分隔符映射，不再被排除——AC17-三轮）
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
    const frozenCps = new Map<number, string[]>()
    for (const element of blocks) {
      if (!range.intersectsNode(element)) continue
      const kind = element.dataset.blockKind ?? "markdown"
      const blockIndex = Number(element.dataset.block)
      const frozen = sideBlocks.find((block) => block.index === blockIndex)
      if (!frozen) return null
      const { spans, text, length } = buildProjectionSpans(element, kind)
      // 投影不变量：重建投影必须与冻结文本逐字一致，不一致显式失败（不猜测）
      if (text !== frozen.text || length !== [...frozen.text].length) {
        setError("该段落内容与冻结投影不一致，无法创建定位评论。")
        return null
      }
      frozenCps.set(blockIndex, [...frozen.text])
      // AC17-四轮：范围与各块求交——端点在本块内取实际偏移，否则取块边界
      //（跨块中间块覆盖全文）；此前以整条 Range 的两端查每块 spans，
      // 跨块时另一端必为 null 而被拒绝。
      const startInside = element.contains(range.startContainer)
      const endInside = element.contains(range.endContainer)
      const startCp = startInside
        ? projectionOffsetFor(spans, range.startContainer, range.startOffset)
        : 0
      const endCp = endInside
        ? projectionOffsetFor(spans, range.endContainer, range.endOffset)
        : length
      if ((startInside && startCp === null) || (endInside && endCp === null)) {
        setError("该段落内容与冻结投影不一致，无法创建定位评论。")
        return null
      }
      const start = Math.min(startCp ?? 0, endCp ?? length)
      const end = Math.max(startCp ?? 0, endCp ?? length)
      if (end <= start) continue
      // 码点单位截取（String.slice 是 UTF-16——emoji 代理对会被截断，AC17-四轮）
      const cps = frozenCps.get(blockIndex) ?? []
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
    setSelectionConfirm({ scope, target, quoteText, x, y })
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
        prev.versionId === targetVersionId &&
        JSON.stringify(prev.target) === JSON.stringify(target)
          ? { ...prev, scope }
          : {
              versionId: targetVersionId,
              sequence: targetSequence ?? 0,
              target,
              body: "",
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
        description: "当前评论尚未提交，更换目标将丢弃已有输入。",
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
    } catch (err) {
      if (revision !== organizationQueryRevision.current) return
      throw err
    }
  }, [fetchNavigationTree])

  const liveStateRef = useRef({
    draftId,
    version,
    versions,
    editingContent,
    compare,
    reviewRevision,
  })
  useEffect(() => {
    liveStateRef.current = {
      draftId,
      version,
      versions,
      editingContent,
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
          syncCursor.current = baseline.version
        }
        result = await v2Api.waitForChanges(
          syncCursor.current,
          controller.signal
        )
        if (controller.signal.aborted) return
        setSyncIssue("")
        retryDelay = 2000
      } catch (cause) {
        if (controller.signal.aborted) return
        setSyncIssue(`实时同步已断开：${v2Message(cause)}`)
        const wait = retryDelay
        retryDelay = Math.min(retryDelay * 2, 30000)
        timer = setTimeout(() => void poll(), wait)
        return
      }

      if (result.version !== syncCursor.current) {
        syncCursor.current = result.version
        try {
          const snap = liveStateRef.current
          // 优先更新当前草稿版本与讨论，不等待全量组织树刷新完成
          const navPromise = reloadNavigation()
          if (snap.draftId) {
            const revision = navigationRevision.current
            const [latestVersions, threadPage] = await Promise.all([
              collectAllVersions(snap.draftId),
              v2Api.listThreads(snap.draftId, threadQuery.current),
            ])
            if (
              controller.signal.aborted ||
              revision !== navigationRevision.current
            )
              return
            setVersions(latestVersions)
            if (threadPage.reviewRevision !== snap.reviewRevision) {
              setDetails((previous) => {
                const next = { ...previous }
                for (const item of threadPage.items) delete next[item.id]
                return next
              })
              setThreads(threadPage.items)
              setThreadAuthors(threadPage.authorActors)
              setThreadPages({
                complete: threadPage.complete,
                nextCursor: threadPage.nextCursor,
              })
              setReviewRevision(threadPage.reviewRevision)
            }
            const newest = latestVersions[0]
            const prevNewest = snap.versions[0]
            const wasViewingLatest =
              !snap.version ||
              !prevNewest ||
              snap.version.versionId === prevNewest.id
            const comparingWork =
              snap.compare &&
              [snap.compare.left, snap.compare.right].some(
                (side) =>
                  side.versionId === newest?.id &&
                  side.revision !== newest?.artifactId
              )
            if (comparingWork) setStaleNotice(true)
            if (
              newest &&
              wasViewingLatest &&
              (newest.id !== snap.version?.versionId ||
                newest.artifactId !== snap.version?.revision ||
                newest.sequence !== snap.version?.sequence)
            ) {
              if (!snap.editingContent && !snap.compare && wasViewingLatest) {
                await loadVersion(snap.draftId, newest.id, revision)
                if (
                  !controller.signal.aborted &&
                  revision === navigationRevision.current
                ) {
                  setStaleNotice(false)
                  flashNotice(`已自动更新至 ${versionLabel(newest.sequence)}`)
                }
              } else {
                setStaleNotice(true)
              }
            }
          }
          await navPromise
        } catch (cause) {
          if (controller.signal.aborted) return
          setError(v2Message(cause))
        }
      }

      if (!controller.signal.aborted) void poll()
    }
    void poll()
    return () => {
      controller.abort()
      if (timer) clearTimeout(timer)
    }
  }, [loading, reloadNavigation, loadVersion, flashNotice])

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

  const saveSnapshot = async () => {
    if (!draft || !version || publishing) return
    const revision = navigationRevision.current
    setPublishing(true)
    try {
      const result = await v2Api.saveDocument({
        draftId: draft.id,
        baseRevision: version.revision,
        snapshot: true,
        requestKey: newRequestKey(),
      })
      if (revision !== navigationRevision.current) return
      await reloadDraft(draft.id)
      flashNotice("已留存 " + versionLabel(result.sequence))
    } catch (err) {
      if (revision === navigationRevision.current) setError(v2Message(err))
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
      if (!draft || (draft.kind !== "markdown" && draft.kind !== "board"))
        return false
      if (
        version &&
        !payload.summary &&
        ((payload.markdown !== undefined &&
          payload.markdown === version.rawMarkdown) ||
          (payload.canvas !== undefined &&
            JSON.stringify(payload.canvas) === JSON.stringify(version.canvas)))
      ) {
        setEditingContent(false)
        setEditorDirty(false)
        return true
      }
      const revision = navigationRevision.current
      const input = {
        draftId: draft.id,
        baseRevision: version?.revision ?? "empty",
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
        const result = await v2Api.saveDocument({ ...input, requestKey })
        if (revision !== navigationRevision.current) return true
        pendingSave.current = null
        setEditorDirty(false)
        setEditingContent(false)
        const versionItems = await collectAllVersions(draft.id)
        if (revision !== navigationRevision.current) return true
        setVersions(versionItems)
        await loadVersion(draft.id, result.versionId, revision)
        await reloadNavigation()
        return true
      } catch (err) {
        if (!pendingSave.current) {
          setError("工作稿已保存，请刷新以读取最新内容。")
          return true
        }
        if (revision === navigationRevision.current) setError(v2Message(err))
      } finally {
        setPublishing(false)
      }
      return false
    },
    [draft, version, loadVersion, reloadNavigation]
  )

  const applySelectDraft = useCallback(
    (next: string | null, startEditing = false) => {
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
      setEditingContent(false)
      setEditorDirty(false)
      setDraftId(next)
      threadQuery.current = {}
      threadQueryRevision.current++
      setThreadFilters({})
      setThreadAuthors([])
      setThreads([])
      setDetails({})
      setVersions([])
      setThreadPages({ complete: true, nextCursor: null })
      setVersion(null)
      setCompare(null)
      setPending(null)
      setSelectionConfirm(null)
      setCompareWith("")
      setFocusRequest(null)
      if (next) {
        const loaded = reloadDraft(next)
        const revision = navigationRevision.current
        void loaded.then((ready) => {
          if (ready && startEditing && revision === navigationRevision.current)
            setEditingContent(true)
        })
      }
    },
    [reloadDraft]
  )

  const requestCancelEditing = useCallback(() => {
    if (editorDirty) {
      setConfirmState({
        title: "放弃未保存的修改",
        description: "当前编辑内容尚未保存，确定退出编辑？",
        confirmLabel: "放弃修改",
        destructive: true,
        onConfirm: () => {
          setEditingContent(false)
          setEditorDirty(false)
        },
      })
      return
    }
    setEditingContent(false)
  }, [editorDirty])

  const selectDraft = useCallback(
    (next: string | null, startEditing = false) => {
      // AC19：切换草稿不丢未提交正文与未保存编辑内容——有输入先确认
      if ((editingContent && editorDirty) || pending?.body.trim()) {
        setConfirmState({
          title: "切换草稿",
          description:
            editingContent && editorDirty
              ? "当前修改尚未保存，确定切换文档？"
              : "当前评论尚未提交，切换草稿将丢弃已有输入。",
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
        await v2Api.deleteDraft({ draftId: targetDraftId, requestKey })
        if (draftId === targetDraftId) selectDraft(null)
        await reloadNavigation()
        flashNotice("草稿已永久删除")
        return true
      } catch (err) {
        setError(v2Message(err))
        return false
      }
    },
    [draftId, selectDraft, reloadNavigation, flashNotice]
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
      const [result, leftVersion, rightVersion] = await Promise.all([
        v2Api.compare(draftId, leftVersionId, rightVersionId),
        v2Api.readVersion(draftId, leftVersionId),
        v2Api.readVersion(draftId, rightVersionId),
        refreshThreads(draftId, revision),
      ])
      if (revision !== navigationRevision.current) return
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
          !directory.archivedAt && directory.projectId === soleProject.id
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
      onRefresh={reloadNavigation}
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
          {draft &&
            version &&
            versions.length > 0 &&
            !compare &&
            !editingContent && (
              <Select
                disabled={publishing || contentLoading}
                value={version.versionId}
                items={versions.map((item) => ({
                  value: item.id,
                  label: versionOptionLabel(item),
                }))}
                onValueChange={(nextVersionId) => {
                  setCompare(null)
                  setFocusRequest((prev) =>
                    prev && prev.status === "pending"
                      ? {
                          ...prev,
                          status: "cancelled",
                          message: "手动切换版本，定位请求已撤销。",
                        }
                      : prev
                  )
                  if (draftId)
                    void loadVersion(draftId, nextVersionId).catch((err) =>
                      setError(v2Message(err))
                    )
                }}
              >
                <SelectTrigger
                  aria-label="当前版本"
                  variant="ghost"
                  className="text-xs max-sm:gap-1 max-sm:px-1"
                >
                  <span>{versionLabel(version.sequence)}</span>
                </SelectTrigger>
                <SelectContent>
                  {versions.map((item) => (
                    <SelectItem
                      key={item.id}
                      value={item.id}
                      className="max-w-[min(20rem,80vw)] [overflow-wrap:anywhere]"
                    >
                      {versionOptionLabel(item)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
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
              返回当前稿
            </Button>
          )}
          {draft &&
            viewingHead &&
            !publishing &&
            version &&
            (draft.kind === "markdown" || draft.kind === "board") &&
            !compare &&
            !contentLoading &&
            !editingContent && (
              <Button
                type="button"
                className="px-3 text-xs max-sm:px-2"
                onClick={() => setEditingContent(true)}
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
          {draft &&
            ((!editingContent &&
              !compare &&
              version &&
              (versions.length >= 2 || version.sequence === 0)) ||
              markdownLinkText ||
              referenceText) && (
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
                  {version?.sequence === 0 && !compare && !editingContent && (
                    <DropdownMenuItem
                      disabled={publishing}
                      onClick={() => void saveSnapshot()}
                    >
                      留存历史版本
                    </DropdownMenuItem>
                  )}
                  {version &&
                    versions.length >= 2 &&
                    !compare &&
                    !editingContent && (
                      <>
                        <DropdownMenuItem
                          onClick={() =>
                            void loadCompare(versions[1].id, versions[0].id)
                          }
                        >
                          <GitCompareArrows className="size-4" />
                          比较最近两版
                        </DropdownMenuItem>
                        <DropdownMenuSub>
                          <DropdownMenuSubTrigger>
                            对比指定版本
                          </DropdownMenuSubTrigger>
                          <DropdownMenuSubContent>
                            {versions
                              .filter((item) => item.id !== version.versionId)
                              .map((item) => (
                                <DropdownMenuItem
                                  key={item.id}
                                  onClick={() => {
                                    setCompareWith(item.id)
                                    void loadCompare(item.id, version.versionId)
                                  }}
                                >
                                  {versionLabel(item.sequence)}
                                  {item.summary && (
                                    <span className="ml-2 inline-block max-w-52 truncate align-bottom text-muted-foreground">
                                      {item.summary}
                                    </span>
                                  )}
                                </DropdownMenuItem>
                              ))}
                          </DropdownMenuSubContent>
                        </DropdownMenuSub>
                        <DropdownMenuSeparator />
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
          onRefresh={reloadNavigation}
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
              key={version?.versionId ?? "empty-md"}
              initialMarkdown={
                version?.rawMarkdown ??
                version?.blocks.map((block) => block.text).join("\n\n") ??
                `# ${draft.title}\n\n`
              }
              draftStorageKey={buildLocalDraftKey(
                draft.id,
                version?.sequence === 0
                  ? version.versionId + ":" + version.revision
                  : version?.versionId,
                "markdown"
              )}
              saving={publishing}
              onDirtyChange={setEditorDirty}
              onSave={(markdown, summary) =>
                saveWorkingCopy({ markdown, summary })
              }
              onCancel={requestCancelEditing}
            />
          ) : (
            <BoardEditor
              key={version?.versionId ?? "empty-board"}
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
              onDirtyChange={setEditorDirty}
              onSave={(canvas, summary) =>
                saveWorkingCopy({ canvas, summary }).then(() => undefined)
              }
              onCancel={requestCancelEditing}
            />
          )
        ) : compare ? (
          <CompareView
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
                      {!contentLoading &&
                        versions.length === 0 &&
                        (draft.kind === "markdown" ||
                          draft.kind === "board") && (
                          <Button
                            size="sm"
                            onClick={() => setEditingContent(true)}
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
                    onTargetSelect={(target) => beginComment("reading", target)}
                    focusRequest={focusRequest}
                    onReport={reportFocus}
                    onEdit={
                      draft.kind === "board" && viewingHead
                        ? () => setEditingContent(true)
                        : undefined
                    }
                  />
                )
              })()}
            </div>
            <ThreadPanel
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
                draft && version && !compare && !editingContent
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
              onClick={() => {
                const picked = selectionConfirm
                setSelectionConfirm(null)
                beginComment(picked.scope, picked.target)
              }}
            >
              <MessageSquare className="size-3.5" />
              评论
            </Button>
          </div>
        )}
        {pending && !compare && (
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
              await reloadNavigation()
              selectDraft(createdId, true)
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
