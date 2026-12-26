"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  CheckCircle2,
  Download,
  FolderInput,
  Home,
  Moon as MoonIcon,
  Plus,
  RefreshCw,
  Sun,
} from "lucide-react"
import { Alert, AlertDescription } from "@/ui/alert"
import { Button } from "@/ui/button"
import { cn } from "cn"
import { createSkillDraft } from "./api"
import { CreateSkillDialog } from "./skill-dialogs"
import { SkillInspector } from "./skill-inspector"
import { SkillLoading } from "./skill-loading"
import { ProjectDistribution } from "./project-distribution"
import {
  EditTagsDialog,
  PackageReaderDialog,
  UpdatePreviewDialog,
  UsageDialog,
  type PackageDetail,
  type UpdatePlan,
  type UsageItem,
} from "./library-dialogs"
import { callManagement as call } from "./management-client"
import {
  THEME_KEY,
  matchesFilterQuery,
  navigationGroups,
  sections,
  type MarketRow,
  type SkillActivity,
  type SkillCatalog,
  type SkillInstall,
  type SkillPrefs,
  type SkillRow,
} from "./library-types"
import { LibraryCatalogView } from "./library-catalog-view"
import { LibraryImportView } from "./library-import-view"
import { LibraryPositionsView } from "./library-positions-view"
import { LibraryActivityView } from "./library-activity-view"
import { LibrarySettingsView } from "./library-settings-view"

