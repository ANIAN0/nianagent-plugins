"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { createSkillDraft } from "./api"
import { CreateSkillDialog } from "./skill-dialogs"
import { SkillLoading } from "./skill-loading"
import {
  CopyButton,
  SkillCheck,
  SkillEvent,
  SkillTimeline,
} from "./skill-controls"
import {
  EditTagsDialog,
  PackageReaderDialog,
  UpdatePreviewDialog,
  UsageDialog,
  getInstallStateBadge,
  type PackageDetail,
  type UpdatePlan,
  type UsageItem,
} from "./library-dialogs"
import { SkillInspector } from "./skill-inspector"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/ui/dropdown-menu"
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsiblePanel,
} from "@ui-sdk/react/collapsible"
import { ProjectDistribution } from "./project-distribution"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  Search,
  X,
  ArrowUpRight,
  Download,
  MoreHorizontal,
  ChevronRight,
  Folder,
  NotebookPen,
  Package,
  Compass,
  FolderTree,
  Layers,
  History,
  Settings,
  RefreshCw,
  Plus,
  Sun,
  Moon as MoonIcon,
  Home,
  Tag,
  GitCompare,
  FolderInput,
  CheckCircle2,
  SlidersHorizontal,
  Check,
  AlertTriangle,
  FolderOpen,
} from "lucide-react"
import { Button } from "@/ui/button"
import { Badge } from "@/ui/badge"
import { Input } from "@/ui/input"
import { Alert, AlertDescription, AlertTitle } from "@/ui/alert"
import {
  callManagement as call,
  openLocalPath,
  pickLocalSource,
} from "./management-client"
import { cn } from "cn"

type Row = {
  id: string
  name: string
  slug: string
  version?: number
  history?: string
  description?: string
  origin?: string
  revision?: string
  subdir?: string
  source: string
}
type Prefs = {
  revision: number
  tags: Record<string, string[]>
  presets: Record<string, string[]>
}
type Activity = {
  resumable?: boolean
  id: string
  time: string
  action: string
  entry: string
  target: string
  outcome: string
  reason: string
}
type MarketRow = { name: string; source: string; url: string }
type Catalog = {
  globalDirectory: string
  authored: Row[]
  external: Row[]
  authoredError: string
  externalError: string
}
type Install = {
  projectId: string
  name: string
  error: string
  items: {
    name: string
    libraryId: string
    path: string
    resolved: string
    state: string
    location: string
  }[]
}
type Preview = {
  issues: string[]
  previewId: string
  candidates: {
    key: string
    slug: string
    subdir: string
    name: string
    description: string
  }[]
}

const THEME_KEY = "moon-notes-theme"

const navigationGroups = [
  {
    label: "Skill 库",
    items: [
      { id: "authored", title: "自建 Skill", icon: NotebookPen },
      { id: "external", title: "外部 Skill", icon: Package },
    ],
  },
  {
    label: "Skill 管理",
    items: [
      { id: "import", title: "发现与导入", icon: Compass },
      { id: "positions", title: "项目安装情况", icon: FolderTree },
      { id: "distribute", title: "分发与预设", icon: Layers },
    ],
  },
  {
    label: "工作台",
    items: [
      { id: "activity", title: "活动记录", icon: History },
      { id: "settings", title: "库设置", icon: Settings },
    ],
  },
]
const sections = navigationGroups.flatMap((group) => group.items)

const ACTION_LABELS: Record<string, string> = {
  import: "外部入库",
  update: "外部更新",
  link: "创建链接",
  unlink: "解除链接",
  publish: "更新共享源",
  source: "收入外部库",
  delete: "删除条目",
  export: "导出条目",
  takeover: "迁移为链接",
}

const BROKEN_STATES = new Set([
  "broken",
  "missing",
  "missingManifest",
  "unreadable",
])

function matchesFilterQuery(row: Row, tags: string[], searchTerm: string) {
  if (!searchTerm) return true
  return [row.name, row.slug, row.description, row.origin, row.subdir, ...tags]
    .join(" ")
    .toLowerCase()
    .includes(searchTerm)
}

