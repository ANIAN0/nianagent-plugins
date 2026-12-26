"use client"

// 左侧导航（T08）：项目 → 目录树 → 草稿；搜索/类型筛选/改名/移动/归档恢复。
// 草稿元数据操作经 update_draft（metadataRevision 并发保护 + requestKey 幂等）。
import {
  Archive,
  ChevronRight,
  Folder,
  FolderOpen,
  FileText,
  MoreHorizontal,
  PanelsTopLeft,
  Plus,
  Search,
  Workflow,
  X,
} from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { WorkbenchSegmented } from "@/ui/workbench-shell"
import { cn } from "cn"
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
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog"
import { memo, useEffect, useRef, useState, type ReactNode } from "react"
import { kindLabel } from "./reader-registry"
import {
  newRequestKey,
  type V2Directory,
  type V2Draft,
  type V2Project,
} from "./v2-api"
import {
  OrganizationEditor,
  type OrganizationAction,
} from "./organization-editor"

export type SidebarProps = {
  projects: V2Project[]
  directories: V2Directory[]
  drafts: V2Draft[]
  /** AC18：已归档草稿（恢复浏览入口）；主列表默认仅未归档。 */
  archivedDrafts: V2Draft[]
  draftId: string | null
  kindFilter: "" | "markdown" | "board" | "ui"
  search: string
  onKindFilter: (kind: "" | "markdown" | "board" | "ui") => void
  onSearch: (value: string) => void
  onSelectDraft: (draftId: string | null) => void
  /** 元数据操作（改名/移动/归档恢复）；失败由壳层错误横幅呈现。 */
  onPatchDraft: (
    draftId: string,
    patch: {
      title?: string
      directoryId?: string
      archived?: boolean
      metadataRevision: number
    },
    requestKey: string
  ) => Promise<boolean>
  onDeleteDraft?: (draftId: string, requestKey: string) => Promise<boolean>
  onCopyDraftLink?: (draft: V2Draft) => Promise<void>
  onRefresh: () => Promise<void>
  onCreateDraft?: (directoryId: string, projectId: string) => void
  onCreateProject: () => void
}

const kindIcons = { markdown: FileText, board: Workflow, ui: PanelsTopLeft }

const COLLAPSED_PROJECTS_KEY = "moon-notes-collapsed-projects"
const COLLAPSED_DIRS_KEY = "moon-notes-collapsed-dirs"

function readCollapsedMap(key: string): Record<string, boolean> {
  if (typeof window === "undefined") return {}
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, boolean>)
      : {}
  } catch {
    return {}
  }
}

function writeCollapsedMap(key: string, value: Record<string, boolean>) {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // ignore storage errors
  }
}