export function SkillLibrary({
  view,
  search,
  onlyUntagged,
  initialInspectId = "",
}: {
  view: string
  search: string
  onlyUntagged: boolean
  initialInspectId?: string
}) {
  const [tab, setTab] = useState(
    sections.some((item) => item.id === view) ? view : "authored"
  )
  const navRef = useRef<HTMLElement>(null)
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    if (typeof window === "undefined") return "light"
    try {
      return localStorage.getItem(THEME_KEY) === "dark" ? "dark" : "light"
    } catch {
      return "light"
    }
  })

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

  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 760px)")
    function revealNavigationItem() {
      const nav = navRef.current
      if (!narrow.matches || !nav) return
      const button = nav.querySelector<HTMLElement>(
        "button:focus, button[aria-current]"
      )
      const target = nav.contains(document.activeElement)
        ? (document.activeElement as HTMLElement)
        : button
      if (!target) return
      const row = nav.getBoundingClientRect()
      const item = target.getBoundingClientRect()
      if (item.left < row.left + 12) nav.scrollLeft += item.left - row.left - 12
      else if (item.right > row.right - 12)
        nav.scrollLeft += item.right - row.right + 12
    }
    revealNavigationItem()
    narrow.addEventListener("change", revealNavigationItem)
    return () => narrow.removeEventListener("change", revealNavigationItem)
  }, [tab])

  const [data, setData] = useState<SkillCatalog>()
  const [activity, setActivity] = useState<SkillActivity[]>()
  const [usage, setUsage] = useState<{
    id: string
    name: string
    items: UsageItem[]
  }>()
  const [positions, setPositions] = useState<SkillInstall[]>()
  const [projectId, setProjectId] = useState("")
  const [update, setUpdate] = useState<{
    id: string
    name: string
    plan: UpdatePlan
  }>()
  const [decisions, setDecisions] = useState<Record<string, string>>({})
  const [importMode, setImportMode] = useState<"source" | "market">("source")
  const [marketQuery, setMarketQuery] = useState("")
  const [lastMarketQuery, setLastMarketQuery] = useState("")
  const [market, setMarket] = useState<MarketRow[]>()
  const [prefs, setPrefs] = useState<SkillPrefs>()
  const [untagged, setUntagged] = useState(onlyUntagged)
  const [statusFilter, setStatusFilter] = useState<
    "all" | "published" | "draft"
  >("all")
  const [selectedTag, setSelectedTag] = useState("")
  const [editTag, setEditTag] = useState<{
    id: string
    name: string
    value: string
  }>()
  const [query, setQuery] = useState(search)
  const catalogSearchRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<{
    id: string
    name: string
    detail: PackageDetail
  }>()
  const [error, setError] = useState("")
  const [importNotice, setImportNotice] = useState("")
  const [fileError, setFileError] = useState("")
  const [pending, setPending] = useState("")
  const [distributionBusy, setDistributionBusy] = useState(false)
  const busy = Boolean(pending) || distributionBusy
  const router = useRouter()
  const [revision, refresh] = useState(0)
  const [syncError, setSyncError] = useState("")
  const [readErrors, setReadErrors] = useState<Record<string, string>>({})
  const syncRevision = useRef<number | undefined>(undefined)

  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const controller = new AbortController()
    async function tick() {
      try {
        const res = await fetch("/api/skills/revision", {
          signal: controller.signal,
          cache: "no-store",
        })
        if (!res.ok) throw new Error()
        const next = (await res.json()).revision
        if (stopped) return
        setSyncError("")
        if (syncRevision.current !== undefined && next !== syncRevision.current)
          refresh((n) => n + 1)
        syncRevision.current = next
      } catch {
        if (!stopped) setSyncError("自动同步中断，正在重连。")
      } finally {
        if (!stopped) timer = setTimeout(tick, 3000)
      }
    }
    void tick()
    return () => {
      stopped = true
      controller.abort()
      clearTimeout(timer)
    }
  }, [])

  const [loadedRevision, setLoadedRevision] = useState(-1)
  const [loadedActivityRev, setLoadedActivityRev] = useState(-1)
  const [loadedPositionsRev, setLoadedPositionsRev] = useState(-1)
  const readingCatalog = loadedRevision !== revision
  const readingView =
    (tab === "activity" && loadedActivityRev !== revision) ||
    (tab === "positions" && loadedPositionsRev !== revision)

  const [inspectedId, setInspectedId] = useState<string>(initialInspectId)
  const [inspectorPkg, setInspectorPkg] = useState<{
    id: string
    detail?: PackageDetail
    loading: boolean
    error: string
  }>({ id: "", loading: false, error: "" })
  const [inspectorUsage, setInspectorUsage] = useState<{
    id: string
    items?: UsageItem[]
    loading: boolean
    error: string
  }>({ id: "", loading: false, error: "" })

  useEffect(() => {
    const controller = new AbortController()
    const preferencesRequest = call<SkillPrefs>(
      "preferences",
      {},
      controller.signal
    )
      .then((result) => {
        if (!controller.signal.aborted) {
          setPrefs(result)
          setReadErrors((old) => ({ ...old, preferences: "" }))
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setReadErrors((old) => ({ ...old, preferences: String(e) }))
      })
    const catalogRequest = call<SkillCatalog>(
      "libraryList",
      {},
      controller.signal
    )
      .then((next) => {
        if (!controller.signal.aborted) {
          setData(next)
          setReadErrors((old) => ({ ...old, catalog: "" }))
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setReadErrors((old) => ({ ...old, catalog: String(e) }))
      })
    void Promise.all([preferencesRequest, catalogRequest]).then(() => {
      if (!controller.signal.aborted) setLoadedRevision(revision)
    })
    return () => controller.abort()
  }, [revision])

  useEffect(() => {
    if (tab === "activity") {
      if (loadedActivityRev === revision) return
      const controller = new AbortController()
      call<SkillActivity[]>("activity", {}, controller.signal)
        .then((rows) => {
          if (!controller.signal.aborted) {
            setActivity(rows)
            setReadErrors((old) => ({ ...old, activity: "" }))
          }
        })
        .catch((e) => {
          if (!controller.signal.aborted)
            setReadErrors((old) => ({ ...old, activity: String(e) }))
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoadedActivityRev(revision)
        })
      return () => controller.abort()
    }
    if (tab !== "positions") return
    if (loadedPositionsRev === revision) return
    const controller = new AbortController()
    call<SkillInstall[]>("listInstallations", {}, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) {
          setPositions(items)
          setReadErrors((old) => ({ ...old, positions: "" }))
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setReadErrors((old) => ({ ...old, positions: String(e) }))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadedPositionsRev(revision)
      })
    return () => controller.abort()
  }, [tab, revision, loadedActivityRev, loadedPositionsRev])

  const usageRequest = useRef(0)
  const packageRequest = useRef(0)

  const loadInspectorUsage = useCallback((skillId: string) => {
    const request = ++usageRequest.current
    setInspectorUsage({ id: skillId, loading: true, error: "" })
    void call<SkillInstall[]>("listInstallations", {})
      .then((projects) => {
        const items: UsageItem[] = projects.flatMap((p) =>
          p.items
            .filter((item) => item.libraryId === skillId)
            .map((item) => ({
              projectName: p.name,
              path: item.path,
              resolved: item.resolved,
              state: item.state,
            }))
        )
        setInspectorUsage((prev) =>
          request === usageRequest.current && prev.id === skillId
            ? { id: skillId, items, loading: false, error: "" }
            : prev
        )
      })
      .catch((e) => {
        const msg = e instanceof Error ? e.message : String(e)
        setInspectorUsage((prev) =>
          request === usageRequest.current && prev.id === skillId
            ? { id: skillId, loading: false, error: msg }
            : prev
        )
      })
  }, [])

  const loadInspectorPackage = useCallback(
    (skillId: string, filePath?: string) => {
      const request = ++packageRequest.current
      setInspectorPkg((prev) => ({
        id: skillId,
        detail:
          request === packageRequest.current && prev.id === skillId
            ? prev.detail
            : undefined,
        loading: true,
        error: "",
      }))
      void call<PackageDetail>(
        "libraryDetail",
        filePath ? { id: skillId, file: filePath } : { id: skillId }
      )
        .then((detail) => {
          setInspectorPkg((prev) =>
            request === packageRequest.current && prev.id === skillId
              ? { id: skillId, detail, loading: false, error: "" }
              : prev
          )
        })
        .catch((e) => {
          const msg = e instanceof Error ? e.message : String(e)
          setInspectorPkg((prev) =>
            request === packageRequest.current && prev.id === skillId
              ? { id: skillId, detail: prev.detail, loading: false, error: msg }
              : prev
          )
        })
    },
    []
  )

  const inspectSkill = useCallback((row: SkillRow, externalPkg: boolean) => {
    setInspectedId(row.id)
    if (!externalPkg) {
      setInspectorPkg({ id: "", loading: false, error: "" })
    }
  }, [])

  useEffect(() => {
    if (!inspectedId) return
    // Coalesce selection changes before starting a full installation scan.
    const timer = window.setTimeout(() => {
      loadInspectorUsage(inspectedId)
      if (inspectedId.startsWith("external--"))
        loadInspectorPackage(inspectedId)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [inspectedId, revision, loadInspectorPackage, loadInspectorUsage])

  async function compare(
    id: string,
    name: string,
    choices: Record<string, string>
  ) {
    setUpdate({
      id,
      name,
      plan: await call<UpdatePlan>("previewUpdate", { id, decisions: choices }),
    })
  }

  async function act(fn: () => Promise<void>, action = "operation") {
    if (action === "read-file") setFileError("")
    else setError("")
    setPending(action)
    try {
      await fn()
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      if (action === "read-file") setFileError(message)
      else setError(message)
    } finally {
      setPending("")
    }
  }

  useEffect(() => {
    const url = new URL(window.location.href)
    url.searchParams.delete("moonContext")
    url.searchParams.set("view", tab)
    if (query) url.searchParams.set("q", query)
    else url.searchParams.delete("q")
    if (untagged) url.searchParams.set("untagged", "1")
    else url.searchParams.delete("untagged")
    if (inspectedId) url.searchParams.set("inspect", inspectedId)
    else url.searchParams.delete("inspect")
    window.history.replaceState(window.history.state, "", url)
  }, [tab, query, untagged, inspectedId])

  const isAuthored = tab === "authored"
  const isLibrary = isAuthored || tab === "external"

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && isLibrary) {
        const target = e.target as HTMLElement | null
        if (
          target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable)
        ) {
          return
        }
        e.preventDefault()
        catalogSearchRef.current?.focus()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [isLibrary])

  function openEditor(param: string) {
    const url = new URL(window.location.href)
    new URLSearchParams(param).forEach((value, name) =>
      url.searchParams.set(name, value)
    )
    router.push(url.pathname + url.search)
  }

  const searchTerm = query.trim().toLowerCase()
  const hasLibraryFilters = Boolean(
    searchTerm ||
    untagged ||
    selectedTag ||
    (isAuthored && statusFilter !== "all")
  )
  const waitingForTags = isAuthored && untagged && !prefs
  const libraryRows = isAuthored ? data?.authored : data?.external

  const availableTags = useMemo(() => {
    if (!libraryRows || !prefs) return []
    const set = new Set<string>()
    for (const row of libraryRows) {
      for (const tag of prefs.tags[row.id] ?? []) set.add(tag)
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"))
  }, [libraryRows, prefs])

  const allLibraryTags = useMemo(() => {
    if (!prefs) return []
    const set = new Set<string>()
    for (const tags of Object.values(prefs.tags)) {
      for (const tag of tags) set.add(tag)
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"))
  }, [prefs])

  const rows = (waitingForTags ? undefined : libraryRows)?.filter((row) => {
    const rowTags = prefs?.tags[row.id] || []
    if (untagged && rowTags.length > 0) return false
    if (selectedTag && !rowTags.includes(selectedTag)) return false
    if (isAuthored && statusFilter === "published" && !row.version) return false
    if (isAuthored && statusFilter === "draft" && row.version) return false
    return matchesFilterQuery(row, rowTags, searchTerm)
  })

  const inspectedRow = useMemo(
    () =>
      isLibrary ? libraryRows?.find((r) => r.id === inspectedId) : undefined,
    [isLibrary, libraryRows, inspectedId]
  )

  const issue = isAuthored ? data?.authoredError : data?.externalError
  const currentSection =
    sections.find((section) => section.id === tab) ?? sections[0]
  const total = libraryRows?.length
  const editorParams = new URLSearchParams({ view: "authored" })
  if (query) editorParams.set("q", query)
  if (untagged) editorParams.set("untagged", "1")

  function navigate(id: string) {
    if (id === tab) return
    window.scrollTo(0, 0)
    setTab(id)
    setInspectedId("")
    setSelectedTag("")
    setStatusFilter("all")
    setImportNotice("")
    setFile(undefined)
    setFileError("")
    setUsage(undefined)
    setUpdate(undefined)
    setEditTag(undefined)
    setError("")
  }

  const firstEntry = isLibrary && total === 0 && !issue && !hasLibraryFilters
  const catalogUnavailable =
    isAuthored && Boolean(issue || (!data && !readingCatalog))
  const tagFilterUnavailable =
    waitingForTags && !readingCatalog && !catalogUnavailable
  const showCatalogLoading = isAuthored
    ? readingCatalog && !issue && (!data || waitingForTags)
    : !data && !error && !readErrors.catalog
  const catalogNotice = error || issue

  function reloadCatalog() {
    setError("")
    refresh((value) => value + 1)
  }

  function searchMarket(keyword: string) {
    if (busy || keyword.length < 2) return
    setLastMarketQuery(keyword)
    return act(async () => {
      setMarket(undefined)
      setMarket(await call<MarketRow[]>("marketSearch", { query: keyword }))
    }, "market")
  }

  const visibleMarket =
    marketQuery.trim() === lastMarketQuery ? market : undefined
  const refreshing = readingView || readingCatalog || pending === "market"
  const refreshLabel = refreshing
    ? "刷新中"
    : catalogUnavailable || tagFilterUnavailable
      ? "重试"
      : "刷新"

  const entryNames = useMemo(
    () =>
      new Map(
        [...(data?.authored ?? []), ...(data?.external ?? [])].map(
          (row) => [row.id, row.name] as const
        )
      ),
    [data]
  )

  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState("")
  const createTrigger = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const restoreLibrary = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      setCreating(false)
      setPending("")
      refresh((value) => value + 1)
    }
    window.addEventListener("pageshow", restoreLibrary)
    return () => window.removeEventListener("pageshow", restoreLibrary)
  }, [])

  useEffect(() => {
    document.title = currentSection.title + " · Skill 工作台 · Moon"
  }, [currentSection.title])

  function beginDraft() {
    createTrigger.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    setCreateError("")
    setCreating(true)
  }

  function startEntry() {
    if (tab === "authored") beginDraft()
    else {
      setImportMode("source")
      navigate("import")
    }
  }

  return (
    <div className="skill-library sw-shell" data-view={tab}>
      <aside className="sw-mast">
        <div className="sw-mast-inner">
          <div className="mb-4 flex h-8 items-center px-2.5 max-md:mb-0 max-md:h-auto max-md:px-4 max-md:py-2.5">
            <span className="truncate text-sm font-semibold tracking-[-0.015em] text-sidebar-foreground">
              Skill 工作台
            </span>
          </div>

          <nav
            ref={navRef}
            className="flex flex-1 flex-col gap-5 max-md:flex-row max-md:gap-2 max-md:overflow-x-auto max-md:border-t max-md:border-sidebar-border max-md:px-3 max-md:py-2"
            aria-label="工作台导航"
          >
            {navigationGroups.map(({ label, items }) => (
              <div
                key={label}
                className="flex flex-col gap-1 max-md:flex-none max-md:flex-row max-md:items-center"
                role="group"
                aria-label={label}
              >
                <span className="px-2.5 pb-1 text-xs font-medium text-muted-foreground/75 max-md:hidden">
                  {label}
                </span>
                {items.map(({ id, title, icon: Icon }) => {
                  const active = tab === id
                  return (
                    <button
                      key={id}
                      type="button"
                      disabled={busy}
                      aria-current={active ? "page" : undefined}
                      onClick={() => navigate(id)}
                      className={cn(
                        "flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:opacity-50 max-md:w-auto max-md:shrink-0 max-md:px-3",
                        active
                          ? "bg-card font-medium text-foreground shadow-[0_1px_2px_rgb(15_23_42/0.04)] ring-1 ring-border/80"
                          : "font-normal text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                      )}
                    >
                      <Icon
                        aria-hidden="true"
                        className={cn(
                          "size-4 shrink-0",
                          active ? "text-primary" : "text-muted-foreground/80"
                        )}
                      />
                      <span className="flex-1 truncate">{title}</span>
                    </button>
                  )
                })}
              </div>
            ))}
          </nav>

          <div className="mt-4 border-t border-border/60 pt-3 max-md:hidden">
            <Link
              href="/"
              aria-disabled={distributionBusy}
              onNavigate={(event) => {
                if (distributionBusy) event.preventDefault()
              }}
              prefetch={false}
              className="flex h-8 items-center gap-2 rounded-lg px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
            >
              <Home className="size-3.5" />
              返回 Moon 主页
            </Link>
          </div>
        </div>
      </aside>

      <header className="sw-topbar">
        <div aria-hidden="true" />

        <div className="flex shrink-0 items-center gap-2">
          {tab !== "import" && (
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 px-3 text-xs"
              disabled={busy || refreshing}
              aria-busy={refreshing}
              title="刷新"
              aria-label="刷新"
              onClick={reloadCatalog}
            >
              <RefreshCw
                className={cn(
                  "size-3.5",
                  refreshing && "motion-safe:animate-spin"
                )}
              />
              <span className="max-sm:hidden">{refreshLabel}</span>
            </Button>
          )}

          {tab === "import" &&
            importMode === "market" &&
            lastMarketQuery &&
            lastMarketQuery === marketQuery.trim() && (
              <Button
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 px-3 text-xs"
                disabled={busy || refreshing}
                aria-busy={refreshing}
                onClick={() => void searchMarket(lastMarketQuery)}
              >
                <RefreshCw
                  className={cn(
                    "size-3.5",
                    refreshing && "motion-safe:animate-spin"
                  )}
                />
                刷新结果
              </Button>
            )}

          {tab === "activity" && Boolean(activity?.length) && (
            <Button
              variant="outline"
              size="sm"
              className="h-8 px-3 text-xs"
              onClick={() => {
                const url = URL.createObjectURL(
                  new Blob([JSON.stringify(activity, null, 2)], {
                    type: "application/json",
                  })
                )
                const a = document.createElement("a")
                a.href = url
                a.download = "moon-skill-activity.json"
                a.click()
                setTimeout(() => URL.revokeObjectURL(url), 1000)
              }}
            >
              <Download className="size-3.5" />
              导出 JSON
            </Button>
          )}

          {isLibrary && data && !firstEntry && (
            <Button
              size="sm"
              className="h-8 px-3 text-xs"
              disabled={busy}
              onClick={startEntry}
            >
              {isAuthored ? (
                <Plus className="size-3.5" />
              ) : (
                <FolderInput className="size-3.5" />
              )}
              {isAuthored ? "新建 Skill" : "导入 Skill"}
            </Button>
          )}

          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            className="size-8"
            onClick={toggleTheme}
            title={theme === "dark" ? "切换浅色主题" : "切换深色主题"}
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

      <div className="sw-sheet-wrap">
        <div className="sw-sheet">
          <div className="sw-sheet-split">
            <main className="sw-main flex flex-col gap-5">
              <div className="flex flex-wrap items-baseline justify-between gap-3">
                <h1
                  id="skill-workbench-title"
                  className="text-lg font-semibold tracking-[-0.02em] text-foreground"
                >
                  {currentSection.title}
                </h1>
              </div>

              {(syncError ||
                readErrors.preferences ||
                readErrors.catalog ||
                readErrors[tab]) && (
                <Alert>
                  <AlertDescription>
                    {syncError ||
                      readErrors[tab] ||
                      readErrors.catalog ||
                      readErrors.preferences}{" "}
                    当前数据可能不是最新。
                    <Button variant="outline" size="xs" onClick={reloadCatalog}>
                      重试
                    </Button>
                  </AlertDescription>
                </Alert>
              )}

              {tab === "external" && importNotice && (
                <div
                  role="status"
                  className="flex items-center gap-2 rounded-lg border border-status-success/30 bg-status-success/10 px-3.5 py-2 text-[13px] text-foreground"
                >
                  <CheckCircle2 className="size-4 shrink-0 text-status-success" />
                  <span>{importNotice}</span>
                </div>
              )}

              {pending === "operation" && (
                <div
                  role="status"
                  className="flex items-center gap-2 rounded-lg bg-muted/50 px-3.5 py-2 text-xs text-muted-foreground"
                >
                  <RefreshCw className="size-3.5 animate-spin" />
                  正在处理请求…
                </div>
              )}

              {!isAuthored && (error || (tab === "external" && issue)) && (
                <Alert>
                  <AlertDescription>{error || issue}</AlertDescription>
                </Alert>
              )}

              {tab === "settings" ? (
                <LibrarySettingsView
                  data={data}
                  error={error}
                  busy={busy}
                  onAct={act}
                  onRefresh={() => refresh((n) => n + 1)}
                />
              ) : tab === "activity" ? (
                <LibraryActivityView
                  activity={activity}
                  entryNames={entryNames}
                  error={error}
                  readError={readErrors.activity}
                  busy={busy}
                  onAct={act}
                  onRefresh={() => refresh((n) => n + 1)}
                />
              ) : tab === "distribute" ? (
                <div className="border-t border-border pt-5">
                  {data && prefs ? (
                    <ProjectDistribution
                      onBusyChange={setDistributionBusy}
                      onCreate={beginDraft}
                      onImport={() => {
                        setImportMode("source")
                        navigate("import")
                      }}
                      authored={data.authored}
                      external={data.external}
                      revision={revision}
                      prefs={prefs}
                      onPrefs={setPrefs}
                      onRefresh={() => refresh((n) => n + 1)}
                    />
                  ) : (
                    !error &&
                    !readErrors.preferences &&
                    !readErrors.catalog && (
                      <SkillLoading label="正在读取分发清单…" shape="list" />
                    )
                  )}
                </div>
              ) : tab === "positions" ? (
                <LibraryPositionsView
                  positions={positions}
                  projectId={projectId}
                  onSelectProject={setProjectId}
                  error={error}
                  readError={readErrors.positions}
                  onAct={act}
                />
              ) : tab === "import" ? (
                <LibraryImportView
                  importMode={importMode}
                  onImportModeChange={setImportMode}
                  marketQuery={marketQuery}
                  onMarketQueryChange={setMarketQuery}
                  lastMarketQuery={lastMarketQuery}
                  visibleMarket={visibleMarket}
                  onSearchMarket={searchMarket}
                  busy={busy}
                  pending={pending}
                  onAct={act}
                  onClearError={() => setError("")}
                  onError={setError}
                  onRefresh={() => refresh((n) => n + 1)}
                  onImported={(notice, singleId) => {
                    setUntagged(false)
                    navigate("external")
                    setQuery("")
                    refresh((n) => n + 1)
                    setImportNotice(notice)
                    if (singleId) setInspectedId(singleId)
                  }}
                />
              ) : (
                <LibraryCatalogView
                  tab={tab}
                  isAuthored={isAuthored}
                  data={data}
                  prefs={prefs}
                  rows={rows}
                  total={total}
                  issue={issue}
                  catalogNotice={catalogNotice}
                  catalogUnavailable={catalogUnavailable}
                  tagFilterUnavailable={tagFilterUnavailable}
                  showCatalogLoading={showCatalogLoading}
                  readingCatalog={readingCatalog}
                  revision={revision}
                  firstEntry={firstEntry}
                  hasLibraryFilters={hasLibraryFilters}
                  query={query}
                  onQueryChange={setQuery}
                  untagged={untagged}
                  onUntaggedChange={setUntagged}
                  statusFilter={statusFilter}
                  onStatusFilterChange={setStatusFilter}
                  selectedTag={selectedTag}
                  onSelectedTagChange={setSelectedTag}
                  availableTags={availableTags}
                  allLibraryTags={allLibraryTags}
                  catalogSearchRef={catalogSearchRef}
                  inspectedId={inspectedId}
                  editorParams={editorParams}
                  busy={busy}
                  onStartEntry={startEntry}
                  onGoMarket={() => {
                    setImportMode("market")
                    navigate("import")
                  }}
                  onInspect={inspectSkill}
                  onSaveInlineTags={(rowId, nextTags) => {
                    if (!prefs) return
                    void act(async () => {
                      setPrefs(
                        await call<SkillPrefs>("saveLabels", {
                          revision: prefs.revision,
                          id: rowId,
                          tags: nextTags,
                        })
                      )
                    })
                  }}
                  onOpenEditTags={(row, tags) =>
                    setEditTag({
                      id: row.id,
                      name: row.name,
                      value: tags.join(", "),
                    })
                  }
                  onOpenUsage={(row) =>
                    void act(async () => {
                      const projects = await call<SkillInstall[]>(
                        "listInstallations",
                        {}
                      )
                      setUsage({
                        id: row.id,
                        name: row.name,
                        items: projects.flatMap((p) =>
                          p.items
                            .filter((item) => item.libraryId === row.id)
                            .map((item) => ({
                              projectName: p.name,
                              path: item.path,
                              resolved: item.resolved,
                              state: item.state,
                            }))
                        ),
                      })
                    })
                  }
                  onOpenPackageReader={(row) =>
                    void act(async () => {
                      setFile({
                        id: row.id,
                        name: row.name,
                        detail: await call<PackageDetail>("libraryDetail", {
                          id: row.id,
                        }),
                      })
                    })
                  }
                  onCheckUpdate={(row) =>
                    void act(async () => {
                      setDecisions({})
                      await compare(row.id, row.name, {})
                    })
                  }
                />
              )}
            </main>

            {inspectedRow && (
              <SkillInspector
                key={inspectedRow.id}
                skill={inspectedRow}
                isAuthored={isAuthored}
                authoredHref={
                  busy
                    ? undefined
                    : `?${editorParams}&id=${encodeURIComponent(inspectedRow.id)}`
                }
                tags={prefs?.tags[inspectedRow.id] ?? []}
                allTags={allLibraryTags}
                busy={busy}
                onSaveTags={async (nextTags) => {
                  if (!prefs) return
                  const updated = await call<SkillPrefs>("saveLabels", {
                    revision: prefs.revision,
                    id: inspectedRow.id,
                    tags: nextTags,
                  })
                  setPrefs(updated)
                }}
                packageDetail={
                  inspectorPkg.id === inspectedRow.id
                    ? inspectorPkg.detail
                    : undefined
                }
                loadingPackage={
                  inspectorPkg.id === inspectedRow.id && inspectorPkg.loading
                }
                packageError={
                  inspectorPkg.id === inspectedRow.id ? inspectorPkg.error : ""
                }
                onSelectFile={(path) =>
                  loadInspectorPackage(inspectedRow.id, path)
                }
                usageItems={
                  inspectorUsage.id === inspectedRow.id
                    ? inspectorUsage.items
                    : undefined
                }
                loadingUsage={
                  inspectorUsage.id === inspectedRow.id &&
                  inspectorUsage.loading
                }
                usageError={
                  inspectorUsage.id === inspectedRow.id
                    ? inspectorUsage.error
                    : ""
                }
                onRetryUsage={() => loadInspectorUsage(inspectedRow.id)}
                onCheckUpdate={
                  inspectedRow.origin
                    ? () =>
                        void act(async () => {
                          setDecisions({})
                          await compare(inspectedRow.id, inspectedRow.name, {})
                        })
                    : undefined
                }
                onClose={() => setInspectedId("")}
              />
            )}
          </div>
        </div>
      </div>

      {prefs && editTag && (
        <EditTagsDialog
          skillName={editTag.name}
          value={editTag.value}
          allTags={allLibraryTags}
          busy={busy}
          onChange={(next) => setEditTag({ ...editTag, value: next })}
          onSave={(tags) =>
            void act(async () => {
              setPrefs(
                await call<SkillPrefs>("saveLabels", {
                  revision: prefs.revision,
                  id: editTag.id,
                  tags,
                })
              )
              setEditTag(undefined)
            })
          }
          onClose={() => setEditTag(undefined)}
        />
      )}

      {usage && (
        <UsageDialog
          skillName={usage.name}
          items={usage.items}
          onClose={() => setUsage(undefined)}
        />
      )}

      {update && (
        <UpdatePreviewDialog
          skillName={update.name}
          plan={update.plan}
          decisions={decisions}
          busy={busy}
          onDecisionsChange={setDecisions}
          onRecompare={() =>
            void act(() => compare(update.id, update.name, decisions))
          }
          onApply={() =>
            void act(async () => {
              const previewId = update.plan.previewId
              try {
                await call("applyUpdate", { previewId })
              } catch (e) {
                const result = await call<{ outcome: string }>("updateResult", {
                  previewId,
                }).catch(() => undefined)
                refresh((n) => n + 1)
                if (result?.outcome !== "written")
                  throw new Error(
                    (result
                      ? "更新尚未确认完成。"
                      : "更新结果未知，请先核对操作记录。") + String(e)
                  )
              }
              setUpdate(undefined)
              refresh((n) => n + 1)
            })
          }
          onClose={() => setUpdate(undefined)}
        />
      )}

      {file && (
        <PackageReaderDialog
          skillName={file.name}
          detail={file.detail}
          fileError={fileError}
          reading={pending === "read-file"}
          busy={busy}
          onSelectFile={(path) =>
            void act(
              async () =>
                setFile({
                  id: file.id,
                  name: file.name,
                  detail: await call<PackageDetail>("libraryDetail", {
                    id: file.id,
                    file: path,
                  }),
                }),
              "read-file"
            )
          }
          onClose={() => {
            setFile(undefined)
            setFileError("")
          }}
        />
      )}

      {creating && (
        <CreateSkillDialog
          open
          initialName=""
          error={createError}
          onOpenChange={(open) => {
            setCreating(open)
            if (!open)
              requestAnimationFrame(() => createTrigger.current?.focus())
          }}
          onSubmit={async (payload) => {
            setCreateError("")
            try {
              const { id } = await createSkillDraft(payload)
              await openEditor("id=" + encodeURIComponent(id))
              return true
            } catch (reason) {
              setCreateError(
                reason instanceof Error ? reason.message : String(reason)
              )
              return false
            }
          }}
        />
      )}
    </div>
  )
}
