"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import {
  ArrowDownWideNarrow,
  ArrowUpWideNarrow,
  ChevronRight,
  ChevronsUpDown,
  Ellipsis,
  FileCode,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Images,
  Layers,
  LayoutGrid,
  Library,
  List,
  Menu,
  RefreshCw,
  Search,
  Sparkles,
} from "lucide-react"
import { WorkbenchShell } from "@/ui/workbench-shell"
import { Button } from "@/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/ui/dialog"
import { Input } from "@/ui/input"
import { watchPlugin } from "@/workbench/plugin-client"
import {
  bindCreatorProject,
  listCreatorProjects,
  endpoint,
  message,
  request,
} from "./client"
import { useIncoming } from "@/workbench/transfer-actions"
import { Manage, Rules, SelectRoot, Task } from "./forms"
import { Picture, Preview } from "./preview"
import {
  child,
  leaf,
  parent,
  within,
  type CreatorProjects,
  type Root,
  type Tree,
} from "./model"

type Panel = "space" | "rules" | "manage" | "task" | "preview" | "navigation"
type Library = "resources" | "templates" | ""

function sameRoot(a: Root | null, b: Root | null) {
  return (
    a?.rootId === b?.rootId &&
    a?.path === b?.path &&
    a?.name === b?.name &&
    a?.identity === b?.identity &&
    a?.projectId === b?.projectId
  )
}

