"use client"

// 左侧导航（T08）：项目 → 目录树 → 草稿；搜索/类型筛选/改名/移动/归档恢复。
// 草稿元数据操作经 update_draft（metadataRevision 并发保护 + requestKey 幂等）。
import {
  Search,
  Folder,
  FileText,
  Workflow,
  PanelsTopLeft,
  MoreHorizontal,
  Plus,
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
import { memo, useRef, useState, type ReactNode } from "react"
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
}

const kindIcons = { markdown: FileText, board: Workflow, ui: PanelsTopLeft }

export const NavigationSidebar = memo(function NavigationSidebar(
  props: SidebarProps
) {
  const [editing, setEditing] = useState<OrganizationAction | null>(null)
  const kinds: ("" | "markdown" | "board" | "ui")[] = [
    "",
    "markdown",
    "board",
    "ui",
  ]
  const matches = (draft: V2Draft) =>
    (props.kindFilter === "" || draft.kind === props.kindFilter) &&
    (!props.search ||
      draft.title.toLowerCase().includes(props.search.toLowerCase()))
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
  const orphans = filtered.filter(
    (draft) => !props.projects.some((project) => project.id === draft.projectId)
  )

  const renderDirectory = (
    directory: V2Directory,
    depth: number
  ): ReactNode => {
    const children = childrenOf(directory.id, directory.projectId)
    const drafts = draftsIn(directory.id)
    return (
      <div key={directory.id}>
        <div
          className="group flex items-center gap-1.5 py-1.5 pr-1 text-xs font-medium text-muted-foreground"
          style={{ paddingLeft: 12 + depth * 12 }}
        >
          <Folder className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{directory.name}</span>
          {props.onCreateDraft && (
            <Button
              variant="ghost"
              size="icon-xs"
              className="opacity-70 hover:opacity-100"
              aria-label={`在${directory.name}中新建草稿`}
              title="新建草稿"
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
                  className="opacity-70 hover:opacity-100"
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
                  新建草稿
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
        {children.map((child) => renderDirectory(child, depth + 1))}
        {drafts.map((draft) => (
          <DraftRow key={draft.id} draft={draft} depth={depth + 1} {...props} />
        ))}
      </div>
    )
  }

  return (
    <nav
      aria-label="项目与草稿"
      className="flex min-h-0 w-full flex-1 flex-col text-sidebar-foreground"
    >
      <div className="flex flex-col gap-2.5 pb-3">
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label="搜索草稿"
            className="h-8 bg-card pl-8 text-xs"
            placeholder="搜索草稿…"
            value={props.search}
            onChange={(event) => props.onSearch(event.target.value)}
          />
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
      <div className="min-h-0 flex-1 overflow-y-auto pr-0.5 pb-4">
        <Button
          variant="ghost"
          className="mb-1.5 h-8 w-full justify-start gap-2 rounded-lg px-2.5 text-xs font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground"
          onClick={() => setEditing({ kind: "createProject" })}
        >
          <Plus className="size-3.5" />
          新建项目
        </Button>
        {editing && (
          <OrganizationEditor
            key={JSON.stringify(editing)}
            action={editing}
            directories={props.directories}
            onRefresh={props.onRefresh}
            onClose={() => setEditing(null)}
          />
        )}
        {props.projects.length === 0 && props.drafts.length === 0 && (
          <p className="px-3 py-4 text-xs leading-5 text-muted-foreground">
            还没有项目。点击「新建项目」或让 Agent 发布草稿后，即可在这里协作。
          </p>
        )}
        {props.projects
          .filter((project) => !project.archivedAt)
          .map((project) => {
            const roots = childrenOf(null, project.id)
            const projectDrafts = filtered.filter(
              (draft) =>
                draft.projectId === project.id &&
                !props.directories.some(
                  (directory) => directory.id === draft.directoryId
                )
            )
            return (
              <div key={project.id} className="mb-1">
                <div className="flex items-center gap-1 pt-3 pr-1 pl-3 text-xs font-semibold text-muted-foreground">
                  <span className="min-w-0 flex-1 truncate">
                    {project.name}
                  </span>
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
                {roots.map((root) => renderDirectory(root, 0))}
                {projectDrafts.map((draft) => (
                  <DraftRow key={draft.id} draft={draft} depth={0} {...props} />
                ))}
              </div>
            )
          })}
        {orphans.map((draft) => (
          <DraftRow key={draft.id} draft={draft} depth={0} {...props} />
        ))}
        {(props.archivedDrafts.length > 0 ||
          props.projects.some((project) => project.archivedAt) ||
          props.directories.some((directory) => directory.archivedAt)) && (
          <details className="mt-2 border-t pt-2">
            <summary className="cursor-pointer px-2 py-1 text-xs text-muted-foreground">
              已归档
            </summary>
            {props.projects
              .filter((project) => project.archivedAt)
              .map((project) => (
                <Button
                  key={project.id}
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  onClick={() => setEditing({ kind: "project", item: project })}
                >
                  项目 · {project.name}
                </Button>
              ))}
            {props.directories
              .filter((directory) => directory.archivedAt)
              .map((directory) => (
                <Button
                  key={directory.id}
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  onClick={() =>
                    setEditing({ kind: "directory", item: directory })
                  }
                >
                  目录 · {directory.name}
                </Button>
              ))}
            {archived.map((draft) => (
              <DraftRow key={draft.id} draft={draft} depth={0} {...props} />
            ))}
          </details>
        )}
      </div>
    </nav>
  )
})

function DraftRow(
  props: SidebarProps & {
    draft: V2Draft
    depth: number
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
    (directory) => directory.projectId === draft.projectId && !directory.archivedAt
  )
  const parentArchived =
    props.archivedDrafts.some((item) => item.id === draft.id) &&
    !draft.archivedAt
  const isArchived = Boolean(draft.archivedAt) || parentArchived

  return (
    <div>
      <div
        className="group flex items-center gap-1 py-0.5 pr-1"
        style={{ paddingLeft: 6 + props.depth * 10 }}
      >
        <button
          type="button"
          aria-current={props.draftId === draft.id ? "page" : undefined}
          onClick={() => props.onSelectDraft(draft.id)}
          className={cn(
            "flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-[13px] transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
            props.draftId === draft.id
              ? "bg-card font-medium text-foreground shadow-[0_1px_2px_rgb(15_23_42/0.04)] ring-1 ring-border/80"
              : "font-normal text-muted-foreground hover:bg-muted/60 hover:text-foreground"
          )}
        >
          <KindIcon
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0",
              props.draftId === draft.id
                ? "text-primary"
                : "text-muted-foreground/80"
            )}
          />
          <span
            className={cn("truncate", draft.archivedAt && "line-through")}
          >
            {draft.title}
          </span>
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-open:opacity-100"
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
              onClick={() => {
                setTitle(draft.title)
                setRenaming(true)
              }}
            >
              改名
            </DropdownMenuItem>
            {projectDirs.length > 1 && (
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
              <DropdownMenuItem disabled>
                所属项目或目录已归档
              </DropdownMenuItem>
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
      <Dialog open={renaming} onOpenChange={(open) => !open && !saving && setRenaming(false)}>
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
      <Dialog open={deleting} onOpenChange={(open) => !open && !saving && setDeleting(false)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>永久删除草稿</DialogTitle>
          </DialogHeader>
          <p className="text-sm leading-relaxed text-muted-foreground">
            确定永久删除「{draft.title}」？该草稿的所有版本与讨论将被彻底清除，无法恢复。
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