export function SkillLibrary({
  view,
  search,
  onlyUntagged,
}: {
  view: string
  search: string
  onlyUntagged: boolean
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

  const [data, setData] = useState<Catalog>()
  const [activity, setActivity] = useState<Activity[]>()
  const [usage, setUsage] = useState<{
    id: string
    name: string
    items: UsageItem[]
  }>()
  const [positions, setPositions] = useState<Install[]>()
  const [projectId, setProjectId] = useState("")
  const project =
    positions?.find((row) => row.projectId === projectId) ?? positions?.[0]
  const [update, setUpdate] = useState<{
    id: string
    name: string
    plan: UpdatePlan
  }>()
  const [decisions, setDecisions] = useState<Record<string, string>>({})
  const [destination, setDestination] = useState("")
  const [move, setMove] = useState<{ previewId: string; diff: string }>()
  const [importMode, setImportMode] = useState<"source" | "market">("source")
  const [sourceKind, setSourceKind] = useState<"folder" | "archive" | "git">(
    "folder"
  )
  const focusOrigin = useRef(false)
  const [marketQuery, setMarketQuery] = useState("")
  const [lastMarketQuery, setLastMarketQuery] = useState("")
  const [market, setMarket] = useState<MarketRow[]>()
  const [prefs, setPrefs] = useState<Prefs>()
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
  const [editingDirectory, setEditingDirectory] = useState(false)
  const [origin, setOrigin] = useState("")
  const [preview, setPreview] = useState<Preview>()
  const [keys, setKeys] = useState<string[]>([])
  const [file, setFile] = useState<{
    id: string
    name: string
    detail: PackageDetail
  }>()
  const [error, setError] = useState("")
  const [importNotice, setImportNotice] = useState("")
  const [fileError, setFileError] = useState("")
  const [pending, setPending] = useState("")
  const busy = Boolean(pending)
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
  const [inlineTagDraft, setInlineTagDraft] = useState("")
  const [pickingSource, setPickingSource] = useState(false)
  const readingCatalog = loadedRevision !== revision
  const readingView =
    (tab === "activity" && loadedActivityRev !== revision) ||
    (tab === "positions" && loadedPositionsRev !== revision)

  // Master-detail Inspector state
  const [inspectedId, setInspectedId] = useState<string>("")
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
    const preferencesRequest = call<Prefs>("preferences", {}, controller.signal)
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
    const catalogRequest = call<Catalog>("libraryList", {}, controller.signal)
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
      call<Activity[]>("activity", {}, controller.signal)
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
    call<Install[]>("listInstallations", {}, controller.signal)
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

  const usageRequest = useRef(0),
    packageRequest = useRef(0)
  const loadInspectorUsage = useCallback((skillId: string) => {
    const request = ++usageRequest.current
    setInspectorUsage({ id: skillId, loading: true, error: "" })
    void call<Install[]>("listInstallations", {})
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

  const inspectSkill = useCallback((row: Row, externalPkg: boolean) => {
    setInspectedId(row.id)
    if (!externalPkg) {
      setInspectorPkg({ id: "", loading: false, error: "" })
    }
  }, [])

  useEffect(() => {
    if (inspectedId) {
      loadInspectorUsage(inspectedId)
      if (inspectedId.startsWith("external--"))
        loadInspectorPackage(inspectedId)
    }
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
    url.searchParams.set("view", tab)
    if (query) url.searchParams.set("q", query)
    else url.searchParams.delete("q")
    if (untagged) url.searchParams.set("untagged", "1")
    else url.searchParams.delete("untagged")
    window.history.replaceState(window.history.state, "", url)
  }, [tab, query, untagged])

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
      for (const tag of prefs.tags[row.id] ?? []) {
        set.add(tag)
      }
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

  const entryNames = new Map(
    [...(data?.authored ?? []), ...(data?.external ?? [])].map(
      (row) => [row.id, row.name] as const
    )
  )

  function previewOrigin(explicitOrigin?: string) {
    const targetOrigin = (explicitOrigin ?? origin).trim()
    if (!targetOrigin) return
    void act(async () => {
      setPreview(undefined)
      const next = await call<Preview>("previewImport", {
        origin: targetOrigin,
      })
      setPreview(next)
      setKeys(next.candidates.map((item) => item.key))
    }, "import-preview")
  }

  const activityByDay = new Map<string, Activity[]>()
  for (const item of activity ?? []) {
    const day = new Date(item.time).toLocaleDateString("zh-CN", {
      year: "numeric",
      month: "long",
      day: "numeric",
    })
    const group = activityByDay.get(day)
    if (group) group.push(item)
    else activityByDay.set(day, [item])
  }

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

  const projectBrokenCount = useMemo(
    () =>
      project?.items.filter((it) => BROKEN_STATES.has(it.state)).length ?? 0,
    [project]
  )

  return (
    <div className="skill-library sw-shell" data-view={tab}>
      {/* L-frame Sidebar */}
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
              prefetch={false}
              className="flex h-8 items-center gap-2 rounded-lg px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
            >
              <Home className="size-3.5" />
              返回 Moon 主页
            </Link>
          </div>
        </div>
      </aside>

      {/* L-frame Topbar (48px) */}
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

      {/* Inset White Sheet */}
      <div className="sw-sheet-wrap">
        <div className="sw-sheet">
          <div className="sw-sheet-split">
            <main className="sw-main flex flex-col gap-5">
              {/* Sheet Title Row */}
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

              {/* Settings View */}
              {tab === "settings" ? (
                !data && !error ? (
                  <SkillLoading label="正在读取目录…" shape="directory" />
                ) : (
                  data && (
                    <section className="grid gap-6 border-t border-border pt-6 lg:grid-cols-[minmax(0,36%)_minmax(0,64%)] lg:items-start">
                      <div className="grid gap-1.5">
                        <h2 className="text-[14px] font-medium text-foreground">
                          全局共享库目录
                        </h2>
                        <p className="text-[13px] leading-relaxed text-muted-foreground">
                          所有外部导入与自建发布的 Skill
                          共享源均存放在此目录，各项目通过符号链接引用。
                        </p>
                      </div>

                      <div className="grid gap-4 rounded-xl border border-border bg-muted/20 p-4">
                        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3.5 py-2">
                          <code className="min-w-0 font-mono text-xs break-all text-foreground">
                            {data.globalDirectory}
                          </code>
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              title="打开目录"
                              aria-label="打开目录"
                              className="size-6 text-muted-foreground hover:text-foreground"
                              onClick={() =>
                                void act(() =>
                                  openLocalPath(data.globalDirectory)
                                )
                              }
                            >
                              <FolderOpen className="size-3.5" />
                            </Button>
                            <CopyButton
                              value={data.globalDirectory}
                              label="复制目录路径"
                              className="size-6"
                            />
                          </div>
                        </div>

                        {!editingDirectory ? (
                          <div className="flex justify-end">
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-8"
                              onClick={() => setEditingDirectory(true)}
                            >
                              迁移目录
                            </Button>
                          </div>
                        ) : (
                          <div className="grid gap-3 border-t border-border/70 pt-4">
                            <label
                              htmlFor="library-destination"
                              className="text-[13px] font-medium"
                            >
                              新目录绝对路径
                            </label>
                            <div className="flex flex-wrap items-center gap-2">
                              <Input
                                disabled={busy}
                                className="h-9 min-w-48 flex-1 bg-card font-mono text-xs"
                                id="library-destination"
                                autoFocus
                                placeholder="例如：D:\\MoonSkills"
                                value={destination}
                                onChange={(e) => {
                                  setDestination(e.target.value)
                                  setMove(undefined)
                                }}
                              />
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-9"
                                disabled={busy || !destination.trim()}
                                onClick={() =>
                                  void act(async () =>
                                    setMove(
                                      await call("previewLocation", {
                                        destination: destination.trim(),
                                      })
                                    )
                                  )
                                }
                              >
                                预览迁移
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-9"
                                disabled={busy}
                                onClick={() => {
                                  setEditingDirectory(false)
                                  setMove(undefined)
                                  setDestination("")
                                }}
                              >
                                取消
                              </Button>
                            </div>
                            {move && (
                              <div className="grid gap-3 pt-1">
                                <pre className="skill-path whitespace-pre-wrap">
                                  {move.diff}
                                </pre>
                                <div className="flex justify-end">
                                  <Button
                                    size="sm"
                                    className="h-9"
                                    disabled={busy}
                                    onClick={() =>
                                      void act(async () => {
                                        await call("applyLocation", {
                                          previewId: move.previewId,
                                        })
                                        setMove(undefined)
                                        setDestination("")
                                        setEditingDirectory(false)
                                        refresh((n) => n + 1)
                                      })
                                    }
                                  >
                                    确认迁移目录
                                  </Button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </section>
                  )
                )
              ) : /* Activity View */ tab === "activity" ? (
                <div className="flex flex-col gap-3 border-t border-border pt-5">
                  {!activity && !error && !readErrors.activity && (
                    <SkillLoading label="正在读取活动…" shape="timeline" />
                  )}
                  {activity?.length === 0 && (
                    <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
                      <History className="size-6 text-muted-foreground/60" />
                      <h2 className="text-[14px] font-medium">
                        还没有操作记录
                      </h2>
                      <p className="max-w-sm text-[13px] text-muted-foreground">
                        导入、更新或分发 Skill 后，变更时间与结果会记录在此处。
                      </p>
                    </div>
                  )}
                  {activity && activity.length > 0 && (
                    <section className="divide-y divide-border/70">
                      {Array.from(activityByDay, ([day, items]) => (
                        <div
                          key={day}
                          className="grid gap-4 py-5 first:pt-1 md:grid-cols-[9rem_minmax(0,1fr)]"
                        >
                          <h2 className="pt-1 text-xs font-medium text-muted-foreground">
                            {day}
                          </h2>
                          <SkillTimeline label={day}>
                            {items.map((row) => (
                              <SkillEvent
                                key={row.id}
                                time={row.time}
                                timeOnly
                                title={
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-medium">
                                      {ACTION_LABELS[row.action] || row.action}
                                    </span>
                                    <Badge
                                      variant={
                                        row.outcome === "failed"
                                          ? "destructive"
                                          : row.outcome === "written"
                                            ? "secondary"
                                            : "outline"
                                      }
                                      className={
                                        row.outcome === "written"
                                          ? "border-status-success/25 bg-status-success/12 text-status-success"
                                          : undefined
                                      }
                                    >
                                      {row.outcome === "written"
                                        ? "已完成"
                                        : row.outcome === "failed"
                                          ? "失败"
                                          : "待确认"}
                                    </Badge>
                                  </div>
                                }
                              >
                                <p className="text-[13px] font-medium text-foreground">
                                  {entryNames.get(row.entry) || row.entry}
                                </p>
                                {row.resumable && (
                                  <Button
                                    size="xs"
                                    variant="outline"
                                    disabled={busy}
                                    onClick={() =>
                                      void act(async () => {
                                        try {
                                          await call("applyLibraryAction", {
                                            previewId: row.id,
                                          })
                                        } finally {
                                          refresh((n) => n + 1)
                                        }
                                      })
                                    }
                                  >
                                    继续原
                                    {row.action === "delete" ? "删除" : "导出"}
                                    操作
                                  </Button>
                                )}
                                {row.target && (
                                  <code className="rounded bg-muted/50 px-2 py-1 font-mono text-xs break-all text-muted-foreground">
                                    {row.target}
                                  </code>
                                )}
                                {row.reason && row.reason !== row.target && (
                                  <p className="text-xs text-muted-foreground">
                                    {row.reason}
                                  </p>
                                )}
                              </SkillEvent>
                            ))}
                          </SkillTimeline>
                        </div>
                      ))}
                    </section>
                  )}
                </div>
              ) : /* Distribute View */ tab === "distribute" ? (
                <div className="border-t border-border pt-5">
                  {data && prefs ? (
                    <ProjectDistribution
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
              ) : /* Positions View */ tab === "positions" ? (
                <div className="grid min-w-0 gap-4 border-t border-border pt-5">
                  {positions?.length === 0 && (
                    <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
                      <FolderTree className="size-6 text-muted-foreground/60" />
                      <h2 className="text-[14px] font-medium">
                        暂无已登记项目
                      </h2>
                      <p className="max-w-sm text-[13px] text-muted-foreground">
                        在 Moon 登记项目后，此处会列出各项目的 Skill
                        安装位置与链接状态。
                      </p>
                    </div>
                  )}
                  {!positions && !error && !readErrors.positions && (
                    <SkillLoading label="正在盘点安装位置…" shape="projects" />
                  )}
                  {positions && project && (
                    <>
                      {/* Horizontal Project Selector Strip (avoids nested double-sidebar) */}
                      <div
                        role="tablist"
                        aria-label="已登记项目"
                        className="flex flex-wrap items-center gap-1.5"
                      >
                        {positions.map((row) => {
                          const active = row.projectId === project.projectId
                          const hasIssue =
                            Boolean(row.error) ||
                            row.items.some((it) => BROKEN_STATES.has(it.state))
                          return (
                            <button
                              key={row.projectId}
                              type="button"
                              role="tab"
                              aria-selected={active}
                              onClick={() => setProjectId(row.projectId)}
                              className={cn(
                                "inline-flex h-8 items-center gap-2 rounded-lg border px-3 text-[13px] transition-colors",
                                active
                                  ? "border-primary/40 bg-primary/[0.08] font-medium text-foreground"
                                  : "border-border bg-card text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                              )}
                            >
                              <Folder className="size-3.5 shrink-0" />
                              <span className="max-w-44 truncate">
                                {row.name}
                              </span>
                              {hasIssue && (
                                <span
                                  title="存在异常条目"
                                  className="size-1.5 shrink-0 rounded-full bg-destructive"
                                />
                              )}
                              <span className="text-[11px] text-muted-foreground tabular-nums">
                                {row.error ? "!" : row.items.length}
                              </span>
                            </button>
                          )
                        })}
                      </div>

                      <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-card">
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-2.5">
                          <h2 className="text-[13.5px] font-semibold text-foreground">
                            {project.name}
                          </h2>
                          {!project.error && (
                            <div className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
                              <span>{project.items.length} 项安装</span>
                              {projectBrokenCount > 0 && (
                                <span className="inline-flex items-center gap-1 font-medium text-destructive">
                                  <AlertTriangle className="size-3.5" />
                                  {projectBrokenCount} 项异常
                                </span>
                              )}
                            </div>
                          )}
                        </div>

                        {project.error && (
                          <div className="p-4">
                            <Alert>
                              <AlertDescription>
                                {project.error}
                              </AlertDescription>
                            </Alert>
                          </div>
                        )}

                        {!project.error && !project.items.length && (
                          <div className="py-12 text-center text-[13px] text-muted-foreground">
                            此项目尚未安装任何 Skill。
                          </div>
                        )}

                        <div className="divide-y divide-border/70">
                          {project.items.map((item) => {
                            const badge = getInstallStateBadge(item.state)
                            return (
                              <Collapsible key={item.path}>
                                <CollapsibleTrigger className="group flex min-h-10.5 w-full items-center gap-2.5 px-4 py-2 text-left text-[13px] font-medium transition-colors hover:bg-muted/35">
                                  <ChevronRight
                                    aria-hidden="true"
                                    className="size-3.5 shrink-0 text-muted-foreground transition-transform group-aria-expanded:rotate-90"
                                  />
                                  <span className="min-w-0 flex-1 truncate">
                                    {item.name}
                                  </span>
                                  <Badge
                                    variant={badge.variant}
                                    className={badge.className}
                                  >
                                    {badge.label}
                                  </Badge>
                                </CollapsibleTrigger>
                                <CollapsiblePanel className="border-t border-border/60 bg-muted/20 px-4 py-3">
                                  <dl className="sw-path-fields">
                                    <dt>安装路径</dt>
                                    <dd className="flex items-center justify-between gap-2">
                                      <code className="font-mono text-xs break-all text-muted-foreground">
                                        {item.path}
                                      </code>
                                      <div className="flex shrink-0 items-center gap-1">
                                        <Button
                                          type="button"
                                          variant="outline"
                                          size="xs"
                                          className="h-7 gap-1 px-2 text-xs"
                                          onClick={() =>
                                            void act(() =>
                                              openLocalPath(item.path)
                                            )
                                          }
                                        >
                                          <FolderOpen className="size-3.5" />
                                          打开目录
                                        </Button>
                                        <CopyButton
                                          value={item.path}
                                          label="复制路径"
                                          className="size-7"
                                        />
                                      </div>
                                    </dd>
                                    {item.resolved &&
                                      item.path !== item.resolved && (
                                        <>
                                          <dt>链接目标</dt>
                                          <dd className="flex items-center justify-between gap-2">
                                            <code className="font-mono text-xs break-all text-muted-foreground">
                                              {item.resolved}
                                            </code>
                                            <div className="flex shrink-0 items-center gap-1">
                                              <Button
                                                type="button"
                                                variant="outline"
                                                size="xs"
                                                className="h-7 gap-1 px-2 text-xs"
                                                onClick={() =>
                                                  void act(() =>
                                                    openLocalPath(item.resolved)
                                                  )
                                                }
                                              >
                                                <FolderOpen className="size-3.5" />
                                                打开目录
                                              </Button>
                                              <CopyButton
                                                value={item.resolved}
                                                label="复制链接目标"
                                                className="size-7"
                                              />
                                            </div>
                                          </dd>
                                        </>
                                      )}
                                  </dl>
                                </CollapsiblePanel>
                              </Collapsible>
                            )
                          })}
                        </div>
                      </section>
                    </>
                  )}
                </div>
              ) : /* Import View */ tab === "import" ? (
                <section className="sw-import grid gap-5 border-t border-border pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="inline-flex h-8 items-center rounded-lg bg-muted/70 p-0.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setImportMode("source")
                          setError("")
                        }}
                        className={cn(
                          "inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-[13px] transition-colors",
                          importMode === "source"
                            ? "bg-card font-medium text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        <Package className="size-3.5" />
                        从来源导入
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setImportMode("market")
                          setError("")
                        }}
                        className={cn(
                          "inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-[13px] transition-colors",
                          importMode === "market"
                            ? "bg-card font-medium text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        <Compass className="size-3.5" />
                        搜索市场
                      </button>
                    </div>

                    {importMode === "market" && (
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-8 text-xs"
                            >
                              浏览 skills.sh{" "}
                              <ChevronRight className="rotate-90" />
                            </Button>
                          }
                        />
                        <DropdownMenuContent align="end">
                          {[
                            ["市场首页", "https://skills.sh"],
                            ["趋势", "https://skills.sh/trending"],
                            ["主题", "https://skills.sh/topics"],
                            ["官方", "https://skills.sh/official"],
                            ["审计", "https://skills.sh/audits"],
                            ["Packs", "https://skills.sh/packs"],
                          ].map(([name, url]) => (
                            <DropdownMenuItem
                              key={url}
                              render={
                                <a
                                  href={url}
                                  target="_blank"
                                  rel="noreferrer"
                                />
                              }
                            >
                              {name}
                              <ArrowUpRight className="ml-auto size-3.5" />
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>

                  {importMode === "market" ? (
                    <div className="grid max-w-3xl min-w-0 gap-4">
                      <form
                        className="flex flex-wrap items-center gap-2"
                        onSubmit={(e) => {
                          e.preventDefault()
                          void searchMarket(marketQuery.trim())
                        }}
                      >
                        <Input
                          className="h-9 min-w-44 flex-1 text-[13px]"
                          id="skill-market"
                          aria-label="市场关键词"
                          placeholder="在 skills.sh 搜索（至少 2 个字符）"
                          value={marketQuery}
                          onChange={(e) => setMarketQuery(e.target.value)}
                        />
                        <Button
                          className="h-9 px-4"
                          type="submit"
                          disabled={busy || marketQuery.trim().length < 2}
                        >
                          {pending === "market" ? "搜索中…" : "搜索市场"}
                        </Button>
                      </form>

                      {pending === "market" && (
                        <SkillLoading label="正在搜索市场" />
                      )}

                      {visibleMarket?.length === 0 && (
                        <div
                          role="status"
                          className="rounded-lg border border-dashed border-border py-10 text-center text-[13px] text-muted-foreground"
                        >
                          没有找到与“{lastMarketQuery}”匹配的 Skill。
                        </div>
                      )}

                      {visibleMarket && visibleMarket.length > 0 && (
                        <div className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border">
                          {visibleMarket.map((item) => (
                            <div
                              key={item.url}
                              className="flex flex-wrap items-center justify-between gap-3 bg-card px-4 py-3 transition-colors hover:bg-muted/35"
                            >
                              <div className="grid min-w-0 gap-0.5">
                                <div className="flex items-center gap-1.5">
                                  <strong className="text-[13.5px] font-medium">
                                    {item.name}
                                  </strong>
                                  <a
                                    href={item.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center text-muted-foreground hover:text-primary"
                                    title="在浏览器中打开"
                                  >
                                    <ArrowUpRight className="size-3.5" />
                                  </a>
                                </div>
                                <span className="truncate font-mono text-xs text-muted-foreground">
                                  {item.source}
                                </span>
                              </div>
                              <Button
                                aria-label={`使用 ${item.name} 作为导入来源`}
                                variant="outline"
                                size="sm"
                                className="h-8"
                                disabled={busy}
                                onClick={() => {
                                  setOrigin(item.url)
                                  setSourceKind("git")
                                  setPreview(undefined)
                                  focusOrigin.current = true
                                  setImportMode("source")
                                  previewOrigin(item.url)
                                }}
                              >
                                预览并导入
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="grid max-w-3xl min-w-0 gap-4">
                      {/* Explicit Source Type Selector */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            ["folder", "本地目录"],
                            ["archive", "压缩包 (.zip / .skill)"],
                            ["git", "Git 仓库或链接"],
                          ] as const
                        ).map(([kind, label]) => (
                          <button
                            key={kind}
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setSourceKind(kind)
                              setOrigin("")
                              setPreview(undefined)
                              setError("")
                            }}
                            className={cn(
                              "inline-flex h-8 items-center rounded-lg border px-3 text-xs transition-colors",
                              sourceKind === kind
                                ? "border-primary/40 bg-primary/[0.08] font-medium text-foreground"
                                : "border-border bg-card text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                            )}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <form
                        className="flex flex-wrap items-center gap-2"
                        onSubmit={(event) => {
                          event.preventDefault()
                          if (!busy && origin.trim()) previewOrigin()
                        }}
                      >
                        <Input
                          className="h-9 min-w-44 flex-1 font-mono text-xs"
                          ref={(node) => {
                            if (node && focusOrigin.current) {
                              focusOrigin.current = false
                              node.focus()
                            }
                          }}
                          id="skill-origin"
                          aria-label={
                            sourceKind === "folder"
                              ? "本地目录路径"
                              : sourceKind === "archive"
                                ? "压缩包文件路径"
                                : "Git 仓库或链接地址"
                          }
                          placeholder={
                            sourceKind === "folder"
                              ? "选择或输入本地 Skill 目录路径，例如：D:\\skills\\my-skill"
                              : sourceKind === "archive"
                                ? "选择或输入 .zip / .skill 压缩包路径"
                                : "输入 Git 仓库或 skills.sh 链接，例如：https://github.com/owner/repo"
                          }
                          value={origin}
                          disabled={busy}
                          onChange={(e) => {
                            setOrigin(e.target.value)
                            setPreview(undefined)
                          }}
                        />
                        {sourceKind !== "git" && (
                          <Button
                            type="button"
                            variant="outline"
                            className="h-9 px-3 text-xs"
                            disabled={busy || pickingSource}
                            onClick={() => {
                              setPickingSource(true)
                              setError("")
                              void pickLocalSource(sourceKind)
                                .then((picked) => {
                                  if (picked) {
                                    setOrigin(picked)
                                    setPreview(undefined)
                                    previewOrigin(picked)
                                  }
                                })
                                .catch((e) => {
                                  setError(
                                    e instanceof Error ? e.message : String(e)
                                  )
                                })
                                .finally(() => setPickingSource(false))
                            }}
                          >
                            <FolderOpen className="size-3.5" />
                            {pickingSource
                              ? "等待选择…"
                              : sourceKind === "folder"
                                ? "选择文件夹"
                                : "选择文件"}
                          </Button>
                        )}
                        <Button
                          className="h-9 px-4 text-xs"
                          type="submit"
                          disabled={busy || !origin.trim()}
                        >
                          {pending === "import-preview"
                            ? "读取中…"
                            : "预览导入"}
                        </Button>
                      </form>

                      {pending === "import-preview" && (
                        <SkillLoading label="正在读取候选条目" />
                      )}

                      {preview && (
                        <fieldset className="grid gap-3 pt-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <legend className="text-[13px] font-medium">
                              选择入库条目（{keys.length} /{" "}
                              {preview.candidates.length}）
                            </legend>
                            {preview.candidates.length > 1 && (
                              <div className="flex gap-1">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  disabled={busy}
                                  onClick={() =>
                                    setKeys(
                                      preview.candidates.map((c) => c.key)
                                    )
                                  }
                                >
                                  全选
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  disabled={busy}
                                  onClick={() => setKeys([])}
                                >
                                  清空
                                </Button>
                              </div>
                            )}
                          </div>

                          {preview.issues.map((itemIssue) => (
                            <Alert key={itemIssue}>
                              <AlertDescription>{itemIssue}</AlertDescription>
                            </Alert>
                          ))}

                          <div className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border">
                            {preview.candidates.map((item) => (
                              <label
                                key={item.key}
                                className="skill-choice flex cursor-pointer items-start gap-3 rounded-none border-0 bg-card px-4 py-3 transition-colors hover:bg-muted/35"
                              >
                                <SkillCheck
                                  checked={keys.includes(item.key)}
                                  disabled={busy}
                                  onChange={(checked) =>
                                    setKeys(
                                      checked
                                        ? [...keys, item.key]
                                        : keys.filter((k) => k !== item.key)
                                    )
                                  }
                                />
                                <span className="grid min-w-0 gap-0.5">
                                  <strong className="text-[13.5px] font-medium">
                                    {item.name}
                                  </strong>
                                  <code className="font-mono text-xs text-muted-foreground">
                                    {item.subdir || item.slug}
                                  </code>
                                  {item.description && (
                                    <span className="text-xs leading-relaxed text-muted-foreground">
                                      {item.description}
                                    </span>
                                  )}
                                </span>
                              </label>
                            ))}
                          </div>

                          {!preview.candidates.length &&
                            !preview.issues.length && (
                              <p
                                role="status"
                                className="rounded-lg border border-dashed border-border py-6 text-center text-[13px] text-muted-foreground"
                              >
                                此来源没有可导入的 Skill。
                              </p>
                            )}

                          <div className="flex justify-end pt-1">
                            <Button
                              className="h-9"
                              disabled={busy || !keys.length}
                              onClick={() =>
                                void act(async () => {
                                  let imported: string[]
                                  try {
                                    imported = await call<string[]>(
                                      "applyImport",
                                      {
                                        previewId: preview.previewId,
                                        keys,
                                      }
                                    )
                                  } catch (e) {
                                    refresh((n) => n + 1)
                                    const receipts = await call<
                                      {
                                        key: string
                                        outcome: string
                                        reason: string
                                      }[]
                                    >("importResult", {
                                      previewId: preview.previewId,
                                    }).catch(() => undefined)
                                    if (!receipts)
                                      throw new Error(
                                        "导入结果待核对，请查看操作记录。" +
                                          String(e)
                                      )
                                    const pendingKeys = keys.filter(
                                      (key) =>
                                        !receipts.some(
                                          (row) =>
                                            row.key === key &&
                                            row.outcome === "written"
                                        )
                                    )
                                    setKeys(pendingKeys)
                                    if (!pendingKeys.length) {
                                      setPreview(undefined)
                                      navigate("external")
                                      setImportNotice(
                                        "已核对，全部 " +
                                          keys.length +
                                          " 项已收入库。"
                                      )
                                      return
                                    }
                                    throw new Error(
                                      "已保留待处理项。" +
                                        keys
                                          .map((key) => {
                                            const receipt = receipts.find(
                                              (row) => row.key === key
                                            )
                                            return (
                                              (preview.candidates.find(
                                                (c) => c.key === key
                                              )?.name || key) +
                                              " · " +
                                              (receipt?.outcome === "written"
                                                ? receipt.reason || "已入库"
                                                : receipt?.reason || "结果未知")
                                            )
                                          })
                                          .join("；")
                                    )
                                  }
                                  const items = await call<
                                    {
                                      key: string
                                      outcome: string
                                      reason: string
                                    }[]
                                  >("importResult", {
                                    previewId: preview.previewId,
                                  }).catch(() => [])
                                  const report = items
                                    .filter((item) => keys.includes(item.key))
                                    .map(
                                      (item) =>
                                        (preview.candidates.find(
                                          (c) => c.key === item.key
                                        )?.name || item.key) +
                                        " · " +
                                        item.reason
                                    )
                                  setPreview(undefined)
                                  setUntagged(false)
                                  navigate("external")
                                  setQuery("")
                                  refresh((n) => n + 1)
                                  setImportNotice(
                                    "已收入外部库，合计 " +
                                      imported.length +
                                      " 项。" +
                                      report.join("；")
                                  )
                                  if (imported.length === 1) {
                                    const id = imported[0]
                                    setInspectedId(id)
                                    loadInspectorPackage(id)
                                    loadInspectorUsage(id)
                                  }
                                }, "import-apply")
                              }
                            >
                              {pending === "import-apply"
                                ? "正在入库…"
                                : `收入外部库（${keys.length}）`}
                            </Button>
                          </div>
                        </fieldset>
                      )}
                    </div>
                  )}
                </section>
              ) : (
                /* Library Views (Authored / External) */
                <section
                  className="grid min-w-0 gap-4"
                  aria-labelledby={
                    isAuthored ? "skill-workbench-title" : undefined
                  }
                >
                  {(!isAuthored || data || !readingCatalog || revision > 0) &&
                    data &&
                    !firstEntry &&
                    !catalogUnavailable && (
                      <div className="flex flex-col gap-2.5">
                        {/* Unified h-8 Filter & Search Toolbar */}
                        <div className="flex flex-wrap items-center justify-between gap-2.5">
                          <div className="inline-flex h-8 items-center rounded-lg bg-muted/70 p-0.5">
                            {isAuthored ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setStatusFilter("all")
                                    setUntagged(false)
                                  }}
                                  className={cn(
                                    "inline-flex h-7 items-center rounded-md px-2.5 text-[13px] transition-colors",
                                    statusFilter === "all" && !untagged
                                      ? "bg-card font-medium text-foreground shadow-xs"
                                      : "text-muted-foreground hover:text-foreground"
                                  )}
                                >
                                  全部
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setStatusFilter("published")
                                    setUntagged(false)
                                  }}
                                  className={cn(
                                    "inline-flex h-7 items-center rounded-md px-3 text-[13px] transition-colors",
                                    statusFilter === "published" && !untagged
                                      ? "bg-card font-medium text-foreground shadow-xs"
                                      : "text-muted-foreground hover:text-foreground"
                                  )}
                                >
                                  已发布
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setStatusFilter("draft")
                                    setUntagged(false)
                                  }}
                                  className={cn(
                                    "inline-flex h-7 items-center rounded-md px-3 text-[13px] transition-colors",
                                    statusFilter === "draft" && !untagged
                                      ? "bg-card font-medium text-foreground shadow-xs"
                                      : "text-muted-foreground hover:text-foreground"
                                  )}
                                >
                                  草稿
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setUntagged(false)}
                                  className={cn(
                                    "inline-flex h-7 items-center rounded-md px-2.5 text-[13px] transition-colors",
                                    !untagged
                                      ? "bg-card font-medium text-foreground shadow-xs"
                                      : "text-muted-foreground hover:text-foreground"
                                  )}
                                >
                                  全部
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedTag("")
                                    setUntagged(true)
                                  }}
                                  className={cn(
                                    "inline-flex h-7 items-center rounded-md px-2.5 text-[13px] transition-colors",
                                    untagged
                                      ? "bg-card font-medium text-foreground shadow-xs"
                                      : "text-muted-foreground hover:text-foreground"
                                  )}
                                >
                                  未打标签
                                </button>
                              </>
                            )}
                          </div>

                          <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
                            {/* Search Input inside Library Toolbar */}
                            <div
                              role="search"
                              className="relative w-full min-w-44 sm:w-64"
                            >
                              <Search
                                aria-hidden
                                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                              />
                              <Input
                                ref={catalogSearchRef}
                                className="h-8 bg-card pr-8 pl-8 text-[13px] shadow-none"
                                aria-label={
                                  isAuthored
                                    ? "搜索自建 Skill"
                                    : "搜索外部 Skill"
                                }
                                placeholder="筛选名称、标识或说明…"
                                value={query}
                                onKeyDown={(e) => {
                                  if (
                                    e.key === "Escape" &&
                                    !e.nativeEvent.isComposing
                                  ) {
                                    setQuery("")
                                  }
                                }}
                                onChange={(e) => setQuery(e.target.value)}
                              />
                              {query ? (
                                <Button
                                  className="absolute top-1/2 right-1 -translate-y-1/2"
                                  size="icon-xs"
                                  variant="ghost"
                                  title="清除搜索（Esc）"
                                  aria-label="清除搜索"
                                  onClick={() => {
                                    setQuery("")
                                    catalogSearchRef.current?.focus()
                                  }}
                                >
                                  <X aria-hidden />
                                </Button>
                              ) : (
                                <kbd className="pointer-events-none absolute top-1/2 right-2 hidden -translate-y-1/2 rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground sm:inline-block">
                                  /
                                </kbd>
                              )}
                            </div>

                            {/* Tag Filter Dropdown */}
                            <DropdownMenu>
                              <DropdownMenuTrigger
                                disabled={isAuthored && !prefs && !untagged}
                                render={
                                  <Button
                                    variant={
                                      selectedTag || (isAuthored && untagged)
                                        ? "secondary"
                                        : "outline"
                                    }
                                    size="sm"
                                    className="h-8 gap-1.5 px-2.5 text-xs"
                                  >
                                    <SlidersHorizontal className="size-3.5" />
                                    <span>
                                      {selectedTag
                                        ? `标签: ${selectedTag}`
                                        : isAuthored && untagged
                                          ? "未打标签"
                                          : "标签筛选"}
                                    </span>
                                  </Button>
                                }
                              />
                              <DropdownMenuContent
                                align="end"
                                className="max-h-72 w-48 overflow-y-auto"
                              >
                                <DropdownMenuItem
                                  onClick={() => {
                                    setSelectedTag("")
                                    setUntagged(false)
                                  }}
                                >
                                  <span className="flex-1">全部标签</span>
                                  {!selectedTag && !untagged && (
                                    <Check className="size-3.5 text-primary" />
                                  )}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  onClick={() => {
                                    setSelectedTag("")
                                    setStatusFilter("all")
                                    setUntagged(true)
                                  }}
                                >
                                  <span className="flex-1">仅看未打标签</span>
                                  {untagged && (
                                    <Check className="size-3.5 text-primary" />
                                  )}
                                </DropdownMenuItem>
                                {availableTags.length > 0 && (
                                  <>
                                    <DropdownMenuSeparator />
                                    {availableTags.map((tag) => (
                                      <DropdownMenuItem
                                        key={tag}
                                        onClick={() => {
                                          setUntagged(false)
                                          setSelectedTag(
                                            selectedTag === tag ? "" : tag
                                          )
                                        }}
                                      >
                                        <span className="flex-1 truncate">
                                          {tag}
                                        </span>
                                        {selectedTag === tag && (
                                          <Check className="size-3.5 text-primary" />
                                        )}
                                      </DropdownMenuItem>
                                    ))}
                                  </>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>

                            {hasLibraryFilters && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
                                onClick={() => {
                                  setQuery("")
                                  setUntagged(false)
                                  setSelectedTag("")
                                  setStatusFilter("all")
                                }}
                              >
                                <X className="size-3.5" />
                                重置
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    )}

                  {isAuthored &&
                    (catalogNotice ||
                      catalogUnavailable ||
                      tagFilterUnavailable) && (
                      <Alert>
                        {catalogUnavailable && (
                          <AlertTitle>无法读取自建 Skill</AlertTitle>
                        )}
                        {tagFilterUnavailable && (
                          <AlertTitle>无法读取 Skill 标签</AlertTitle>
                        )}
                        {catalogNotice && (
                          <AlertDescription>{catalogNotice}</AlertDescription>
                        )}
                      </Alert>
                    )}

                  {showCatalogLoading && (
                    <SkillLoading label="正在读取技能库" />
                  )}

                  {rows?.length === 0 &&
                    !issue &&
                    (firstEntry ? (
                      <section className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border px-6 py-20 text-center">
                        {isAuthored ? (
                          <NotebookPen className="size-6 text-muted-foreground/60" />
                        ) : (
                          <Package className="size-6 text-muted-foreground/60" />
                        )}
                        <div className="grid max-w-sm gap-1">
                          <h2 className="text-[14px] font-medium">
                            {isAuthored
                              ? "还没有自建 Skill"
                              : "还没有外部 Skill"}
                          </h2>
                          <p className="text-[13px] leading-relaxed text-muted-foreground">
                            {isAuthored
                              ? "创建你的第一个 Skill，支持分块编辑、版本快照与多项目分发。"
                              : "导入本地目录、压缩包或仓库，也可以先搜索市场。"}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={startEntry}
                          >
                            {isAuthored ? (
                              <Plus className="size-3.5" />
                            ) : (
                              <Download className="size-3.5" />
                            )}
                            {isAuthored ? "新建 Skill" : "从来源导入"}
                          </Button>
                          {tab === "external" && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => {
                                setImportMode("market")
                                navigate("import")
                              }}
                            >
                              <Search className="size-3.5" />
                              搜索市场
                            </Button>
                          )}
                        </div>
                      </section>
                    ) : (
                      <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border px-6 py-16 text-center">
                        <h2 className="text-[13.5px] font-medium text-foreground">
                          没有符合当前筛选条件的 Skill
                        </h2>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setQuery("")
                            setUntagged(false)
                            setSelectedTag("")
                            setStatusFilter("all")
                            if (isAuthored && total)
                              catalogSearchRef.current?.focus()
                          }}
                        >
                          清除全部筛选
                        </Button>
                      </div>
                    ))}

                  {/* Aligned Ledger Table */}
                  {rows && rows.length > 0 && (
                    <div className="overflow-hidden rounded-xl border border-border">
                      <div className="hidden grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,0.8fr)_72px_100px] items-center gap-4 border-b border-border bg-muted/30 px-4 py-2 text-xs font-medium text-muted-foreground md:grid">
                        <span>名称与说明</span>
                        <span>{isAuthored ? "标识" : "来源"}</span>
                        <span>标签</span>
                        <span className="text-right">
                          {isAuthored ? "版本" : "类型"}
                        </span>
                        <span className="text-right">操作</span>
                      </div>

                      <div className="divide-y divide-border/70">
                        {rows.map((row, idx) => {
                          const tags = prefs?.tags[row.id] ?? []
                          const selected = inspectedId === row.id
                          const authoredHref = busy
                            ? undefined
                            : `?${editorParams}&id=${encodeURIComponent(row.id)}`

                          return (
                            <article
                              key={row.id}
                              data-selected={selected || undefined}
                              tabIndex={0}
                              onClick={() => inspectSkill(row, !isAuthored)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  if (
                                    (e.target as HTMLElement).tagName ===
                                    "ARTICLE"
                                  ) {
                                    e.preventDefault()
                                    inspectSkill(row, !isAuthored)
                                  }
                                } else if (e.key === "ArrowDown") {
                                  const next = rows[idx + 1]
                                  if (next) {
                                    e.preventDefault()
                                    inspectSkill(next, !isAuthored)
                                  }
                                } else if (e.key === "ArrowUp") {
                                  const prev = rows[idx - 1]
                                  if (prev) {
                                    e.preventDefault()
                                    inspectSkill(prev, !isAuthored)
                                  }
                                }
                              }}
                              className={cn(
                                "group grid cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-3 transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,0.8fr)_72px_100px]",
                                selected
                                  ? "bg-primary/[0.06]"
                                  : "bg-card hover:bg-muted/40"
                              )}
                            >
                              {/* Col 1: Name + Description */}
                              <div className="grid min-w-0 gap-1">
                                <div className="flex min-w-0 items-center gap-2">
                                  <span
                                    className={cn(
                                      "truncate text-sm font-medium",
                                      selected
                                        ? "text-primary"
                                        : "text-foreground"
                                    )}
                                  >
                                    {row.name}
                                  </span>
                                </div>
                                {row.description && (
                                  <p className="line-clamp-1 max-w-[68ch] text-xs text-muted-foreground">
                                    {row.description}
                                  </p>
                                )}
                              </div>

                              {/* Col 2: Slug or Origin */}
                              <div
                                className="hidden min-w-0 items-center gap-1 md:flex"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {isAuthored ? (
                                  row.slug && row.slug !== row.name ? (
                                    <>
                                      <code className="truncate font-mono text-xs text-muted-foreground">
                                        {row.slug}
                                      </code>
                                      <CopyButton
                                        value={row.slug}
                                        label="复制标识"
                                        className="size-5 shrink-0 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
                                      />
                                    </>
                                  ) : (
                                    <span className="text-xs text-muted-foreground/45">
                                      —
                                    </span>
                                  )
                                ) : row.origin ? (
                                  <>
                                    <code className="truncate font-mono text-xs text-muted-foreground">
                                      {row.origin}
                                    </code>
                                    <CopyButton
                                      value={row.origin}
                                      label="复制来源"
                                      className="size-5 shrink-0 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
                                    />
                                  </>
                                ) : (
                                  <span className="text-xs text-muted-foreground/45">
                                    —
                                  </span>
                                )}
                              </div>

                              {/* Col 3: Inline Interactive Tags across Authored & External */}
                              <div
                                className="hidden min-w-0 items-center gap-1 md:flex"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <DropdownMenu
                                  onOpenChange={(open) => {
                                    if (!open) setInlineTagDraft("")
                                  }}
                                >
                                  <DropdownMenuTrigger
                                    disabled={busy || !prefs}
                                    render={
                                      <button
                                        type="button"
                                        aria-label={`编辑 ${row.name} 的标签`}
                                        className="group/tag inline-flex max-w-full min-w-0 items-center gap-1 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-muted"
                                      />
                                    }
                                  >
                                    {tags.length > 0 ? (
                                      <>
                                        {tags.slice(0, 2).map((tag) => (
                                          <span
                                            key={tag}
                                            className={cn(
                                              "inline-flex h-5 max-w-24 items-center truncate rounded px-1.5 text-xs",
                                              selectedTag === tag
                                                ? "bg-primary/15 font-medium text-primary"
                                                : "bg-muted text-foreground"
                                            )}
                                          >
                                            {tag}
                                          </span>
                                        ))}
                                        {tags.length > 2 && (
                                          <span className="text-xs text-muted-foreground tabular-nums">
                                            +{tags.length - 2}
                                          </span>
                                        )}
                                      </>
                                    ) : (
                                      <span className="inline-flex h-5 items-center gap-1 text-xs text-muted-foreground/70 group-hover/tag:text-foreground">
                                        <Plus className="size-3" />
                                        标签
                                      </span>
                                    )}
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent
                                    align="start"
                                    className="w-64 overflow-hidden p-0"
                                  >
                                    <form
                                      className="flex items-center gap-1.5 border-b border-border bg-muted/20 p-2"
                                      onSubmit={(e) => {
                                        e.preventDefault()
                                        if (!prefs) return
                                        const additions = inlineTagDraft
                                          .split(/[,，]/)
                                          .map((s) => s.trim())
                                          .filter(Boolean)
                                        if (!additions.length) return
                                        const nextTags = [
                                          ...new Set([...tags, ...additions]),
                                        ]
                                        setInlineTagDraft("")
                                        void act(async () => {
                                          setPrefs(
                                            await call<Prefs>("saveLabels", {
                                              revision: prefs.revision,
                                              id: row.id,
                                              tags: nextTags,
                                            })
                                          )
                                        })
                                      }}
                                    >
                                      <Input
                                        value={inlineTagDraft}
                                        onChange={(e) =>
                                          setInlineTagDraft(e.target.value)
                                        }
                                        onKeyDown={(e) => e.stopPropagation()}
                                        placeholder="输入标签，回车添加…"
                                        className="h-8 flex-1 bg-card text-xs"
                                      />
                                      <Button
                                        type="submit"
                                        size="icon-sm"
                                        variant="outline"
                                        disabled={
                                          busy || !inlineTagDraft.trim()
                                        }
                                        className="size-8 shrink-0"
                                        aria-label="添加标签"
                                      >
                                        <Plus className="size-3.5" />
                                      </Button>
                                    </form>
                                    {allLibraryTags.length > 0 ? (
                                      <div className="max-h-52 overflow-y-auto p-1">
                                        {allLibraryTags.map((tag) => {
                                          const checked = tags.includes(tag)
                                          return (
                                            <DropdownMenuItem
                                              key={tag}
                                              className="h-8 rounded-md px-2 text-xs"
                                              onClick={() => {
                                                if (!prefs) return
                                                const nextTags = checked
                                                  ? tags.filter(
                                                      (t) => t !== tag
                                                    )
                                                  : [...tags, tag]
                                                void act(async () => {
                                                  setPrefs(
                                                    await call<Prefs>(
                                                      "saveLabels",
                                                      {
                                                        revision:
                                                          prefs.revision,
                                                        id: row.id,
                                                        tags: nextTags,
                                                      }
                                                    )
                                                  )
                                                })
                                              }}
                                            >
                                              <span className="flex-1 truncate">
                                                {tag}
                                              </span>
                                              {checked && (
                                                <Check className="size-3.5 text-primary" />
                                              )}
                                            </DropdownMenuItem>
                                          )
                                        })}
                                      </div>
                                    ) : (
                                      <p className="px-3 py-3 text-center text-xs text-muted-foreground">
                                        输入标签名称后按回车添加
                                      </p>
                                    )}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>

                              {/* Col 4: Version or Type */}
                              <div className="hidden justify-end md:flex">
                                {isAuthored ? (
                                  <span
                                    className={cn(
                                      "inline-flex items-center gap-1.5 text-xs tabular-nums",
                                      row.version
                                        ? "font-medium text-foreground"
                                        : "text-muted-foreground"
                                    )}
                                  >
                                    <span
                                      aria-hidden="true"
                                      className={cn(
                                        "size-1.5 rounded-full",
                                        row.version
                                          ? "bg-primary"
                                          : "bg-muted-foreground/45"
                                      )}
                                    />
                                    {row.version ? `V${row.version}` : "草稿"}
                                  </span>
                                ) : (
                                  <span className="text-xs text-muted-foreground">
                                    外部包
                                  </span>
                                )}
                              </div>

                              {/* Col 5: Actions */}
                              <div
                                className="flex items-center justify-end gap-1.5"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {isAuthored ? (
                                  <Button
                                    variant="outline"
                                    size="xs"
                                    disabled={busy}
                                    render={
                                      <Link
                                        href={authoredHref ?? "#"}
                                        prefetch={false}
                                      />
                                    }
                                    className="hidden h-7 px-2.5 text-xs sm:inline-flex"
                                  >
                                    编辑
                                  </Button>
                                ) : (
                                  <Button
                                    variant="outline"
                                    size="xs"
                                    disabled={busy}
                                    className="hidden h-7 px-2.5 text-xs sm:inline-flex"
                                    onClick={() => inspectSkill(row, true)}
                                  >
                                    详情
                                  </Button>
                                )}

                                <DropdownMenu>
                                  <DropdownMenuTrigger
                                    disabled={busy}
                                    render={
                                      <Button
                                        size="icon-xs"
                                        variant="outline"
                                        className="size-7"
                                        aria-label={row.name + " 的操作"}
                                      />
                                    }
                                  >
                                    <MoreHorizontal aria-hidden />
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end">
                                    <DropdownMenuGroup>
                                      {prefs && (
                                        <DropdownMenuItem
                                          onClick={() =>
                                            setEditTag({
                                              id: row.id,
                                              name: row.name,
                                              value: (
                                                prefs.tags[row.id] || []
                                              ).join(", "),
                                            })
                                          }
                                        >
                                          <Tag className="size-3.5" />
                                          编辑标签
                                        </DropdownMenuItem>
                                      )}
                                      <DropdownMenuItem
                                        onClick={() =>
                                          void act(async () => {
                                            const projects = await call<
                                              Install[]
                                            >("listInstallations", {})
                                            setUsage({
                                              id: row.id,
                                              name: row.name,
                                              items: projects.flatMap((p) =>
                                                p.items
                                                  .filter(
                                                    (item) =>
                                                      item.libraryId === row.id
                                                  )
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
                                      >
                                        <FolderTree className="size-3.5" />
                                        查看安装位置
                                      </DropdownMenuItem>
                                      {!isAuthored && (
                                        <DropdownMenuItem
                                          onClick={() =>
                                            void act(async () => {
                                              setFile({
                                                id: row.id,
                                                name: row.name,
                                                detail:
                                                  await call<PackageDetail>(
                                                    "libraryDetail",
                                                    { id: row.id }
                                                  ),
                                              })
                                            })
                                          }
                                        >
                                          <Package className="size-3.5" />
                                          弹窗阅读原包
                                        </DropdownMenuItem>
                                      )}
                                      {row.origin && (
                                        <DropdownMenuItem
                                          onClick={() =>
                                            void act(async () => {
                                              setDecisions({})
                                              await compare(
                                                row.id,
                                                row.name,
                                                {}
                                              )
                                            })
                                          }
                                        >
                                          <GitCompare className="size-3.5" />
                                          检查来源更新
                                        </DropdownMenuItem>
                                      )}
                                    </DropdownMenuGroup>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                            </article>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </section>
              )}
            </main>

            {/* Docked Master-Detail Inspector */}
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
                  const updated = await call<Prefs>("saveLabels", {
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

      {/* Focused Modal Workflows */}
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
                await call<Prefs>("saveLabels", {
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