export function Creator() {
  const [projects, setProjects] = useState<CreatorProjects>()
  const [binding, setBinding] = useState(false)
  const [bindingError, setBindingError] = useState("")
  const projectSeq = useRef<symbol | null>(null)
  const projectChanges = useRef<BroadcastChannel | null>(null)
  const refreshProjects = useCallback(async () => {
    const ticket = Symbol()
    projectSeq.current = ticket
    const result = await listCreatorProjects().catch((e) => ({
      available: false,
      items: [],
      error: message(e),
    }))
    if (ticket === projectSeq.current) setProjects(result)
  }, [])
  const [root, setRoot] = useState<Root | null>(null)
  const [tree, setTree] = useState<Tree>()
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(true)
  const [dir, setDir] = useState("")
  const [library, setLibrary] = useState<Library>("")
  const [query, setQuery] = useState("")
  const [list, setList] = useState(false)
  const [ascending, setAscending] = useState(false)
  const [collapsed, setCollapsed] = useState<string[]>([])
  const [panel, setPanel] = useState<{ name: Panel; path: string }>()
  const dialog = useRef<HTMLDivElement>(null)
  const [retry, setRetry] = useState(0)
  const seq = useRef<symbol | null>(null)
  const activeRoot = useRef("")
  const search = useRef<HTMLInputElement>(null)
  const incoming = useIncoming()
  const view = useRef<HTMLElement>(null)
  const load = useCallback(async (quiet = true) => {
    const ticket = Symbol()
    seq.current = ticket
    try {
      const space = await request<Root | null>("root")
      if (ticket !== seq.current) return
      if (quiet && activeRoot.current && activeRoot.current !== space?.rootId) {
        setTree(undefined)
        setError("另一个窗口切换了创作空间，请关闭弹窗后点击重试。")
        return
      }
      if (activeRoot.current !== space?.rootId) {
        setBindingError("")
        setDir("")
        setQuery("")
        setLibrary("")
        setCollapsed([])
        setPanel(undefined)
        activeRoot.current = space?.rootId || ""
      }
      setRoot((old) => (sameRoot(old, space) ? old : space))
      if (!space) {
        setTree(undefined)
        setError("")
        return
      }
      const data = await request<Tree>("tree", space)
      if (ticket !== seq.current) return
      setTree((old) => ({
        ...data,
        root: old && sameRoot(old.root, space) ? old.root : space,
      }))
      setDir((old) => (data.folders.includes(old) ? old : ""))
      setError("")
    } catch (e) {
      if (ticket === seq.current) {
        setError(message(e))
        if ([403, 404, 409].includes((e as { status?: number }).status ?? 0))
          setTree(undefined)
      }
    } finally {
      if (ticket === seq.current) setLoading(false)
    }
  }, [])
  function refresh() {
    setLoading(true)
    setRetry((v) => v + 1)
    void refreshProjects()
    void load(false)
  }
  useEffect(() => {
    // Skip the initial requests if this mount is immediately disposed.
    let disposed = false
    queueMicrotask(() => {
      if (!disposed) {
        void load()
        void refreshProjects()
      }
    })
    // Bindings live outside the watched artwork directory. Re-read on peer writes.
    const channel =
      typeof BroadcastChannel === "function"
        ? new BroadcastChannel("creator.project")
        : null
    projectChanges.current = channel
    if (channel)
      channel.onmessage = () => {
        void load()
      }
    window.addEventListener("focus", refreshProjects)
    function key(e: KeyboardEvent) {
      if (
        e.key === "/" &&
        !document.querySelector('[role="dialog"]') &&
        document.activeElement !== search.current
      ) {
        e.preventDefault()
        search.current?.focus()
      }
    }
    window.addEventListener("keydown", key)
    return () => {
      disposed = true
      channel?.close()
      projectChanges.current = null
      seq.current = null
      projectSeq.current = null
      window.removeEventListener("focus", refreshProjects)
      window.removeEventListener("keydown", key)
    }
  }, [load, refreshProjects])
  const rootId = root?.rootId
  useEffect(() => {
    if (!rootId) return
    let fallback: (() => void) | undefined
    const refresh = () => {
      if (!document.hidden) void load()
    }
    const source = new EventSource(endpoint("events", { rootId }, ""))
    source.onmessage = refresh
    source.onerror = () => {
      source.close()
      window.removeEventListener("focus", refresh)
      fallback = watchPlugin(refresh)
    }
    window.addEventListener("focus", refresh)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      source.close()
      fallback?.()
      window.removeEventListener("focus", refresh)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [rootId, load])
  const space = tree && root?.rootId === tree.root.rootId ? tree : undefined
  const invalid =
    root?.projectId &&
    projects?.available &&
    !projects.items.some(
      (item) => item.projectId === root.projectId && item.available
    )

  async function updateProject(projectId: string) {
    if (!root || binding) return
    setBinding(true)
    setBindingError("")
    try {
      const updated = await bindCreatorProject(root, projectId || null)
      projectChanges.current?.postMessage("changed")
      if (activeRoot.current === updated.rootId) await load()
    } catch (e) {
      setBindingError(message(e))
      void refreshProjects()
      await load()
    } finally {
      setBinding(false)
    }
  }
  function show(name: Panel, path = dir) {
    setPanel({ name, path })
  }
  function navigate(path: string, lib: Library = "") {
    setDir(path)
    setLibrary(lib)
    setPanel(undefined)
    setQuery("")
    setCollapsed((old) => old.filter((p) => !within(path, p)))
    view.current?.scrollTo(0, 0)
  }
  const close = () => setPanel(undefined)
  function dismiss() {
    if (dialog.current?.querySelector('[aria-busy="true"]')) return
    if (
      dialog.current?.querySelector('[data-dirty="true"]') &&
      !window.confirm("保留本页草稿并关闭？")
    )
      return
    close()
  }
  const title = library
    ? (dir ? leaf(dir) + " · " : "公共") +
      (library === "resources" ? "资源" : "模板")
    : leaf(dir) || "全部作品"
  const match = (path: string) =>
    path.toLowerCase().includes(query.trim().toLowerCase())
  const visible =
    space?.posts
      .filter((p) => within(p.path, dir) && match(p.path))
      .sort((a, b) => (ascending ? 1 : -1) * (a.modified - b.modified)) || []
  const files =
    space?.resources.filter(
      (p) => within(p, child(dir, library)) && match(p)
    ) || []
  const selected = space?.posts.find((p) => p.path === panel?.path)
  const branches = new Map<string, string[]>()
  const counts = new Map<string, number>()
  for (const path of space?.folders || []) {
    if (!path) continue
    const key = parent(path)
    if (!branches.has(key)) branches.set(key, [])
    branches.get(key)!.push(path)
  }
  for (const post of space?.posts || []) {
    let path = parent(post.path)
    while (path) {
      counts.set(path, (counts.get(path) || 0) + 1)
      path = parent(path)
    }
  }
  function branch(path: string): React.ReactNode {
    const open = !collapsed.includes(path)
    return (
      <div key={path}>
        <div className="flex items-center gap-0.5">
          {branches.has(path) && (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-expanded={open}
              aria-label={open ? "折叠" : "展开"}
              onClick={() =>
                setCollapsed((prev) =>
                  open ? [...prev, path] : prev.filter((p) => p !== path)
                )
              }
            >
              <ChevronRight className={open ? "rotate-90" : ""} />
            </Button>
          )}
          <button
            className="creator-nav"
            aria-current={dir === path}
            title={path}
            onClick={() => navigate(path)}
          >
            <Folder />
            <span>{leaf(path)}</span>
            <small>{counts.get(path) || 0}</small>
          </button>
        </div>
        {open && branches.has(path) && (
          <div className="ml-2 border-l border-border pl-1">
            {branches.get(path)!.map(branch)}
          </div>
        )}
      </div>
    )
  }
  const side = (
    <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-auto text-sm">
      <Button
        variant="outline"
        className="my-2 min-h-10 justify-start"
        onClick={() => show("space")}
        title={root?.path}
      >
        <HardDrive />
        <span className="flex-1 truncate text-left">
          {root?.name || "选择创作空间"}
        </span>
        <ChevronsUpDown />
      </Button>
      {root && (
        <div className="mb-2 grid min-w-0 gap-1 text-xs text-muted-foreground">
          <select
            aria-label="关联项目"
            className="h-8 w-full min-w-0 rounded-md border border-input bg-background px-2"
            disabled={
              binding || !space || (!root.projectId && !projects?.items.length)
            }
            value={root.projectId ?? ""}
            onChange={(event) => void updateProject(event.target.value)}
          >
            <option value="">
              {!projects
                ? "正在读取项目…"
                : projects.available &&
                    !projects.items.length &&
                    !root.projectId
                  ? "暂无项目"
                  : "不关联项目"}
            </option>
            {root.projectId &&
              !projects?.items.some((p) => p.projectId === root.projectId) && (
                <option disabled value={root.projectId}>
                  {root.projectId}
                </option>
              )}
            {projects?.items.map((p) => (
              <option
                key={p.projectId}
                value={p.projectId}
                disabled={!p.available}
              >
                {p.name}
                {!p.available && "（不可用）"}
              </option>
            ))}
          </select>
          {projects && (!projects.available || invalid || bindingError) && (
            <div className="flex flex-wrap items-center gap-1">
              <span
                role="alert"
                className="min-w-0 flex-1 wrap-anywhere text-destructive"
              >
                {bindingError ||
                  (!projects.available
                    ? "项目名录读取失败：" + projects.error
                    : "关联项目已失效，可解除关联或重新选择。")}
              </span>
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setBindingError("")
                  void refreshProjects()
                  void load()
                }}
              >
                重试
              </Button>
            </div>
          )}
        </div>
      )}
      {space && (
        <>
          <button
            className="creator-nav"
            aria-current={!dir && !library}
            onClick={() => navigate("")}
          >
            <LayoutGrid />
            <span>全部作品</span>
            <small>{space.posts.length}</small>
          </button>
          <div className="mt-3 flex items-center justify-between px-2 text-xs text-muted-foreground">
            账号与系列
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="新建账号目录"
              title="新建账号目录"
              onClick={() => show("manage", "")}
            >
              <FolderPlus />
            </Button>
          </div>
          <div className="mb-4">{branches.get("")?.map(branch)}</div>
          <div className="mt-auto border-t border-border pt-2">
            <button
              className="creator-nav"
              aria-current={!dir && library === "templates"}
              onClick={() => navigate("", "templates")}
            >
              <Library />
              公共模板
            </button>
            <button
              className="creator-nav"
              aria-current={!dir && library === "resources"}
              onClick={() => navigate("", "resources")}
            >
              <Images />
              公共资源
            </button>
            <button className="creator-nav" onClick={() => show("rules", "")}>
              <FileText />
              全局 AGENTS.md
            </button>
          </div>
        </>
      )}
    </div>
  )
  async function open(path: string) {
    try {
      await request("open", root!, path, {})
    } catch (e) {
      setError(message(e))
    }
  }
  const reader = panel?.name === "preview"
  return (
    <WorkbenchShell
      compactHeader
      title="创作工作台"
      mastWidth="240px"
      sidebarBody={side}
      topbarLeft={
        <>
          <Button
            variant="ghost"
            size="icon"
            className="md:hidden"
            aria-label="目录"
            onClick={() => show("navigation")}
          >
            <Menu />
          </Button>
          <div className="relative min-w-0 flex-1 md:max-w-80">
            <Search className="absolute top-2 left-2 size-4 text-muted-foreground" />
            <Input
              className="pl-8"
              ref={search}
              type="search"
              placeholder={library ? "搜索文件" : "搜索作品  /"}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label="刷新"
            onClick={refresh}
          >
            <RefreshCw className={loading ? "animate-spin" : ""} />
          </Button>
        </>
      }
      topbarActions={
        <Button disabled={!space} onClick={() => show("task")}>
          <Sparkles />
          <span className={incoming ? "" : "max-sm:sr-only"}>
            {incoming ? "接收社媒素材" : "交给 Agent"}
          </span>
        </Button>
      }
    >
      <main
        ref={view}
        className="min-h-0 flex-1 overflow-auto p-4 text-sm lg:p-7"
      >
        {error && (
          <div
            role="alert"
            className="mb-4 flex flex-wrap items-center gap-2 text-destructive"
          >
            {error}
            <Button variant="outline" onClick={refresh}>
              重试
            </Button>
            <Button variant="outline" onClick={() => show("space")}>
              选择目录
            </Button>
          </div>
        )}
        {!space ? (
          <div className="creator-empty">
            <FolderOpen size={40} />
            {loading ? "正在读取创作空间…" : "选择包含账号和系列的本地文件夹"}
            {!loading && (
              <Button onClick={() => show("space")}>选择创作目录</Button>
            )}
          </div>
        ) : (
          <>
            {(dir || library) && (
              <div className="mb-3 flex flex-wrap items-center text-xs text-muted-foreground">
                {space.folders
                  .filter((p) => (library || p !== dir) && within(dir, p))
                  .map((p) => (
                    <button
                      className="flex max-w-full items-center gap-1 hover:text-primary"
                      key={p}
                      onClick={() => navigate(p)}
                    >
                      <span className="truncate">
                        {leaf(p) || space.root.name}
                      </span>
                      <ChevronRight size={14} />
                    </button>
                  ))}
              </div>
            )}
            <div className="mb-5 flex flex-wrap items-center gap-1.5">
              <h1 className="mr-auto max-w-full text-xl font-semibold wrap-anywhere">
                {title}
                <span className="ml-2 text-sm font-normal text-muted-foreground">
                  {library ? files.length + " 项" : visible.length + " 篇"}
                </span>
              </h1>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="在文件管理器中打开"
                title="在文件管理器中打开"
                onClick={() => void open(library ? child(dir, library) : dir)}
              >
                <FolderOpen />
              </Button>
              {!library && (
                <>
                  {dir &&
                    space.resources.some((p) =>
                      within(p, child(dir, "templates"))
                    ) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => navigate(dir, "templates")}
                      >
                        <Library />
                        模板
                      </Button>
                    )}
                  {dir &&
                    space.resources.some((p) =>
                      within(p, child(dir, "resources"))
                    ) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => navigate(dir, "resources")}
                      >
                        <Images />
                        资源
                      </Button>
                    )}
                  {dir && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => show("rules")}
                    >
                      <FileText />
                      AGENTS.md
                    </Button>
                  )}
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="管理目录"
                    title="管理目录"
                    onClick={() => show("manage")}
                  >
                    <Ellipsis />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setAscending(!ascending)}
                  >
                    {ascending ? (
                      <ArrowUpWideNarrow />
                    ) : (
                      <ArrowDownWideNarrow />
                    )}
                    {ascending ? "最早修改" : "最近修改"}
                  </Button>
                  <div className="flex rounded-lg bg-muted p-0.5">
                    <Button
                      size="icon-sm"
                      variant={list ? "ghost" : "outline"}
                      aria-label="网格"
                      aria-pressed={!list}
                      onClick={() => setList(false)}
                    >
                      <LayoutGrid />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant={list ? "outline" : "ghost"}
                      aria-label="列表"
                      aria-pressed={list}
                      onClick={() => setList(true)}
                    >
                      <List />
                    </Button>
                  </div>
                </>
              )}
            </div>
            {!!space.issues.length && (
              <p className="mb-4 wrap-anywhere text-status-warning">
                目录提示 · {space.issues.join("、")}
              </p>
            )}
            {!(library ? files : visible).length ? (
              <div className="creator-empty">
                <FolderOpen size={36} />
                {query ? (
                  <>
                    没有匹配项
                    <Button variant="outline" onClick={() => setQuery("")}>
                      清除搜索
                    </Button>
                  </>
                ) : library ? (
                  "此目录暂无文件"
                ) : (
                  <>
                    此目录还没有作品
                    <Button variant="outline" onClick={() => show("manage")}>
                      <FolderPlus />
                      新建目录
                    </Button>
                    <Button onClick={() => show("task")}>
                      <Sparkles />
                      准备创作任务
                    </Button>
                  </>
                )}
              </div>
            ) : library ? (
              files.map((file) => (
                <button
                  key={file}
                  className="flex w-full items-center gap-3 border-b border-border p-3 text-left hover:bg-muted"
                  title="打开所在文件夹"
                  onClick={() => void open(parent(file))}
                >
                  <FileText size={16} />
                  <span className="flex-1 wrap-anywhere">{file}</span>
                  <FolderOpen size={16} />
                </button>
              ))
            ) : (
              <div className={list ? "creator-list" : "creator-grid"}>
                {visible.map((p) => (
                  <button
                    key={p.path}
                    onClick={() => show("preview", p.path)}
                    className="creator-post"
                    title={p.path}
                  >
                    <div className="creator-cover">
                      {p.images.length ? (
                        <>
                          <Picture
                            cover
                            src={
                              endpoint(
                                "file",
                                space.root,
                                child(p.path, p.images[0])
                              ) +
                              "&v=" +
                              p.revision +
                              "-" +
                              retry
                            }
                            alt=""
                          />
                          <span>
                            <Layers size={13} />
                            {p.images.length}
                          </span>
                        </>
                      ) : p.html ? (
                        <FileCode size={34} />
                      ) : (
                        <FileText size={34} />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      {p.stale && (
                        <span className="text-xs text-status-warning">
                          发布图待核对
                        </span>
                      )}
                      <h2 className="mb-1 truncate font-semibold">
                        {leaf(p.path).replace(/^\d+-/, "")}
                      </h2>
                      <div className="flex gap-2 text-xs text-muted-foreground">
                        <span className="flex-1 truncate">
                          {leaf(parent(p.path)) || space.root.name}
                        </span>
                        <time>
                          {new Date(p.modified).toLocaleDateString("zh-CN", {
                            month: "short",
                            day: "numeric",
                          })}
                        </time>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </main>
      <Dialog
        open={!!panel}
        onOpenChange={(open) => {
          if (!open) dismiss()
        }}
      >
        <DialogContent
          ref={dialog}
          variant={reader ? "reader" : "default"}
          className={
            reader
              ? "h-[88dvh] max-w-6xl"
              : "max-h-[90dvh] overflow-auto sm:max-w-xl"
          }
        >
          {panel?.name === "navigation" && (
            <>
              <DialogTitle>创作空间</DialogTitle>
              {side}
            </>
          )}
          {panel?.name === "space" && (
            <SelectRoot
              root={root}
              done={() => {
                navigate("")
                setTree(undefined)
                refresh()
              }}
            />
          )}
          {space && panel?.name === "rules" && (
            <Rules tree={space} path={panel.path} done={close} />
          )}
          {space && panel?.name === "manage" && (
            <Manage
              tree={space}
              path={panel.path}
              done={(p) => {
                navigate(p)
                refresh()
              }}
            />
          )}
          {space && panel?.name === "task" && (
            <Task tree={space} path={panel.path} />
          )}
          {space && reader && selected && (
            <Preview
              root={space.root}
              post={selected}
              onExported={() => load()}
              onRules={() => show("rules", selected.path)}
              onTask={() => show("task", selected.path)}
              onManage={() => show("manage", selected.path)}
            />
          )}
          {!space &&
            panel &&
            ["task", "manage", "rules"].includes(panel.name) && (
              <DialogTitle>
                空间已失效，请关闭后重新选择。草稿已保留。
              </DialogTitle>
            )}
          {reader && !selected && (
            <DialogTitle className="p-6">作品已移走，请重新选择。</DialogTitle>
          )}
        </DialogContent>
      </Dialog>
    </WorkbenchShell>
  )
}
