import { useEffect, useMemo, useState } from "react"
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clipboard,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  GitBranch,
  History,
  ImagePlus,
  Images,
  Link2,
  Plus,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UserRound,
} from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Textarea } from "@/ui/textarea"
import {
  Field,
  isSupportedMediaFile,
  isVideoFile,
  Picture,
  Text,
  Upload,
  useLocalPhotos,
} from "./controls"
import { useStudioSession } from "./use-studio-session"
import { Projects, RecipeSave } from "./creation-tools"
import { Batch } from "./creation-batch"
import { StudioCompare } from "./studio-compare"
import {
  CharacterPhotosPickerDialog,
  ResourcePickerDialog,
  RunSwitcherDialog,
  studioQueueTabs as queueTabs,
  studioStatusTone as statusTone,
} from "./studio-dialogs"
import { apply, belongsTo } from "./studio-apply"
import {
  byTime,
  invalid,
  linkedRun,
  mark,
  statusOf,
  task,
  web,
} from "./creation"
import type { Drafts } from "./drafts"
import type { Workspace } from "./workspace-types"
import { exportTasks, operation, webPrompt } from "./client"
import { keyOf, references as availableReferences } from "./reference-model"
import {
  available,
  blank,
  caption,
  defaultsFor,
  renderPrompt,
  type Fields,
  type Item,
  type Kind,
  type Photo,
} from "./model"
import { asPreset, issues } from "./generation"
import { ModelParams } from "./model-fields"


const localProviders = ["Colab", "本地", "AMD 开放平台", "魔搭 ModelScope"]
const isLocalEngine = (provider?: string) =>
  !!provider && localProviders.includes(provider)
const isExternalHandoff = (f: Fields) => !isLocalEngine(f.provider)