export const NavigationSidebar = memo(function NavigationSidebar(
  props: SidebarProps
) {
  const [editing, setEditing] = useState<OrganizationAction | null>(null)
  const [collapsedProjects, setCollapsedProjects] = useState<
    Record<string, boolean>
  >(() => readCollapsedMap(COLLAPSED_PROJECTS_KEY))
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>(
    () => readCollapsedMap(COLLAPSED_DIRS_KEY)
  )
  const [archivedOpen, setArchivedOpen] = useState(false)
  const activeRowRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    writeCollapsedMap(COLLAPSED_PROJECTS_KEY, collapsedProjects)
  }, [collapsedProjects])

  useEffect(() => {
    writeCollapsedMap(COLLAPSED_DIRS_KEY, collapsedDirs)
  }, [collapsedDirs])

  // 选中草稿（含深链进入）时自动展开所属项目与祖先目录并滚动到可视区
  useEffect(() => {
    if (!props.draftId) return
    const target =
      props.drafts.find((item) => item.id === props.draftId) ??
      props.archivedDrafts.find((item) => item.id === props.draftId)
    if (!target) return
    let frame = requestAnimationFrame(() => {
      if (
        target.archivedAt ||
        props.archivedDrafts.some((item) => item.id === target.id)
      ) {
        setArchivedOpen(true)
      }
      setCollapsedProjects((prev) =>
        prev[target.projectId] ? { ...prev, [target.projectId]: false } : prev
      )
      const ancestorIds: string[] = []
      let currentId: string | null = target.directoryId
      const visited = new Set<string>()
      while (currentId && !visited.has(currentId)) {
        visited.add(currentId)
        ancestorIds.push(currentId)
        const dir = props.directories.find((item) => item.id === currentId)
        currentId = dir?.parentId ?? null
      }
      if (ancestorIds.length > 0) {
        setCollapsedDirs((prev) => {
          if (!ancestorIds.some((id) => prev[id])) return prev
          const next = { ...prev }
          for (const id of ancestorIds) next[id] = false
          return next
        })
      }
      frame = requestAnimationFrame(() => {
        activeRowRef.current?.scrollIntoView({ block: "nearest" })
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [props.draftId, props.drafts, props.archivedDrafts, props.directories])
  const kinds: ("" | "markdown" | "board" | "ui")[] = [
    "",
    "markdown",
    "board",
    "ui",
  ]
  const hasFilter = Boolean(props.search.trim() || props.kindFilter !== "")
  const matches = (draft: V2Draft) =>
    (props.kindFilter === "" || draft.kind === props.kindFilter) &&
    (!props.search.trim() ||
      draft.title.toLowerCase().includes(props.search.trim().toLowerCase()))
  const filtered = props.drafts.filter(matches)
  const archived = props.archivedDrafts.filter(matches)
  const childrenOf = (parentId: string | null, projectId: string) =>
    props.directories.filter(
      (directory) =>
        !directory.archivedAt &&
        directory.projectId === projectId &&
        (directory.parentId ?? null) === parentId
    )
  const draftsIn = (directoryId: string) =>
    filtered.filter((draft) => draft.directoryId === directoryId)
  const dirHasMatches = (directoryId: string, projectId: string): boolean => {
    if (draftsIn(directoryId).length > 0) return true
    return childrenOf(directoryId, projectId).some((child) =>
      dirHasMatches(child.id, projectId)
    )
  }
  const orphans = filtered.filter(
    (draft) => !props.projects.some((project) => project.id === draft.projectId)
  )
  const activeProjects = props.projects.filter((project) => !project.archivedAt)
  const visibleProjects = hasFilter
    ? activeProjects.filter((project) => {
        const hasDirMatches = childrenOf(null, project.id).some((root) =>
          dirHasMatches(root.id, project.id)
        )
        const hasDirectDrafts = filtered.some(
          (draft) =>
            draft.projectId === project.id &&
            !props.directories.some(
              (directory) => directory.id === draft.directoryId
            )
        )
        return hasDirMatches || hasDirectDrafts
      })
    : activeProjects

  const renderDirectory = (
    directory: V2Directory,
    depth: number
  ): ReactNode => {
    const children = childrenOf(directory.id, directory.projectId)
    const drafts = draftsIn(directory.id)
    if (hasFilter && !dirHasMatches(directory.id, directory.projectId)) {
      return null
    }
    const isCollapsed = !hasFilter && Boolean(collapsedDirs[directory.id])
    const FolderIcon = isCollapsed ? Folder : FolderOpen
    return (
      <div key={directory.id}>
        <div
          className="group flex h-7 items-center gap-1 rounded-md pr-1 text-[13px] transition-colors hover:bg-muted/50"
          style={{ paddingLeft: 18 + depth * 18 }}
        >
          <button
            type="button"
            aria-expanded={!isCollapsed}
            onClick={() =>
              setCollapsedDirs((prev) => ({
                ...prev,
                [directory.id]: !prev[directory.id],
              }))
            }
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground"
          >
            <ChevronRight
              aria-hidden="true"
              className={cn(
                "size-3 shrink-0 text-muted-foreground/70 transition-transform duration-150",
                !isCollapsed && "rotate-90"
              )}
            />
            <FolderIcon
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground/80"
            />
            <span className="min-w-0 flex-1 truncate">{directory.name}</span>
          </button>
          <div className="flex shrink-0 items-center gap-0.5 md:hidden md:group-focus-within:flex md:group-hover:flex md:group-has-[[data-open]]:flex">
            {props.onCreateDraft && (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`在${directory.name}中新建笔记`}
                title="新建笔记"
                onClick={() =>
                  props.onCreateDraft?.(directory.id, directory.projectId)
                }
              >
                <Plus />
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="data-open:opacity-100"
                    aria-label={`管理目录${directory.name}`}
                  />
                }
              >
                <MoreHorizontal />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {props.onCreateDraft && (
                  <DropdownMenuItem
                    onClick={() =>
                      props.onCreateDraft?.(directory.id, directory.projectId)
                    }
                  >
                    新建笔记
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onClick={() =>
                    setEditing({
                      kind: "createDirectory",
                      projectId: directory.projectId,
                      parentId: directory.id,
                    })
                  }
                >
                  新建子目录
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() =>
                    setEditing({ kind: "directory", item: directory })
                  }
                >
                  管理目录
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        {!isCollapsed && (
          <div className="mt-0.5 flex flex-col gap-0.5">
            {children.map((child) => renderDirectory(child, depth + 1))}
            {drafts.map((draft) => (
              <DraftRow
                key={draft.id}
                draft={draft}
                depth={depth + 1}
                activeRowRef={
                  props.draftId === draft.id ? activeRowRef : undefined
                }
                {...props}
              />
            ))}
          </div>
        )}
      </div>
    )
  }

  const hasArchivedSection =
    props.archivedDrafts.length > 0 ||
    props.projects.some((project) => project.archivedAt) ||
    props.directories.some((directory) => directory.archivedAt)

  return (
    <nav
      aria-label="项目与草稿"
      className="flex min-h-0 w-full flex-1 flex-col text-sidebar-foreground"
    >
      {!editing && (
        <Button
          variant="outline"
          className="mb-2 md:hidden"
          onClick={props.onCreateProject}
        >
          <Plus />
          新建项目
        </Button>
      )}
      {(props.projects.length > 0 ||
        props.drafts.length > 0 ||
        hasArchivedSection ||
        hasFilter) && (
        <div className="flex flex-col gap-2 pb-3">
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              aria-label="搜索草稿"
              className="h-8 bg-card pr-7 pl-8 text-xs"
              placeholder="搜索草稿…"
              value={props.search}
              onChange={(event) => props.onSearch(event.target.value)}
            />
            {props.search && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => props.onSearch("")}
                className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          <WorkbenchSegmented
            ariaLabel="内容类型"
            className="grid w-full grid-cols-4"
            value={props.kindFilter || "all"}
            onChange={(value) =>
              props.onKindFilter(
                value === "all" ? "" : (value as SidebarProps["kindFilter"])
              )
            }
            options={kinds.map((kind) => ({
              value: kind || "all",
              label: kind === "" ? "全部" : kindLabel(kind),
            }))}
          />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto pr-0.5 pb-4">
        {editing && (
          <OrganizationEditor
            key={JSON.stringify(editing)}
            action={editing}
            directories={props.directories}
            onRefresh={props.onRefresh}
            onClose={() => setEditing(null)}
          />
        )}
        {hasFilter &&
        visibleProjects.length === 0 &&
        orphans.length === 0 &&
        archived.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-3 py-6 text-center text-xs text-muted-foreground">
            <p>没有匹配的草稿</p>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                props.onSearch("")
                props.onKindFilter("")
              }}
            >
              清除筛选
            </Button>
          </div>
        ) : null}
        {visibleProjects.map((project, index) => {
          const roots = childrenOf(null, project.id)
          const projectDrafts = filtered.filter(
            (draft) =>
              draft.projectId === project.id &&
              !props.directories.some(
                (directory) => directory.id === draft.directoryId
              )
          )
          const isCollapsed =
            !hasFilter && Boolean(collapsedProjects[project.id])
          return (
            <div
              key={project.id}
              className={cn(index > 0 && "mt-2 border-t border-border/50 pt-2")}
            >
              <div className="group flex h-7 items-center gap-1 rounded-md pr-1 pl-1.5 hover:bg-muted/50">
                <button
                  type="button"
                  aria-expanded={!isCollapsed}
                  onClick={() =>
                    setCollapsedProjects((prev) => ({
                      ...prev,
                      [project.id]: !prev[project.id],
                    }))
                  }
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-[13px] font-semibold text-foreground/85 outline-none hover:text-foreground"
                >
                  <ChevronRight
                    aria-hidden="true"
                    className={cn(
                      "size-3 shrink-0 text-muted-foreground/75 transition-transform duration-150",
                      !isCollapsed && "rotate-90"
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {project.name}
                  </span>
                </button>
                <div className="flex shrink-0 items-center gap-0.5 md:hidden md:group-focus-within:flex md:group-hover:flex md:group-has-[[data-open]]:flex">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`在${project.name}中新建目录`}
                    title="新建目录"
                    onClick={() =>
                      setEditing({
                        kind: "createDirectory",
                        projectId: project.id,
                      })
                    }
                  >
                    <Plus />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`管理项目${project.name}`}
                    title="管理项目"
                    onClick={() =>
                      setEditing({ kind: "project", item: project })
                    }
                  >
                    <MoreHorizontal />
                  </Button>
                </div>
              </div>
              {!isCollapsed && (
                <div className="mt-0.5 flex flex-col gap-0.5">
                  {roots.map((root) => renderDirectory(root, 0))}
                  {projectDrafts.map((draft) => (
                    <DraftRow
                      key={draft.id}
                      draft={draft}
                      depth={0}
                      activeRowRef={
                        props.draftId === draft.id ? activeRowRef : undefined
                      }
                      {...props}
                    />
                  ))}
                </div>
              )}
            </div>
          )
        })}
        {orphans.map((draft) => (
          <DraftRow key={draft.id} draft={draft} depth={0} {...props} />
        ))}
        {hasArchivedSection && (
          <div className="mt-3 border-t border-border/60 pt-2">
            <button
              type="button"
              aria-expanded={archivedOpen}
              onClick={() => setArchivedOpen((open) => !open)}
              className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
            >
              <ChevronRight
                aria-hidden="true"
                className={cn(
                  "size-3 shrink-0 transition-transform duration-150",
                  archivedOpen && "rotate-90"
                )}
              />
              <Archive aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="flex-1 text-left">已归档</span>
              <span className="text-[11px] font-normal text-muted-foreground/70 tabular-nums">
                {archived.length +
                  props.projects.filter((p) => p.archivedAt).length +
                  props.directories.filter((d) => d.archivedAt).length}
              </span>
            </button>
            {archivedOpen && (
              <div className="mt-1 flex flex-col gap-0.5">
                {props.projects
                  .filter((project) => project.archivedAt)
                  .map((project) => (
                    <Button
                      key={project.id}
                      variant="ghost"
                      size="sm"
                      className="h-7 w-full justify-start px-3 text-[13px] text-muted-foreground"
                      onClick={() =>
                        setEditing({ kind: "project", item: project })
                      }
                    >
                      项目 · {project.name}
                    </Button>
                  ))}
                {props.directories
                  .filter((directory) => directory.archivedAt)
                  .map((directory) => (
                    <Button
                      key={directory.id}
                      disabled={directory.ancestorArchived}
                      title={
                        directory.ancestorArchived
                          ? "请先恢复上级目录或项目"
                          : undefined
                      }
                      variant="ghost"
                      size="sm"
                      className="h-7 w-full justify-start px-3 text-[13px] text-muted-foreground"
                      onClick={() =>
                        setEditing({ kind: "directory", item: directory })
                      }
                    >
                      目录 · {directory.name}
                    </Button>
                  ))}
                {archived.map((draft) => (
                  <DraftRow
                    key={draft.id}
                    draft={draft}
                    depth={0}
                    activeRowRef={
                      props.draftId === draft.id ? activeRowRef : undefined
                    }
                    {...props}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </nav>
  )
})

function DraftRow(
  { activeRowRef, ...props }: SidebarProps & {
    draft: V2Draft
    depth: number
    activeRowRef?: React.RefObject<HTMLDivElement | null>
  }
) {
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [title, setTitle] = useState(props.draft.title)
  const [saving, setSaving] = useState(false)
  const request = useRef({ signature: "", key: "" })
  const deleteRequestKey = useRef("")
  const { draft } = props
  const KindIcon = kindIcons[draft.kind as keyof typeof kindIcons] ?? FileText
  const patch = async (body: {
    title?: string
    directoryId?: string
    archived?: boolean
  }) => {
    if (saving) return
    const signature = JSON.stringify({
      ...body,
      metadataRevision: draft.metadataRevision,
    })
    if (request.current.signature !== signature)
      request.current = { signature, key: newRequestKey() }
    setSaving(true)
    try {
      if (
        await props.onPatchDraft(
          draft.id,
          { metadataRevision: draft.metadataRevision, ...body },
          request.current.key
        )
      ) {
        setRenaming(false)
      }
    } finally {
      setSaving(false)
    }
  }
  const confirmDelete = async () => {
    if (saving || !props.onDeleteDraft) return
    if (!deleteRequestKey.current) deleteRequestKey.current = newRequestKey()
    setSaving(true)
    try {
      const ok = await props.onDeleteDraft(draft.id, deleteRequestKey.current)
      if (ok) {
        deleteRequestKey.current = ""
        setDeleting(false)
      }
    } finally {
      setSaving(false)
    }
  }
  const projectDirs = props.directories.filter(
    (item) =>
      item.projectId === draft.projectId &&
      !item.archivedAt &&
      !item.ancestorArchived
  )
  const directory = props.directories.find(
    (item) => item.id === draft.directoryId
  )
  const parentArchived = Boolean(
    directory?.archivedAt || directory?.ancestorArchived
  )
  const isArchived = Boolean(draft.archivedAt) || parentArchived

  const active = props.draftId === draft.id

  return (
    <div ref={activeRowRef}>
      <div
        className={cn(
          "group flex h-8 items-center gap-1 rounded-lg pr-1 transition-colors duration-150",
          active
            ? "bg-card text-foreground shadow-[0_1px_2px_rgb(15_23_42/0.04)] ring-1 ring-border/80"
            : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
        )}
        style={{ paddingLeft: 36 + props.depth * 18 }}
      >
        <button
          type="button"
          aria-current={active ? "page" : undefined}
          onClick={() => props.onSelectDraft(draft.id)}
          className={cn(
            "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 pr-1.5 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
            active ? "font-medium text-foreground" : "font-normal"
          )}
        >
          <KindIcon
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0",
              active ? "text-primary" : "text-muted-foreground/80"
            )}
          />
          <span className={cn("truncate", draft.archivedAt && "line-through")}>
            {draft.title}
          </span>
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                className="shrink-0 opacity-100 hover:bg-transparent hover:text-foreground focus-visible:opacity-100 md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100 data-open:opacity-100"
                aria-label={`${draft.title}的操作`}
              />
            }
          >
            <MoreHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {props.onCopyDraftLink && (
              <DropdownMenuItem
                onClick={() => void props.onCopyDraftLink?.(draft)}
              >
                复制链接
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              disabled={isArchived}
              onClick={() => {
                setTitle(draft.title)
                setRenaming(true)
              }}
            >
              改名
            </DropdownMenuItem>
            {!isArchived && projectDirs.length > 1 && (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>移动至</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {projectDirs.map((directory) => (
                    <DropdownMenuItem
                      key={directory.id}
                      disabled={directory.id === draft.directoryId}
                      onClick={() => void patch({ directoryId: directory.id })}
                    >
                      {directory.name}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
            <DropdownMenuSeparator />
            {parentArchived ? (
              <DropdownMenuItem disabled>所属项目或目录已归档</DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                onClick={() => void patch({ archived: !draft.archivedAt })}
              >
                {draft.archivedAt ? "恢复" : "归档"}
              </DropdownMenuItem>
            )}
            {isArchived && props.onDeleteDraft && (
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onClick={() => {
                  deleteRequestKey.current = ""
                  setDeleting(true)
                }}
              >
                永久删除
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <Dialog
        open={renaming}
        onOpenChange={(open) => !open && !saving && setRenaming(false)}
      >
        <DialogContent className="sm:max-w-sm">
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              if (title.trim() && title !== draft.title)
                void patch({ title: title.trim() })
              else setRenaming(false)
            }}
          >
            <DialogHeader>
              <DialogTitle>重命名草稿</DialogTitle>
            </DialogHeader>
            <Input
              aria-label="草稿名称"
              autoFocus
              disabled={saving}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={saving}
                onClick={() => setRenaming(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={saving || !title.trim()}
              >
                {saving ? "保存中…" : "保存"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog
        open={deleting}
        onOpenChange={(open) => !open && !saving && setDeleting(false)}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>永久删除草稿</DialogTitle>
          </DialogHeader>
          <p className="text-sm leading-relaxed text-muted-foreground">
            确定永久删除「{draft.title}
            」？该笔记的工作稿、历史版本、回收站内容与讨论将被彻底清除，无法恢复。
          </p>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() => setDeleting(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={saving}
              onClick={() => void confirmDelete()}
            >
              {saving ? "删除中…" : "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
