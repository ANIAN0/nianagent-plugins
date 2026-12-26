"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { SkillLoading } from "./skill-loading"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  ArrowLeft,
  FolderOutput,
  Moon as MoonIcon,
  PanelLeft,
  Sun,
} from "lucide-react"
import { Button } from "@/ui/button"
import { CopyButton } from "./skill-controls"
import {
  api,
  createSkillDraft,
  type DraftInput,
  type BlockLineage,
  type SkillDetail,
  SkillConflict,
  type SkillSummary,
  type VersionCompare,
} from "./api"
import { BlocksTab, clearSkillDrafts } from "./blocks-tab"
import { LineageTab } from "./lineage-tab"
import {
  ConfirmDeleteSkillDialog,
  CreateSkillDialog,
  ExportSkillDialog,
  PromptReasonDialog,
  type PromptDialogConfig,
} from "./skill-dialogs"
import { SkillSidebar } from "./skill-sidebar"

type TabId = "blocks" | "lineage"
const THEME_KEY = "moon-notes-theme"

export function SkillWorkbench({
  initialSkillId,
  startCreating,
  libraryHref,
  initialName,
}: {
  initialSkillId: string
  startCreating: boolean
  libraryHref: string
  initialName: string
}) {
  const router = useRouter()
  const [skills, setSkills] = useState<SkillSummary[]>([])
  const [selectedId, setSelectedId] = useState<string>("")
  const [loadedDetail, setLoadedDetail] = useState<SkillDetail | null>(null)
  const detail = loadedDetail?.skill.id === selectedId ? loadedDetail : null
  const selection = useRef("")
  const detailRequest = useRef(0)
  const [detailError, setDetailError] = useState("")
  const [listError, setListError] = useState("")
  const [tab, setTab] = useState<TabId>("blocks")
  const [search, setSearch] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [loading, setLoading] = useState(true)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    if (typeof window === "undefined") return "light"
    try {
      return localStorage.getItem(THEME_KEY) === "dark" ? "dark" : "light"
    } catch {
      return "light"
    }
  })

  // Dialogs
  const [showNewSkill, setShowNewSkill] = useState(startCreating)
  const [exportTarget, setExportTarget] = useState<SkillDetail | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<SkillSummary | null>(null)
  const [promptConfig, setPromptConfig] = useState<PromptDialogConfig | null>(
    null
  )
  const [promptKey, setPromptKey] = useState(0)

  // Lineage & version compare
  const [fromVer, setFromVer] = useState<number | null>(null)
  const [toVer, setToVer] = useState(0)
  const [comparison, setComparison] = useState<{
    path: string
    revision: number | undefined
    version: number | undefined
    data: VersionCompare
  } | null>(null)
  const [trackedBlock, setTrackedBlock] = useState("")
  const [lineageError, setLineageError] = useState("")
  const [lineage, setLineage] = useState<BlockLineage | null>(null)

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark"
    setTheme(next)
    document.documentElement.classList.remove("light", "dark")
    document.documentElement.classList.add(next)
    try {
      localStorage.setItem(THEME_KEY, next)
    } catch {
      /* ignore storage errors */
    }
  }

  const closeSidebarOnNarrowScreen = () => {
    if (window.matchMedia("(width < 48rem)").matches) setSidebarOpen(false)
  }

  const openPrompt = (config: PromptDialogConfig) => {
    setError("")
    setPromptKey((k) => k + 1)
    setPromptConfig(config)
  }

  const loadDetail = useCallback(async (skillId: string) => {
    if (selection.current !== skillId) return
    const request = ++detailRequest.current
    setDetailError("")
    try {
      const next = await api<SkillDetail>(
        "/api/skills/" + encodeURIComponent(skillId)
      )
      if (request !== detailRequest.current) return
      setLoadedDetail(next)
      setSkills((items) =>
        items.map((skill) => (skill.id === skillId ? next.skill : skill))
      )
      const available = (version: number) =>
        version === 0 ||
        next.versions.some((item) => item.versionNumber === version)
      setFromVer((version) =>
        version !== null && available(version) ? version : null
      )
      setToVer((version) => (available(version) ? version : 0))
    } catch (error) {
      if (request !== detailRequest.current) return
      setDetailError(error instanceof Error ? error.message : String(error))
    }
  }, [])

  const selectSkill = useCallback(
    (skillId: string, created?: SkillDetail) => {
      if (selection.current === skillId && !created) return
      selection.current = skillId
      detailRequest.current += 1
      setSelectedId(skillId)
      setLoadedDetail(created ?? null)
      setDetailError("")
      setFromVer(null)
      setToVer(0)
      setComparison(null)
      setTrackedBlock("")
      setLineageError("")
      setLineage(null)
      if (skillId && !created) void loadDetail(skillId)
    },
    [loadDetail]
  )

  const showEditorUrl = (id: string) => {
    const url = new URL(window.location.href)
    url.searchParams.delete("new")
    url.searchParams.delete("name")
    url.searchParams.set("id", id)
    window.history.replaceState(window.history.state, "", url)
  }

  const loadSkills = useCallback(async () => {
    const { skills } = await api<{ skills: SkillSummary[] }>("/api/skills")
    setSkills(skills)
    if (!skills.some((skill) => skill.id === selection.current)) {
      selectSkill(skills[0]?.id ?? "")
    }
    return skills
  }, [selectSkill])

  const reloadSkills = useCallback(async () => {
    setLoading(true)
    setListError("")
    try {
      await loadSkills()
    } catch (error) {
      setListError(error instanceof Error ? error.message : String(error))
    } finally {
      setLoading(false)
    }
  }, [loadSkills])

  useEffect(() => {
    let cancelled = false
    const id = initialSkillId
    if (id && !selection.current) {
      selectSkill(id)
    }
    void api<{ skills: SkillSummary[] }>("/api/skills")
      .then(({ skills }) => {
        if (cancelled) return
        setSkills(skills)
        if (id && !skills.some((skill) => skill.id === id)) {
          setError("选定的 Skill 已不存在。")
          selectSkill("")
        }
      })
      .catch((error) => {
        if (!cancelled)
          setListError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      selection.current = ""
      detailRequest.current += 1
    }
  }, [initialSkillId, selectSkill])

  const fromVersion = fromVer ?? detail?.versions[0]?.versionNumber ?? 0
  const comparePath =
    detail && tab === "lineage"
      ? "/api/skills/" +
        encodeURIComponent(selectedId) +
        "/compare?from=" +
        fromVersion +
        "&to=" +
        toVer
      : ""
  const compareRevision = detail?.skill.draftRevision
  const compareVersion = detail?.skill.currentVersion
  const compareData =
    comparison?.path === comparePath &&
    comparison.revision === compareRevision &&
    comparison.version === compareVersion
      ? comparison.data
      : null

  const [retry, setRetry] = useState(0)
  const [comparisonFailure, setComparisonFailure] = useState({
    key: "",
    message: "",
  })
  const compareKey = JSON.stringify([
    comparePath,
    compareRevision,
    compareVersion,
    retry,
  ])
  const [loadedComparePath, setLoadedComparePath] = useState("")
  const readingComparison = Boolean(
    comparePath && loadedComparePath !== compareKey
  )
  useEffect(() => {
    if (!comparePath) return
    const controller = new AbortController()
    void api<VersionCompare>(comparePath, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) {
          if (data.revision !== detail?.skill.revision) {
            setComparisonFailure({
              key: compareKey,
              message: "内容已变化，正在同步。若未更新请重试。",
            })
            void loadDetail(selectedId)
            return
          }
          setComparisonFailure({ key: "", message: "" })
          setComparison({
            path: comparePath,
            revision: compareRevision,
            version: compareVersion,
            data,
          })
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setComparisonFailure({ key: compareKey, message: String(error) })
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadedComparePath(compareKey)
      })
    return () => controller.abort()
  }, [
    compareKey,
    comparePath,
    compareRevision,
    compareVersion,
    detail?.skill.revision,
    selectedId,
    loadDetail,
  ])

  const blockId = trackedBlock
  useEffect(() => {
    if (!selectedId || !blockId || tab !== "lineage") return
    const controller = new AbortController()
    void api<BlockLineage>(
      "/api/skills/" +
        encodeURIComponent(selectedId) +
        "/blocks/" +
        encodeURIComponent(blockId) +
        "/lineage",
      { signal: controller.signal }
    )
      .then((next) => {
        if (!controller.signal.aborted) {
          setLineageError("")
          setLineage(next)
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setLineageError("溯源请求失败，已有记录可能不是最新。" + String(e))
      })
    return () => controller.abort()
  }, [selectedId, blockId, tab, compareVersion, compareRevision, retry])

  // Poll host revision for external Pi tool updates.
  useEffect(() => {
    let lastRev: number | undefined
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const { revision } = await api<{ revision: number }>("/api/revision")
        if (!cancelled && lastRev !== undefined && revision !== lastRev) {
          const list = await api<{ skills: SkillSummary[] }>("/api/skills")
          if (cancelled) return
          setSkills(list.skills)
          setListError("")
          if (selection.current) void loadDetail(selection.current)
        }
        if (!cancelled)
          setListError((old) => (old.startsWith("同步中断") ? "" : old))
        lastRev = revision
      } catch {
        if (!cancelled) setListError("同步中断，当前显示上次读取的内容。")
      } finally {
        if (!cancelled) timer = setTimeout(poll, 2500)
      }
    }
    void poll()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [loadDetail])

  const filteredSkills = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return skills
    return skills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.slug.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q)
    )
  }, [skills, search])

  const actionLock = useRef(false)
  const [actionPending, setActionPending] = useState(false)
  const runAction = async (
    fn: () => Promise<void>,
    okMsg?: string
  ): Promise<boolean> => {
    if (actionLock.current) return false
    actionLock.current = true
    setActionPending(true)
    setError("")
    setNotice("")
    try {
      await fn()
      if (okMsg) setNotice(okMsg)
      return true
    } catch (err) {
      if (err instanceof SkillConflict && selection.current) {
        await loadDetail(selection.current)
        setPromptConfig(null)
        setDeleteTarget(null)
      }
      setError(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      actionLock.current = false
      setActionPending(false)
    }
  }

  const handleCreateSkill = (payload: DraftInput) =>
    runAction(async () => {
      const { id, created } = await createSkillDraft(payload)
      if (created)
        setSkills((items) => [
          created.skill,
          ...items.filter((item) => item.id !== id),
        ])
      selectSkill(id, created)
      showEditorUrl(id)
      closeSidebarOnNarrowScreen()
      setShowNewSkill(false)
      setNotice(created ? "已创建 Skill。" : "已打开列表中相同标识的 Skill。")
    })

  const handleDeleteSkill = (skill: SkillSummary) => {
    return runAction(async () => {
      await api(
        `/api/skills/${encodeURIComponent(skill.id)}?revision=${encodeURIComponent(skill.revision)}`,
        {
          method: "DELETE",
        }
      )
      clearSkillDrafts(skill.id)
      if (skill.id === selectedId) router.replace(libraryHref)
      else await loadSkills()
    }, "已删除 Skill。")
  }

  const handleAddBlock = (payload: {
    revision: string
    heading: string
    content: string
    reason: string
  }) => {
    if (!detail) return Promise.resolve(false)
    return runAction(async () => {
      await api(`/api/skills/${encodeURIComponent(detail.skill.id)}/blocks`, {
        method: "POST",
        body: JSON.stringify(payload),
      })
      await loadDetail(detail.skill.id)
    }, "已新增段落并记录变更原因。")
  }

  const handleUpdateBlock = (
    blockId: string,
    payload: {
      revision: string
      heading: string
      content: string
      reason: string
    }
  ) => {
    if (!detail) return Promise.resolve(false)
    return runAction(async () => {
      await api(
        `/api/skills/${encodeURIComponent(detail.skill.id)}/blocks/${encodeURIComponent(blockId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(payload),
        }
      )
      await loadDetail(detail.skill.id)
    }, "已保存段落修改。")
  }

  const handleDeleteBlock = (blockId: string) => {
    if (!detail) return
    openPrompt({
      title: "删除段落",
      label: "删除原因",
      placeholder: "请输入删除此段落的原因…",
      confirmLabel: "确认删除",
      destructive: true,
      onConfirm: (reason) => {
        return runAction(async () => {
          await api(
            `/api/skills/${encodeURIComponent(detail.skill.id)}/blocks/${encodeURIComponent(blockId)}`,
            {
              method: "DELETE",
              body: JSON.stringify({ revision: detail.skill.revision, reason }),
            }
          )
          await loadDetail(detail.skill.id)
        }, "已删除段落（历史溯源已保留）。")
      },
    })
  }

  const handleMoveBlock = (index: number, delta: -1 | 1) => {
    if (!detail) return
    const target = index + delta
    if (target < 0 || target >= detail.blocks.length) return
    const next = [...detail.blocks]
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved)
    openPrompt({
      title: "调整段落顺序",
      label: "调整原因",
      placeholder: "请输入调整顺序的原因…",
      defaultValue: "优化指令执行顺序",
      confirmLabel: "确认调整",
      onConfirm: (reason) => {
        return runAction(async () => {
          await api(
            `/api/skills/${encodeURIComponent(detail.skill.id)}/blocks/reorder`,
            {
              method: "POST",
              body: JSON.stringify({
                revision: detail.skill.revision,
                orderedBlockIds: next.map((b) => b.id),
                reason,
              }),
            }
          )
          await loadDetail(detail.skill.id)
        }, "已调整段落顺序。")
      },
    })
  }

  const openBlockLineage = (id: string) => {
    if (id !== trackedBlock) setLineage(null)
    else setRetry((n) => n + 1)
    setTrackedBlock(id)
    setTab("lineage")
  }

  const pendingSummary = useRef(new Map<string, string>())
  const handlePublishVersion = () => {
    if (!detail) return
    openPrompt({
      title: `发布 V${detail.skill.currentVersion + 1}`,
      defaultValue: pendingSummary.current.get(detail.skill.id),
      label: "发布说明",
      placeholder: "请输入版本发布说明（例如：拆分校验规则并验证通过）",
      confirmLabel: "确认发布",
      onConfirm: (summary) => {
        pendingSummary.current.set(detail.skill.id, summary)
        return runAction(async () => {
          await api(
            `/api/skills/${encodeURIComponent(detail.skill.id)}/versions`,
            {
              method: "POST",
              body: JSON.stringify({
                revision: detail.skill.revision,
                summary,
              }),
            }
          )
          pendingSummary.current.delete(detail.skill.id)
          await loadDetail(detail.skill.id)
        }, "已发布新版本快照。")
      },
    })
  }

  const handleSaveAsset = (payload: {
    revision: string
    relPath: string
    content: string
    reason: string
  }) => {
    if (!detail) return Promise.resolve(false)
    return runAction(async () => {
      await api(`/api/skills/${encodeURIComponent(detail.skill.id)}/assets`, {
        method: "POST",
        body: JSON.stringify(payload),
      })
      await loadDetail(detail.skill.id)
    }, "已保存附属文件。")
  }

  const handleDeleteAsset = (relPath: string, onDeleted: () => void) => {
    if (!detail) return
    openPrompt({
      title: `删除 ${relPath}`,
      label: "删除原因",
      placeholder: "请输入删除原因…",
      defaultValue: "清理不再使用的文件",
      confirmLabel: "确认删除",
      destructive: true,
      onConfirm: (reason) => {
        return runAction(async () => {
          await api(
            `/api/skills/${encodeURIComponent(detail.skill.id)}/assets`,
            {
              method: "DELETE",
              body: JSON.stringify({
                revision: detail.skill.revision,
                relPath,
                reason,
              }),
            }
          )
          onDeleted()
          await loadDetail(detail.skill.id)
        }, "已删除附属文件。")
      },
    })
  }

  const createDialog = showNewSkill && (
    <CreateSkillDialog
      standalone={startCreating && !selectedId}
      initialName={initialName}
      open={showNewSkill}
      onOpenChange={(open) => {
        if (
          !open &&
          !selection.current &&
          new URLSearchParams(window.location.search).get("new") === "1"
        )
          window.location.replace(libraryHref)
        else setShowNewSkill(open)
      }}
      onSubmit={handleCreateSkill}
      error={error}
    />
  )
  if (startCreating && !selectedId && showNewSkill) return createDialog

  return (
    <div className="sw-editor flex h-dvh w-full overflow-hidden bg-background text-foreground">
      {sidebarOpen && (
        <SkillSidebar
          skills={filteredSkills}
          selectedId={selectedId}
          search={search}
          loading={loading}
          error={listError}
          onRetry={() => void reloadSkills()}
          onSearch={setSearch}
          onSelect={(id) => {
            selectSkill(id)
            showEditorUrl(id)
            closeSidebarOnNarrowScreen()
          }}
          onClose={() => setSidebarOpen(false)}
          onCreate={() => {
            setError("")
            setShowNewSkill(true)
          }}
          onDelete={(skill) => {
            setError("")
            setDeleteTarget(skill)
          }}
        />
      )}

      <main
        className={
          sidebarOpen
            ? "hidden min-w-0 flex-1 flex-col md:flex"
            : "flex min-w-0 flex-1 flex-col"
        }
      >
        <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-4">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              className="size-8"
              onClick={() => setSidebarOpen((v) => !v)}
              aria-label={sidebarOpen ? "收起侧栏" : "展开侧栏"}
            >
              <PanelLeft className="size-4" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 px-3 text-xs"
              render={<Link href={libraryHref} prefetch={false} />}
            >
              <ArrowLeft className="size-3.5" />
              返回工作台
            </Button>
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              className="size-8"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? "切换浅色主题" : "切换深色主题"}
            >
              {theme === "dark" ? (
                <Sun className="size-4" />
              ) : (
                <MoonIcon className="size-4" />
              )}
            </Button>
          </div>
        </header>
        {detail && (
          <section className="flex flex-wrap items-center justify-between gap-4 border-b border-border bg-card px-5 py-3.5">
            <div className="grid min-w-0 gap-1">
              <div className="flex min-w-0 items-center gap-2.5">
                <h1 className="truncate text-lg font-semibold tracking-[-0.02em] text-foreground">
                  {detail.skill.name}
                </h1>
                <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                  <span
                    aria-hidden="true"
                    className={`size-1.5 rounded-full ${
                      detail.skill.currentVersion
                        ? "bg-primary"
                        : "bg-muted-foreground/50"
                    }`}
                  />
                  {detail.skill.currentVersion
                    ? `V${detail.skill.currentVersion}`
                    : "草稿"}
                </span>
              </div>
              <div className="flex min-w-0 items-center gap-1">
                <code className="truncate font-mono text-xs text-muted-foreground">
                  {detail.skill.slug}
                </code>
                <CopyButton
                  value={detail.skill.slug}
                  label="复制标识"
                  className="size-6 shrink-0"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                role="tablist"
                aria-label="编辑视图"
                className="inline-flex h-8 items-center rounded-lg bg-muted/70 p-0.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "blocks"}
                  onClick={() => setTab("blocks")}
                  className={`inline-flex h-7 items-center rounded-md px-2.5 text-xs transition-colors ${
                    tab === "blocks"
                      ? "bg-card font-medium text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  段落与文件
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "lineage"}
                  onClick={() => setTab("lineage")}
                  className={`inline-flex h-7 items-center rounded-md px-2.5 text-xs transition-colors ${
                    tab === "lineage"
                      ? "bg-card font-medium text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  版本与溯源
                </button>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 px-3 text-xs"
                onClick={() => {
                  setError("")
                  setNotice("")
                  setExportTarget(detail)
                }}
              >
                <FolderOutput className="size-3.5" />
                导出目录
              </Button>

              <Button
                type="button"
                size="sm"
                className="h-8 px-3 text-xs"
                disabled={actionPending}
                onClick={handlePublishVersion}
              >
                发布 V{detail.skill.currentVersion + 1}
              </Button>
            </div>
          </section>
        )}

        {actionPending && (
          <p role="status" className="sw-progress px-5">
            正在处理文档操作…
          </p>
        )}
        {(error || notice) && (
          <div
            className={`flex shrink-0 items-center justify-between border-b px-5 py-2 text-xs ${
              error
                ? "border-destructive/30 bg-destructive/10 text-destructive"
                : "border-status-success/30 bg-status-success/10 text-foreground"
            }`}
          >
            <span
              role={error ? "alert" : "status"}
              className="min-w-0 break-all"
            >
              {error || notice}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                setError("")
                setNotice("")
              }}
            >
              关闭
            </Button>
          </div>
        )}

        {(!sidebarOpen && listError) || detailError ? (
          <div
            className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-xs"
            role="status"
          >
            <span>
              {listError ? "列表加载失败" : "详情加载失败"} ·{" "}
              {listError || detailError}
            </span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                if (listError) void reloadSkills()
                else if (selectedId) void loadDetail(selectedId)
              }}
            >
              重试
            </Button>
          </div>
        ) : null}

        {!detail ? (
          listError || detailError ? null : loading || selectedId ? (
            <SkillLoading label="正在读取文档" shape="document" />
          ) : (
            <p className="skill-empty">请选择或新建一个 Skill 开始编排。</p>
          )
        ) : tab === "blocks" ? (
          <BlocksTab
            key={detail.skill.id}
            detail={detail}
            busy={actionPending}
            onAddBlock={handleAddBlock}
            onUpdateBlock={handleUpdateBlock}
            onDeleteBlock={handleDeleteBlock}
            onMoveBlock={handleMoveBlock}
            onOpenLineage={openBlockLineage}
            onSaveAsset={handleSaveAsset}
            onDeleteAsset={handleDeleteAsset}
          />
        ) : (
          <LineageTab
            detail={detail}
            fromVer={fromVersion}
            toVer={toVer}
            compareData={compareData}
            loading={readingComparison}
            error={
              comparisonFailure.key === compareKey
                ? comparisonFailure.message
                : ""
            }
            onRetry={() => setRetry((n) => n + 1)}
            lineageError={lineageError}
            tracking={Boolean(trackedBlock)}
            lineage={lineage}
            onFromVerChange={setFromVer}
            onToVerChange={setToVer}
            onOpenLineage={openBlockLineage}
          />
        )}
      </main>

      {createDialog}

      {exportTarget && (
        <ExportSkillDialog
          detail={exportTarget}
          onClose={() => setExportTarget(null)}
          onExported={setNotice}
        />
      )}

      <PromptReasonDialog
        key={promptKey}
        config={promptConfig}
        error={error}
        onClose={() => setPromptConfig(null)}
      />

      <ConfirmDeleteSkillDialog
        error={error}
        skillName={deleteTarget?.name ?? null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => {
          return deleteTarget
            ? handleDeleteSkill(deleteTarget)
            : Promise.resolve(false)
        }}
      />
    </div>
  )
}