export function Studio({
  drafts,
  persist,
  problem,
  records,
  draft,
  set,
  draftTick = 0,
  incomingAsset,
  consumeIncomingAsset,
  iterateOutput,
  promoteOutput,
  items,
  view,
  commit,
  open,
  busy,
  create,
  fail,
}: {
  drafts: Drafts
  persist: Workspace["persist"]
  problem: string
  records: () => void
  draft: Item
  set: (v: Item) => void
  draftTick?: number
  incomingAsset?: Item | null
  consumeIncomingAsset?: () => void
  iterateOutput?: (run: Item, output: Photo) => void
  promoteOutput?: (run: Item, output: Photo, character?: Item) => void
  items: Item[]
  view: (p: Photo) => void
  commit: (v: Item, done?: () => void) => void
  open: (i: Item) => void
  busy: boolean
  create: (k: Kind) => void
  fail: (msg: string) => void
}) {
  const allRuns = useMemo(
    () =>
      items
        .filter((i) => i.kind === "run" && !i.shelf)
        .map((r) => linkedRun(r, items))
        .sort((a, b) => byTime(b) - byTime(a)),
    [items]
  )

  const {
    activeRun, activeRunId, runDraft, setRunDraft, switchRun, resetSession,
    inputsDirty, metaDirty, conflict,
  } = useStudioSession(allRuns, draft, draftTick)
  const dirty = inputsDirty || metaDirty

  const [mobilePane, setMobilePane] = useState<"controls" | "canvas">(
    "controls"
  )
  const [queueOpen, setQueueOpen] = useState(false)
  const [queueTab, setQueueTab] = useState<(typeof queueTabs)[number]>("全部")
  const [queueQuery, setQueueQuery] = useState("")
  const [picker, pick] = useState<Kind | null>(null)
  const [pickerQuery, setPickerQuery] = useState("")
  const [charPhotosOpen, setCharPhotosOpen] = useState(false)
  const [charPhotoFilter, setCharPhotoFilter] = useState("")
  const [modal, show] = useState("")
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [handoffNotice, setHandoffNotice] = useState("")
  const [copyingImages, setCopyingImages] = useState(false)

  useLocalPhotos(runDraft?.photos || [], runDraft?.outputs || [])

  const current = activeRun ? runDraft || activeRun : draft
  const f = current.fields
  const photos = current.photos
  const activePhotos = photos.filter((p) => !p.disabled)
  const isRun = Boolean(activeRun)

  const activeOrderMap = useMemo(() => {
    const map = new Map<number, number>()
    let order = 0
    photos.forEach((p, idx) => {
      if (!p.disabled) {
        order += 1
        map.set(idx, order)
      }
    })
    return map
  }, [photos])

  function updateCurrent(next: Item) {
    if (activeRun) setRunDraft(next)
    else set(next)
  }

  function updateFields(fields: Fields) {
    if (fields.provider !== f.provider) {
      const ext = isExternalHandoff(fields)
      fields = {
        ...fields,
        model: web(fields)
          ? fields.model && fields.model.includes(fields.provider)
            ? fields.model
            : fields.provider + " Image"
          : ext
            ? fields.model || ""
            : fields.model || "Qwen/Qwen-Image-2.1",
        count: fields.count || "1",
        tool: web(fields)
          ? fields.provider + " 网页"
          : ext
            ? fields.provider || "外部工具"
            : "人像work",
      }
    }
    updateCurrent({ ...current, fields })
  }

  function applySource(source: Item) {
    const next = apply(current, source, items)
    if (activeRun) {
      setRunDraft({
        ...activeRun,
        name: current.name || next.name,
        meta: current.meta,
        fields: next.fields,
        photos: next.photos,
      })
    } else {
      set(next)
    }
    pick(null)
    setPickerQuery("")
  }

  useEffect(() => {
    if (!incomingAsset) return
    const frame = requestAnimationFrame(() => {
      applySource(incomingAsset)
      consumeIncomingAsset?.()
    })
    return () => cancelAnimationFrame(frame)
  }, [incomingAsset])

  function setChannel(provider: "GPT" | "Gemini" | "手动" | "Colab") {
    if (provider === "Colab") {
      setShowAdvanced(true)
      updateFields({
        ...f,
        provider: isLocalEngine(f.provider) ? f.provider : "Colab",
        model: isExternalHandoff(f)
          ? "Qwen/Qwen-Image-2.1"
          : f.model || "Qwen/Qwen-Image-2.1",
      })
    } else if (provider === "手动") {
      updateFields({
        ...f,
        provider: "手动",
        model: web(f) ? "" : f.model || "",
        size: f.size || "2:3",
        count: f.count || "1",
      })
    } else {
      updateFields({
        ...f,
        provider,
        model: provider + " Image",
        size: f.size || "2:3",
        count: f.count || "1",
      })
    }
  }

  function movePhoto(index: number, delta: -1 | 1) {
    const target = index + delta
    if (target < 0 || target >= photos.length) return
    const next = [...photos]
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved)
    updateCurrent({ ...current, photos: next })
  }

  function togglePhoto(index: number) {
    const next = photos.map((p, i) =>
      i === index ? { ...p, disabled: p.disabled ? "" : "1" } : p
    )
    updateCurrent({ ...current, photos: next })
  }

  function removePhoto(index: number) {
    updateCurrent({ ...current, photos: photos.filter((_, i) => i !== index) })
  }

  function appendUploadedPhotos(added: Photo[]) {
    if (!added.length) return
    updateCurrent({ ...current, photos: [...photos, ...added] })
  }

  const character = items.find(
    (i) => i.kind === "character" && i.id === f.character
  )
  const baselinePhotos = useMemo(() => {
    if (activePhotos.length) return activePhotos
    if (character) return defaultsFor(character, f.preset)
    return []
  }, [activePhotos, character, f.preset])

  const promptVars = Array.from(
    new Set(
      Array.from(f.prompt?.matchAll(/{{\s*([^{}]+?)\s*}}/g) || []).map((m) =>
        m[1].trim()
      )
    )
  )
  const resolved = renderPrompt(f)
  const webText = webPrompt(current)
  const review = issues(f, activePhotos, items)

  const filteredRuns = useMemo(() => {
    const q = queueQuery.trim().toLowerCase()
    return allRuns.filter((r) => {
      const st = statusOf(r)
      if (queueTab === "待执行" && !["待执行", "已导出", "已提交", "执行中"].includes(st))
        return false
      if (queueTab === "待选片" && !["待选片", "部分完成", "待回填"].includes(st))
        return false
      if (queueTab === "已完成" && st !== "已完成") return false
      if (!q) return true
      return (
        r.name.toLowerCase().includes(q) ||
        (r.fields.characterName || "").toLowerCase().includes(q) ||
        (r.fields.prompt || "").toLowerCase().includes(q)
      )
    })
  }, [allRuns, queueTab, queueQuery])

  const queueCounts = useMemo(() => {
    const counts = { 全部: allRuns.length, 待执行: 0, 待选片: 0, 已完成: 0 }
    for (const r of allRuns) {
      const st = statusOf(r)
      if (["待执行", "已导出", "已提交", "执行中"].includes(st)) counts.待执行++
      else if (["待选片", "部分完成", "待回填"].includes(st)) counts.待选片++
      else if (st === "已完成") counts.已完成++
    }
    return counts
  }, [allRuns])

  function startNewCreation() {
    if (!switchRun(null)) return
    setHandoffNotice("")
    drafts.fresh({
      ...blank("recipe"),
      fields: {
        provider: "GPT", model: "GPT Image", size: "2:3", count: "1",
        project: f.project || "", scene: f.scene || "",
      },
    })
  }

  function canDeliver() {
    if (inputsDirty || conflict) {
      fail("输入或原记录已变化，请先派生新创作或还原修改")
      return false
    }
    if (metaDirty) {
      fail("请先保存或还原名称与对话链接")
      return false
    }
    return !busy
  }

  function createNewRun(extraOutputs: Photo[] = []) {
    const base = {
      ...current,
      fields: {
        ...f,
        ...(activeRun && allRuns.some((run) => run.id === activeRun.id)
          ? { parent: activeRun.id }
          : {}),
        provider: f.provider || "GPT",
        model:
          f.model ||
          (web(f) ? (f.provider || "GPT") + " Image" : isExternalHandoff(f) ? "" : "GPT Image"),
        count: f.count || "1",
      },
    }
    const created = {
      ...task(base),
      outputs: extraOutputs,
      ...(current.meta?.conversation
        ? { meta: { conversation: current.meta.conversation } }
        : {}),
    }
    const error = invalid(created, items)
    if (error) {
      fail(error)
      return null
    }
    commit(created, () => {
      for (const p of extraOutputs) {
        if (p.src.startsWith("blob:")) URL.revokeObjectURL(p.src)
      }
      resetSession(created.id)
      setHandoffNotice(activeRun ? "已派生为新创作" : "已创建创作任务")
      if (!activeRun) drafts.fresh({
        ...blank("recipe"),
        fields: {
          project: f.project || "", scene: f.scene || "",
          provider: created.fields.provider,
          model: created.fields.model,
          count: "1",
        },
      })
    })
    return created
  }

  function saveRunMeta() {
    if (!activeRun || !runDraft || conflict) return
    const nextName = runDraft.name.trim()
    if (!nextName) {
      fail("请填写创作名称")
      return
    }
    const next: Item = {
      ...activeRun,
      name: nextName,
      meta: {
        ...activeRun.meta,
        ...(runDraft.meta?.conversation !== undefined
          ? { conversation: runDraft.meta.conversation.trim() }
          : {}),
      },
    }
    commit(next, () => {
      setRunDraft(null)
      setHandoffNotice("已保存名称与对话链接")
    })
  }

  function forkAsNewRun() {
    createNewRun([])
  }

  async function copyReferenceImages() {
    if (!canDeliver()) return
    if (activePhotos.some((p) => p.crop)) return fail("含局部裁剪图，请使用 ZIP 导出")
    const ids = activePhotos
      .filter((p) => !p.src.startsWith("blob:"))
      .map((p) => p.src)
    if (!activePhotos.length) {
      setHandoffNotice("请先选择角色或添加参考图")
      return
    }
    if (ids.length !== activePhotos.length) {
      setHandoffNotice(
        isRun
          ? "存在尚未保存的本地图片，请先点击「派生新创作」后再复制"
          : "存在尚未保存的本地图片，请先点击「创建创作任务」后再复制"
      )
      return
    }
    setCopyingImages(true)
    try {
      const res = await operation<{ count: number }>("copyAssets", { ids })
      if (activeRun && statusOf(activeRun) === "待执行") {
        commit(mark(activeRun, { state: "已导出" }))
      }
      setHandoffNotice(
        `已复制 ${res.count} 张有序原图到剪贴板，切到 ${f.provider || "外部工具"} 按 Ctrl+V 粘贴`
      )
    } catch (e) {
      setHandoffNotice(e instanceof Error ? e.message : "复制参考图失败")
    } finally {
      setCopyingImages(false)
    }
  }

  async function copyPromptText() {
    if (!canDeliver()) return
    const text = isExternalHandoff(f) ? webText : resolved
    if (!text.trim()) {
      setHandoffNotice("请先填写画面描述")
      return
    }
    try {
      await navigator.clipboard.writeText(text)
      setHandoffNotice("已复制提示词，切到对话按 Ctrl+V 粘贴")
    } catch {
      setHandoffNotice("复制失败，请手动复制下方预览")
    }
  }

  function receiveOutputs(files: FileList | null) {
    if (!files?.length || !canDeliver()) return
    const valid = [...files].filter(isSupportedMediaFile)
    if (!valid.length) {
      setHandoffNotice("请粘贴或拖入 JPEG/PNG/WebP 图片或 MP4/WebM/MOV 视频")
      return
    }
    const added: Photo[] = valid.map((file) => {
      const video = isVideoFile(file)
      return {
        src: URL.createObjectURL(file),
        detail: file.name || (video ? "网页视频" : "网页成片"),
        origin: activeRun?.id || "",
        role: "成片",
        ...(video ? { mediaType: "video" } : {}),
      }
    })
    if (activeRun) {
      const base = runDraft || activeRun
      const nextOutputs = [...base.outputs, ...added]
      const staleStates = ["待执行", "已导出", "已提交", "执行中", "待回填"]
      const nextMeta = { ...activeRun.meta }
      if (nextMeta.state && staleStates.includes(nextMeta.state)) {
        delete nextMeta.state
      }
      const next: Item = {
        ...activeRun,
        meta: nextMeta,
        outputs: nextOutputs,
      }
      commit(next, () => {
        for (const p of added) URL.revokeObjectURL(p.src)
        setHandoffNotice(`已回填 ${added.length} 项成片，可在中栏对照选片`)
      })
    } else {
      createNewRun(added)
    }
  }

  const pickerChoices = useMemo(() => {
    if (!picker) return []
    const q = pickerQuery.trim().toLowerCase()
    const pool =
      picker === "reference"
        ? availableReferences(items)
        : items.filter((i) => i.kind === picker && !i.shelf)
    return pool.filter(
      (i) =>
        !q ||
        i.name.toLowerCase().includes(q) ||
        (i.fields.tags || "").toLowerCase().includes(q) ||
        (i.fields.prompt || "").toLowerCase().includes(q)
    )
  }, [picker, pickerQuery, items])

  const webHome =
    f.provider === "Gemini"
      ? "https://gemini.google.com/app"
      : f.provider === "GPT"
        ? "https://chatgpt.com/"
        : ""
  const conversationLink = current.meta?.conversation || f.conversation || ""
  const hasHttpLink = /^https?:\/\//i.test(conversationLink.trim())
  const canResumeWeb =
    hasHttpLink && (!webHome || (conversationLink.startsWith(webHome) && conversationLink !== webHome))
  const externalHandoff = isExternalHandoff(f)
  const externalLabel =
    f.provider === "GPT" || f.provider === "Gemini"
      ? f.provider
      : f.provider && f.provider !== "手动"
        ? f.provider
        : "外部工具"

  const activeRunIndex = activeRunId
    ? allRuns.findIndex((r) => r.id === activeRunId)
    : -1

  function stepRun(delta: -1 | 1) {
    if (!allRuns.length) return
    const nextIdx =
      activeRunIndex < 0
        ? 0
        : Math.max(0, Math.min(allRuns.length - 1, activeRunIndex + delta))
    const target = allRuns[nextIdx]
    if (target) {
      if (!switchRun(target.id)) return
      setHandoffNotice("")
    }
  }

  return (
    <main className="iw-studio-v2" data-pane={mobilePane}
      data-image-edited={dirty} data-studio-dirty={dirty}>
      <div className="iw-studio-v2-tabs" role="tablist" aria-label="创作视图切换">
        {(
          [
            { key: "controls", label: "创作配置" },
            {
              key: "canvas",
              label: activeRun?.outputs.length
                ? `成片对照 (${activeRun.outputs.length})`
                : "成片对照",
            },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={mobilePane === tab.key}
            onClick={() => setMobilePane(tab.key)}
            className={
              "rounded-md px-2 py-1.5 text-xs font-medium transition-colors " +
              (mobilePane === tab.key
                ? "bg-primary text-primary-foreground"
                : "bg-muted/60 text-muted-foreground hover:text-foreground")
            }
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Left Pane: Controls, Inputs, Prompt & Handoff */}
      <aside className="iw-studio-v2-controls">
        {/* Compact Run Switcher Bar */}
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            className="min-w-0 flex-1 justify-between"
            onClick={() => setQueueOpen(true)}
            title="切换历史创作记录"
          >
            <span className="flex min-w-0 items-center gap-1.5 truncate">
              <History className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">
                {isRun ? current.name || "当前创作" : "新建草稿"}
              </span>
            </span>
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {allRuns.length}
            </span>
          </Button>
          {allRuns.length > 1 && (
            <div className="flex shrink-0 items-center">
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={activeRunIndex <= 0}
                onClick={() => stepRun(-1)}
                title="上一条创作"
                aria-label="上一条创作"
              >
                <ChevronLeft className="size-4" />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={activeRunIndex >= allRuns.length - 1}
                onClick={() => stepRun(1)}
                title="下一条创作"
                aria-label="下一条创作"
              >
                <ChevronRight className="size-4" />
              </Button>
            </div>
          )}
          <Button size="sm" disabled={busy} onClick={startNewCreation} title="新建空白草稿" aria-label="新建空白草稿">
            <Plus className="size-3.5" />
            新建
          </Button>
          {activeRun && (
            <Button
              size="icon-sm"
              variant="outline"
              title={`复制创作链接（ID: ${activeRun.id}）`}
              aria-label="复制创作链接"
              onClick={async () => {
                const share = `${window.location.origin}${window.location.pathname}${window.location.search}#studio/${activeRun.id}`
                try {
                  await navigator.clipboard.writeText(share)
                  setHandoffNotice(`已复制创作链接（${activeRun.id.slice(0, 8)}）`)
                } catch {
                  setHandoffNotice(`创作 ID：${activeRun.id}`)
                }
              }}
            >
              <Link2 className="size-3.5" />
            </Button>
          )}
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {activeRun ? (
            <Button size="xs" variant="outline" disabled={busy} onClick={() => {
              if (switchRun(null)) setHandoffNotice("")
            }}>返回当前草稿</Button>
          ) : (
            <select aria-label="切换草稿" className="ir-select max-w-full" disabled={busy}
              value={drafts.key} onChange={(e) => void drafts.select(e.target.value)}>
              {!drafts.rows.some((r) => r.id === drafts.key) &&
                <option value={drafts.key}>空白草稿</option>}
              {drafts.rows.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          )}
          {drafts.message && <span role="status" className="ig-sub">{drafts.message}</span>}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 [&_select]:max-w-full">
          <Projects items={items} value={f} change={(v) => updateFields({ ...f, ...v })}
            persist={persist} problem={problem} />
        </div>
        {conflict && <div role="alert">原记录已更新或移除，已保留本地修改。请派生新创作或还原。</div>}

        {/* Title & Character Row */}
        <div className="grid gap-2">
          <Input
            aria-label="创作名称"
            className="h-9 font-medium"
            placeholder="为这次创作命名（如：小曼 · 居家自拍）"
            value={current.name}
            onChange={(e) => updateCurrent({ ...current, name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && isRun && metaDirty && !inputsDirty && !busy) {
                e.preventDefault()
                saveRunMeta()
              }
            }}
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="xs"
              variant={character ? "secondary" : "outline"}
              onClick={() => pick("character")}
            >
              <UserRound className="size-3.5" />
              {character ? character.name : "选择角色"}
            </Button>
            {character && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => setCharPhotosOpen(true)}
              >
                角色图库 ({character.photos.filter(available).length})
              </Button>
            )}
            <Button
              size="xs"
              variant="outline"
              onClick={() => pick("recipe")}
            >
              载入方案
            </Button>
            {activeRun && (
              <span
                className={
                  "ml-auto rounded px-1.5 py-0.5 text-[10px] font-medium " +
                  (statusTone[statusOf(activeRun)] || "bg-muted text-muted-foreground")
                }
              >
                {statusOf(activeRun)}
              </span>
            )}
          </div>
        </div>

        {/* Save / Fork Action Bar */}
        {isRun ? (
          inputsDirty || conflict ? (
            <div className="grid gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5">
              <p className="text-xs text-amber-800 dark:text-amber-200">
                输入已改动（已有记录保持不可变）
              </p>
              <div className="flex flex-wrap gap-1.5">
                <Button size="xs" disabled={busy} onClick={forkAsNewRun}>
                  <GitBranch className="size-3.5" />
                  派生新创作
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setRunDraft(null)}
                >
                  <RotateCcw className="size-3.5" />
                  还原
                </Button>
              </div>
            </div>
          ) : metaDirty ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 p-2">
              <span className="text-xs text-foreground/85">名称或链接已修改</span>
              <div className="flex gap-1.5">
                <Button size="xs" disabled={busy} onClick={saveRunMeta}>
                  <Save className="size-3.5" />
                  保存
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setRunDraft(null)}
                >
                  还原
                </Button>
              </div>
            </div>
          ) : null
        ) : (
          <Button disabled={busy} onClick={() => createNewRun([])}>
            <Images className="size-4" />
            创建创作任务
          </Button>
        )}

        {/* Ordered Reference Photos (Compact 3-col Grid) */}
        <div
          className="grid gap-2 rounded-xl border bg-card p-3"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            const added = [...e.dataTransfer.files]
              .filter((x) => /^image\/(png|jpeg|webp)$/.test(x.type))
              .map((x) => ({
                role: "姿势",
                origin: "",
                detail: x.name,
                src: URL.createObjectURL(x),
              }))
            appendUploadedPhotos(added)
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <strong className="text-xs">
              参考图 ({activePhotos.length}/{photos.length})
            </strong>
            <div className="flex items-center gap-1">
              <Button size="xs" variant="outline" onClick={() => pick("reference")}>
                <FolderOpen className="size-3" />
                素材库
              </Button>
              <Upload role="姿势" add={appendUploadedPhotos}>
                <ImagePlus className="size-3" />
                加图
              </Upload>
            </div>
          </div>

          {photos.length > 0 ? (
            <div className="grid grid-cols-3 gap-1.5">
              {photos.map((p, idx) => {
                const activeOrder = activeOrderMap.get(idx)
                return (
                  <div
                    key={keyOf(p) + idx}
                    className={
                      "grid gap-1 rounded-lg border p-1 transition-opacity " +
                      (p.disabled ? "bg-muted/30 opacity-45" : "bg-background")
                    }
                  >
                    <button
                      type="button"
                      onClick={() => view(p)}
                      title={caption(p)}
                      className="relative aspect-square w-full overflow-hidden rounded bg-muted"
                    >
                      <Picture photo={p} className="h-full w-full object-cover" />
                      <span
                        className={
                          "absolute top-0.5 left-0.5 rounded px-1 py-0.5 text-[10px] font-medium text-white " +
                          (activeOrder === 1
                            ? "bg-primary"
                            : activeOrder
                              ? "bg-black/75"
                              : "bg-zinc-600/80")
                        }
                      >
                        {activeOrder === 1 ? "基准1" : activeOrder ?? "停用"}
                      </span>
                      <span className="absolute right-0.5 bottom-0.5 max-w-[75%] truncate rounded bg-black/65 px-1 text-[9px] text-white">
                        {p.role || "参考"}
                      </span>
                    </button>
                    <div className="flex items-center justify-between">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => movePhoto(idx, -1)}
                        className="rounded p-0.5 hover:bg-muted disabled:opacity-30"
                        title="左移"
                      >
                        <ArrowLeft className="size-3" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === photos.length - 1}
                        onClick={() => movePhoto(idx, 1)}
                        className="rounded p-0.5 hover:bg-muted disabled:opacity-30"
                        title="右移"
                      >
                        <ArrowRight className="size-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => togglePhoto(idx)}
                        className="rounded p-0.5 hover:bg-muted"
                        title={p.disabled ? "启用" : "停用"}
                      >
                        {p.disabled ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => removePhoto(idx)}
                        className="rounded p-0.5 text-destructive hover:bg-destructive/10"
                        title="移除"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="flex items-center justify-center rounded-lg border border-dashed py-4 text-center text-xs text-muted-foreground">
              选角色自动带入实拍，或拖入参考图
            </div>
          )}
        </div>

        {/* Prompt Workspace */}
        <div className="grid gap-2 rounded-xl border bg-card p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="truncate text-xs">
              提示词{f.promptName ? ` · ${f.promptName}` : ""}
            </strong>
            <Button size="xs" variant="outline" onClick={() => pick("prompt")}>
              <Sparkles className="size-3" />
              提示词库
            </Button>
          </div>

          <Textarea
            rows={5}
            value={f.prompt || ""}
            onChange={(e) => updateFields({ ...f, prompt: e.target.value })}
            placeholder="描写本次服装、场景、动作、光线与画幅…"
            className="text-xs leading-relaxed"
          />

          {promptVars.length > 0 && (
            <div className="grid gap-2">
              {promptVars.map((k) => (
                <Field key={k} title={k}>
                  <Input
                    value={k === "角色" ? f.characterName || "" : f["var." + k] || ""}
                    onChange={(e) =>
                      updateFields(
                        k === "角色"
                          ? { ...f, characterName: e.target.value }
                          : { ...f, ["var." + k]: e.target.value }
                      )
                    }
                    className="h-8 text-xs"
                  />
                </Field>
              ))}
            </div>
          )}

          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none hover:text-foreground">
              查看最终发送文本
            </summary>
            <div className="mt-1.5 grid gap-1.5 rounded-lg bg-muted/40 p-2">
              {f.identity && (
                <p className="whitespace-pre-wrap">
                  <strong className="text-foreground">身份：</strong>
                  {f.identity}
                </p>
              )}
              <p className="whitespace-pre-wrap text-foreground/90">
                {(externalHandoff ? webText : resolved) || "—"}
              </p>
            </div>
          </details>
        </div>

        {/* Channel + Handoff */}
        <div className="grid gap-2.5 rounded-xl border bg-card p-3">
          <div className="flex items-center justify-between gap-2">
            <strong className="text-xs">执行与交接</strong>
            {f.provider &&
              !["GPT", "Gemini", "手动", "Colab", "本地"].includes(f.provider) && (
                <span className="truncate rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {f.provider}
                </span>
              )}
          </div>
          <div className="grid grid-cols-4 gap-1 rounded-lg bg-muted/70 p-0.5">
            {(
              [
                { key: "GPT", label: "GPT" },
                { key: "Gemini", label: "Gemini" },
                { key: "手动", label: "外部" },
                { key: "Colab", label: "本地" },
              ] as const
            ).map((ch) => {
              const active =
                ch.key === "Colab"
                  ? isLocalEngine(f.provider)
                  : ch.key === "手动"
                    ? externalHandoff && !web(f)
                    : f.provider === ch.key
              return (
                <button
                  key={ch.key}
                  type="button"
                  onClick={() => setChannel(ch.key)}
                  className={
                    "rounded-md px-1.5 py-1 text-xs font-medium transition-colors " +
                    (active
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground")
                  }
                >
                  {ch.label}
                </button>
              )
            })}
          </div>

          {externalHandoff ? (
            <div className="grid gap-2">
              {f.provider === "手动" && (
                <Text
                  f={f}
                  set={updateFields}
                  k="model"
                  title="模型"
                  placeholder="填写外部工具使用的模型名称"
                />
              )}
              <div className="grid grid-cols-2 gap-1.5">
                <Button
                  size="sm"
                  disabled={busy || copyingImages || !activePhotos.length}
                  onClick={copyReferenceImages}
                >
                  <Copy className="size-3.5" />
                  {copyingImages ? "复制中…" : `复制图 (${activePhotos.length})`}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!resolved}
                  onClick={copyPromptText}
                >
                  <Clipboard className="size-3.5" />
                  复制提示词
                </Button>
              </div>
              <div className="flex items-center gap-1.5">
                <Input
                  value={conversationLink}
                  onChange={(e) => {
                    const val = e.target.value
                    if (activeRun && runDraft) {
                      setRunDraft({
                        ...runDraft,
                        meta: { ...runDraft.meta, conversation: val },
                      })
                    } else {
                      updateFields({ ...f, conversation: val })
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && isRun && metaDirty && !inputsDirty && !busy) {
                      e.preventDefault()
                      saveRunMeta()
                    }
                  }}
                  placeholder="对话/工具链接（可选）"
                  className="h-8 flex-1 text-xs"
                />
                {(webHome || canResumeWeb) && (
                  <a
                    target="_blank"
                    rel="noreferrer"
                    href={canResumeWeb ? conversationLink : webHome}
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border px-2.5 text-xs font-medium hover:bg-accent"
                  >
                    <ExternalLink className="size-3.5" />
                    打开
                  </a>
                )}
              </div>
            </div>
          ) : (
            <div className="grid gap-2">
              <div className="flex items-center justify-between gap-2">
                {f.presetName ? (
                  <span className="truncate text-xs font-medium text-primary">
                    {f.presetName}
                  </span>
                ) : (
                  <span className="text-xs text-muted-foreground">模型参数</span>
                )}
                <Button size="xs" variant="outline" onClick={() => pick("preset")}>
                  选用预设
                </Button>
              </div>
              <ModelParams items={items} f={f} set={updateFields} />
              <Button
                size="xs"
                variant="outline"
                onClick={() => open(asPreset(current, items))}
              >
                另存为预设
              </Button>
            </div>
          )}

          {/* Compact Paste / Drop Backfill Zone */}
          <div
            tabIndex={0}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              receiveOutputs(e.dataTransfer.files)
            }}
            onPaste={(e) => receiveOutputs(e.clipboardData.files)}
            className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground transition-colors hover:border-primary/60 hover:bg-muted/35 focus:ring-2 focus:ring-primary focus:outline-none"
          >
            <ImagePlus className="size-4 shrink-0 opacity-70" />
            <span>拖入图片/视频成片，或点此 Ctrl+V 回填</span>
          </div>
        </div>

        {handoffNotice && (
          <p
            role="status"
            className="rounded-lg bg-primary/10 px-2.5 py-2 text-xs text-primary"
          >
            {handoffNotice}
          </p>
        )}

        {review.errors.length > 0 && (
          <p role="alert" className="text-xs text-destructive">
            {review.errors.join(" · ")}
          </p>
        )}

        {/* Progressive Disclosure: Advanced Options */}
        <div className="grid gap-2 border-t pt-2">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="flex items-center justify-between text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <span className="flex items-center gap-1.5">
              <SlidersHorizontal className="size-3.5" />
              高级参数与工具
            </span>
            <ChevronDown
              className={
                "size-3.5 transition-transform " +
                (showAdvanced ? "rotate-180" : "")
              }
            />
          </button>

          {showAdvanced && (
            <div className="grid gap-2.5 pt-1">
              <Field title="负面提示词">
                <Textarea
                  rows={2}
                  value={f.negative || ""}
                  onChange={(e) =>
                    updateFields({ ...f, negative: e.target.value })
                  }
                  className="text-xs"
                />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field title="画幅 / 尺寸">
                  <Input
                    value={f.size || ""}
                    onChange={(e) => updateFields({ ...f, size: e.target.value })}
                    placeholder="2:3"
                    className="h-8 text-xs"
                  />
                </Field>
                <Field title="生成数量">
                  <Input
                    value={f.count || "1"}
                    onChange={(e) => updateFields({ ...f, count: e.target.value })}
                    className="h-8 text-xs"
                  />
                </Field>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button size="xs" variant="outline" onClick={() => show("recipe")}>
                  <Save className="size-3.5" />
                  存为方案
                </Button>
                <Button size="xs" variant="outline" onClick={() => show("batch")}>
                  批量与对照
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={async () => {
                    try {
                      if (!canDeliver()) return
                      await exportTasks([current], false, web(f))
                      setHandoffNotice("已导出 ZIP 素材包")
                    } catch (e) {
                      setHandoffNotice(String(e))
                    }
                  }}
                >
                  <Download className="size-3.5" />
                  导出 ZIP
                </Button>
                <Button size="xs" variant="ghost" onClick={records}>
                  <History className="size-3.5" />
                  全部记录
                </Button>
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Right Pane: Hero Comparison & Picking Canvas */}
      <section className="iw-studio-v2-canvas">
        {activeRun ? (
          <StudioCompare
            run={activeRun}
            character={character}
            baselinePhotos={baselinePhotos}
            busy={busy}
            view={view}
            onSave={(next) => { if (canDeliver()) commit(next) }}
            onReceiveOutputs={receiveOutputs}
            onIterate={dirty ? undefined : iterateOutput}
            onPromote={promoteOutput}
          />
        ) : (
          <div
            tabIndex={0}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              receiveOutputs(e.dataTransfer.files)
            }}
            onPaste={(e) => receiveOutputs(e.clipboardData.files)}
            className="flex h-full min-h-72 flex-col items-center justify-center gap-2 rounded-xl border border-dashed bg-card/50 p-8 text-center text-sm text-muted-foreground transition-colors hover:border-primary/60 focus:ring-2 focus:ring-primary focus:outline-none"
          >
            <ImagePlus className="size-8 opacity-50" />
            <p className="font-medium text-foreground/85">新建创作模式</p>
            <p className="max-w-md text-xs">
              在左侧配置角色与提示词后点击「创建创作任务」，或直接把生成的图片/视频拖到这里（或 Ctrl+V 粘贴）自动建档并进入对照选片。
            </p>
          </div>
        )}
      </section>

      {/* Run Switcher Dialog */}
      <RunSwitcherDialog
        open={queueOpen}
        onOpenChange={setQueueOpen}
        allRunsCount={allRuns.length}
        filteredRuns={filteredRuns}
        activeRunId={activeRunId || ""}
        queueQuery={queueQuery}
        setQueueQuery={setQueueQuery}
        queueTab={queueTab}
        setQueueTab={setQueueTab}
        queueCounts={queueCounts}
        onSelectRun={(runId) => {
          if (!switchRun(runId)) return
          setHandoffNotice("")
          setQueueOpen(false)
          setMobilePane("canvas")
        }}
        onOpenRecords={records}
        onStartNew={startNewCreation}
      />

      {/* Modals */}
      {modal === "recipe" && (
        <RecipeSave
          draft={current}
          items={items}
          busy={busy}
          commit={(item) => commit(item, () => show(""))}
          problem={problem}
          close={() => show("")}
        />
      )}

      {modal === "batch" && (
        <Batch
          draft={current}
          items={items}
          persist={persist}
          problem={problem}
          saveRule={(rule) => {
            updateFields({ ...f, rule })
            show("")
          }}
          close={() => show("")}
        />
      )}

      {/* Character Photos Picker Dialog */}
      <CharacterPhotosPickerDialog
        open={charPhotosOpen}
        onOpenChange={setCharPhotosOpen}
        character={character}
        photos={photos}
        filter={charPhotoFilter}
        setFilter={setCharPhotoFilter}
        onTogglePhoto={(p, active) =>
          updateCurrent({
            ...current,
            photos: active
              ? photos.filter(
                  (v) => v.src !== p.src || !belongsTo(v, character)
                )
              : [...photos, { ...p, origin: p.origin || character!.id }],
          })
        }
      />

      {/* Generic Resource Picker Dialog */}
      <ResourcePickerDialog
        picker={picker}
        pickerQuery={pickerQuery}
        setPickerQuery={setPickerQuery}
        pickerChoices={pickerChoices}
        onClose={() => {
          pick(null)
          setPickerQuery("")
        }}
        onApplySource={applySource}
        onCreate={create}
      />
    </main>
  )
}
