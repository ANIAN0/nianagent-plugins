"use client";

import { openPlugin } from "@/workbench/plugin-client";
import { Component, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronRight,
  ChevronsUpDown,
  Code2,
  Copy,
  Eye,
  FileText,
  Folder,
  History,
  Layers,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { Alert, AlertDescription } from "@/ui/alert";
import { Button } from "@/ui/button";
import { DirectoryPicker } from "@/workbench/directory-picker";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "@/ui/empty";
import { Input } from "@/ui/input";
import { notifyToast } from "@/workbench/plugin-client";
import { Separator } from "@/ui/separator";
import { Skeleton } from "@/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";
import { MarkdownEditor, MarkdownPreview } from "@/workbench/plugin-markdown";
import { AgentsComposeDialog, type AgentsComposeHandle } from "./agents-compose-dialog";
import { AgentsLibraryPanel } from "./agents-library-panel";
import { McpPanel, type McpPanelHandle } from "./mcp-panel";
import { ProjectMetadataDialog } from "./metadata-dialog";
import {
  ProjectDialog,
  ProjectLayout,
  useConfirmation,
  useDraftProtection,
} from "./panel-controls";
import { PreviewDialog } from "./preview-dialog";
import { useProjectData } from "./use-project-data";
import { invoke, type AgentsBindingStatus } from "./service";
import { SkillsPanel, type SkillsPanelHandle } from "./skills-dialog";
import { useProjectChange } from "./use-project-change";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

type DetailTab = "skills" | "mcp" | "agents";

const BINDING_STATUS_META: Record<AgentsBindingStatus, { label: string; dotClass: string }> = {
  synced: { label: "已同步", dotClass: "bg-emerald-500" },
  outdated: { label: "上游有更新", dotClass: "bg-amber-500" },
  drifted: { label: "本地已偏离", dotClass: "bg-orange-500" },
  unbound: { label: "未绑定", dotClass: "bg-muted-foreground/60" },
  missing: { label: "缺失", dotClass: "bg-muted-foreground/40" },
  unavailable: { label: "不可访问", dotClass: "bg-destructive" },
};

class MarkdownRenderBoundary extends Component<
  { content: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidUpdate(prevProps: { content: string }) {
    if (this.state.failed && prevProps.content !== this.props.content) {
      this.setState({ failed: false });
    }
  }
  render() {
    if (this.state.failed) {
      return (
        <pre className="overflow-x-auto p-4 font-mono text-xs leading-5 break-words whitespace-pre-wrap text-foreground">
          {this.props.content}
        </pre>
      );
    }
    return this.props.children;
  }
}

function AgentsMarkdown({ content }: { content: string }) {
  const text = typeof content === "string" ? content : "";
  if (!text.trim()) {
    return <p className="p-4 text-xs text-muted-foreground">文件为空</p>;
  }
  return (
    <MarkdownRenderBoundary content={text}>
      <div className="min-w-0 p-4 text-sm wrap-anywhere select-text [&_pre]:overflow-x-auto [&_table]:block [&_table]:overflow-x-auto">
        <MarkdownPreview text={text} />
      </div>
    </MarkdownRenderBoundary>
  );
}

export default function Page({ desktop }: { desktop: boolean }) {
  const {
    projects,
    projectId,
    selected,
    select,
    registered,
    loading,
    inspecting,
    detail,
    detailError,
    draft,
    setDraft,
    version,
    setVersion,
    setDetailError,
    listError,
  } = useProjectData();
  const [activeTab, setActiveTab] = useState<DetailTab>("skills");
  const [rootView, setRootView] = useState<"projects" | "library">(() =>
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("view") === "library"
      ? "library"
      : "projects",
  );
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(false);
  const [agentsView, setAgentsView] = useState<"preview" | "source">("preview");
  const [relocating, setRelocating] = useState<{ id: string; path: string }>();
  const [addDirOpen, setAddDirOpen] = useState(false);
  const [metadataOpen, setMetadataOpen] = useState(false);
  const [directoryError, setDirectoryError] = useState("");
  const [typingPath, setTypingPath] = useState(false);
  const skillsPanelRef = useRef<SkillsPanelHandle>(null);
  const mcpPanelRef = useRef<McpPanelHandle>(null);
  const agentsComposeRef = useRef<AgentsComposeHandle>(null);

  const stale = Boolean(listError || detailError || !selected?.available);
  const projectListError = listError;
  const dirty = editing && draft !== detail?.agents.content;
  useDraftProtection(dirty || (addDirOpen && typingPath));
  const { confirm, dialog } = useConfirmation();

  const {
    preview,
    pending: changing,
    lastResult,
    setLastResult,
    hasReceipt,
    run,
    buildPreview,
    prepare,
    recover,
    apply,
    closePreview,
    repreview,
    reset: resetChange,
  } = useProjectChange({
    projectId,
    expectedRevision: detail?.revision,
    onApplied: () => {
      setEditing(false);
      setVersion((v) => v + 1);
    },
  });

  const pending = changing || inspecting || loading;
  async function discard() {
    return !dirty || (await confirm("放弃尚未保存的项目指令？"));
  }

  function selectProject(id: string) {
    select(id);
    setEditing(false);
    setAgentsView("preview");
    resetChange();
  }

  async function navigate(id: string) {
    if (!(await discard())) return;
    selectProject(id);
  }

  async function switchTab(next: string) {
    if (next === activeTab || pending) return;
    if (activeTab === "agents" && !(await discard())) return;
    if (editing) {
      setEditing(false);
      setDraft(detail?.agents.content ?? "");
    }
    setActiveTab(next as DetailTab);
  }

  async function add() {
    if (!(await discard())) return;
    setRelocating(undefined);
    setDirectoryError("");
    setTypingPath(false);
    setAddDirOpen(true);
  }

  async function registerDirectory(path: string) {
    if (pending) return;
    await run(async () => {
      setDirectoryError("");
      try {
        const res = relocating
          ? await invoke<{ path: string }>("relocateProject", {
              projectId: relocating.id,
              newPath: path,
              expectedOldPath: relocating.path,
            })
          : await invoke<{ path: string }>("addDirectory", { path });
        selectProject(await registered(res.path));
        if (relocating) setVersion((v) => v + 1);
        setQuery("");
        setAddDirOpen(false);
      } catch (error) {
        setDirectoryError(message(error));
      }
    });
  }

  async function openLibraryView() {
    if (!(await discard())) return;
    selectProject("");
    setRootView("library");
  }

  function copyPath(path: string) {
    void navigator.clipboard?.writeText(path).then(
      () => notifyToast("已复制项目路径", { tone: "success" }),
      () => notifyToast("复制失败", { tone: "error" }),
    );
  }

  const visible = projects.filter((p) =>
    [p.name, p.path, p.metadata?.label ?? "", ...(p.metadata?.tags ?? [])]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const binding = detail?.agents.binding;
  const bindingMeta = binding ? BINDING_STATUS_META[binding.status] : undefined;
  const skillAttention =
    detail?.skills.error ||
    detail?.skills.items.some(
      (item) =>
        item.state === "broken" || item.state === "missingManifest" || item.state === "unreadable",
    );
  const agentsAttention =
    binding?.status === "outdated" ||
    binding?.status === "drifted" ||
    binding?.status === "unavailable";
  const agentsLineCount = detail?.agents.content ? detail.agents.content.split(/\r?\n/).length : 0;

  return (
    <ProjectLayout>
      {dialog}

      {!selected ? (
        /* 顶层统一视图：项目目录 & AGENTS.md 模板库 */
        <Tabs
          value={rootView}
          onValueChange={(next) => setRootView(next as "projects" | "library")}
          className="flex flex-col gap-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <TabsList>
              <TabsTrigger value="projects" className="px-3 text-xs">
                项目目录
              </TabsTrigger>
              <TabsTrigger value="library" className="px-3 text-xs">
                AGENTS.md 模板库
              </TabsTrigger>
            </TabsList>

            {rootView === "projects" && (projects.length > 0 || query) && (
              <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
                <div className="relative min-w-0 flex-1 @sm:w-48 @sm:flex-none @sm:transition-[width] @sm:duration-150 @sm:focus-within:w-60">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    aria-label="搜索项目"
                    placeholder="搜索项目或标签"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    className="h-8 pl-8 text-xs focus-visible:ring-inset"
                  />
                </div>
                <Button className="h-8 text-xs" onClick={add} disabled={pending}>
                  <Plus data-icon="inline-start" />
                  添加目录
                </Button>
              </div>
            )}
          </div>

          <TabsContent value="projects" className="m-0 flex flex-col gap-3">
            {projectListError && (
              <Alert className="border-destructive/50 text-destructive">
                <AlertDescription className="flex items-center justify-between gap-2 text-destructive">
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{projectListError}</span>
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={pending}
                    onClick={() => setVersion((v) => v + 1)}
                  >
                    重试
                  </Button>
                </AlertDescription>
              </Alert>
            )}

            {loading ? (
              <div className="flex flex-col gap-2">
                <Skeleton aria-label="正在读取项目" className="h-14 w-full rounded-xl" />
                <Skeleton className="h-14 w-full rounded-xl" />
              </div>
            ) : !listError && !projects.length && !query ? (
              <Empty className="rounded-xl border bg-card py-12">
                <EmptyHeader>
                  <EmptyTitle>尚未登记项目</EmptyTitle>
                </EmptyHeader>
                <EmptyContent>
                  <Button className="h-8 text-xs" onClick={add} disabled={pending}>
                    <Plus data-icon="inline-start" />
                    添加项目目录
                  </Button>
                </EmptyContent>
              </Empty>
            ) : !visible.length && query ? (
              <Empty className="rounded-xl border bg-card py-10">
                <EmptyHeader>
                  <EmptyTitle>无匹配项目</EmptyTitle>
                </EmptyHeader>
                <EmptyContent>
                  <Button variant="outline" className="h-8 text-xs" onClick={() => setQuery("")}>
                    清除搜索
                  </Button>
                </EmptyContent>
              </Empty>
            ) : (
              <ul className="divide-y overflow-hidden rounded-xl border bg-card">
                {visible.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => void navigate(p.id)}
                      className="group flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/40"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted/40 text-muted-foreground transition-colors group-hover:text-foreground">
                          <Folder className="size-4" />
                        </span>
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[13px] font-medium text-foreground">
                              {p.metadata?.label || p.name}
                            </span>
                            {p.metadata?.label && p.metadata.label !== p.name && (
                              <span className="truncate text-[11px] text-muted-foreground">
                                ({p.name})
                              </span>
                            )}
                            {p.metadata?.tags?.map((tag) => (
                              <span
                                key={tag}
                                className="inline-flex shrink-0 items-center rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                              >
                                {tag}
                              </span>
                            ))}
                            {!p.available && (
                              <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400">
                                <AlertTriangle className="size-3" />
                                目录不可用
                              </span>
                            )}
                          </div>
                          <span
                            title={p.path}
                            className="truncate font-mono text-[11px] text-muted-foreground"
                          >
                            {p.path}
                          </span>
                        </div>
                      </div>
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground/50 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </TabsContent>

          <TabsContent value="library" className="m-0">
            <AgentsLibraryPanel
              onSelectProject={(id) => {
                setRootView("projects");
                void navigate(id);
              }}
              onOpenProjects={() => setRootView("projects")}
              onLibraryChanged={() => setVersion((v) => v + 1)}
            />
          </TabsContent>
        </Tabs>
      ) : (
        /* 项目详情视图：项目上下文卡片头 + 聚焦标签页 */
        <div className="flex flex-col gap-4">
          <header className="flex items-center justify-between gap-2 rounded-xl border bg-card px-2 py-3 @sm:gap-3 @sm:px-4">
            <div className="flex min-w-0 flex-1 items-center gap-2 @sm:gap-3">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="返回项目列表"
                title="返回项目列表"
                disabled={pending}
                className="shrink-0 text-muted-foreground hover:text-foreground"
                onClick={() => void navigate("")}
              >
                <ArrowLeft />
              </Button>

              <Separator
                orientation="vertical"
                className="hidden h-6 shrink-0 data-vertical:self-center @sm:block"
              />

              <div className="flex min-w-0 flex-1 items-center gap-3">
                <span className="hidden size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/40 text-muted-foreground @sm:flex">
                  <Folder className="size-4" />
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                    {projects.length > 1 ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              variant="ghost"
                              disabled={pending}
                              title={selected.name}
                              className="-ml-1.5 h-6 max-w-full min-w-0 justify-start gap-1 rounded-md px-1.5 text-sm font-semibold text-foreground"
                            >
                              <span className="truncate">{selected.name}</span>
                              <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
                            </Button>
                          }
                        />
                        <DropdownMenuContent align="start" className="max-w-72">
                          <DropdownMenuGroup>
                            {projects.map((p) => (
                              <DropdownMenuItem
                                key={p.id}
                                onClick={() => {
                                  if (p.id !== projectId) void navigate(p.id);
                                }}
                              >
                                <Check
                                  className={
                                    p.id === projectId
                                      ? "size-3.5 shrink-0 opacity-100"
                                      : "size-3.5 shrink-0 opacity-0"
                                  }
                                />
                                <span className="truncate" title={p.path}>
                                  {p.name}
                                </span>
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : (
                      <h2
                        title={selected.name}
                        className="truncate text-sm leading-6 font-semibold text-foreground"
                      >
                        {selected.name}
                      </h2>
                    )}
                    {!selected.available && (
                      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
                        <AlertTriangle className="size-3.5" />
                        目录不可用
                      </span>
                    )}
                  </div>
                  <p
                    title={selected.path}
                    className="truncate font-mono text-xs leading-4 text-muted-foreground"
                  >
                    {selected.path}
                  </p>
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                variant="outline"
                className="size-8 p-0 text-xs @sm:w-auto @sm:px-2.5"
                aria-label="刷新"
                title="刷新"
                disabled={pending}
                onClick={async () => {
                  if (await discard()) {
                    setEditing(false);
                    setVersion((v) => v + 1);
                  }
                }}
              >
                <RefreshCw data-icon="inline-start" />
                <span className="hidden @sm:inline">刷新</span>
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="outline"
                      size="icon"
                      aria-label="更多项目操作"
                      disabled={pending}
                    >
                      <MoreHorizontal />
                    </Button>
                  }
                />
                <DropdownMenuContent align="end">
                  <DropdownMenuGroup>
                    <DropdownMenuItem onClick={() => copyPath(selected.path)}>
                      <Copy />
                      复制项目路径
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setMetadataOpen(true)}>
                      <Tag />
                      编辑标签与元数据
                    </DropdownMenuItem>
                    {!selected.available && selected.sources.includes("custom") && (
                      <DropdownMenuItem
                        disabled={pending}
                        onClick={() => {
                          setRelocating({ id: selected.id, path: selected.path });
                          setDirectoryError("");
                          setTypingPath(false);
                          setAddDirOpen(true);
                        }}
                      >
                        <Folder />
                        重新关联目录
                      </DropdownMenuItem>
                    )}
                    {hasReceipt && (
                      <DropdownMenuItem disabled={editing || stale} onClick={() => void recover()}>
                        <History />
                        查看最近操作回执
                      </DropdownMenuItem>
                    )}
                    {selected.sources.includes("custom") && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={async () => {
                            if (
                              (await discard()) &&
                              (await confirm(
                                selected.sources.includes("workspace")
                                  ? "取消手动登记后，此项目仍会显示在工作区中。继续吗？"
                                  : "取消手动登记？项目目录和文件将保留。",
                              ))
                            ) {
                              void run(async () => {
                                await invoke("unregister", { projectId });
                                selectProject("");
                                setVersion((v) => v + 1);
                              });
                            }
                          }}
                        >
                          <Trash2 />
                          取消登记
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </header>

          {lastResult && (
            <Alert>
              <AlertDescription className="flex items-start justify-between gap-2 text-xs">
                <span className="min-w-0 flex-1 break-all whitespace-pre-wrap">{lastResult}</span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="关闭结果提示"
                  className="shrink-0"
                  onClick={() => setLastResult("")}
                >
                  <X />
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {pending && (
            <span role="status" className="text-xs text-muted-foreground">
              {changing ? "正在处理…" : "正在刷新项目…"}
            </span>
          )}
          {(detailError || listError) && (
            <Alert className="border-destructive/50 text-destructive">
              <AlertDescription className="flex items-center justify-between gap-2 text-xs text-destructive">
                <span className="min-w-0 flex-1">
                  {detail && "当前为上次读取的内容，已暂停修改。"}
                  {detailError || listError}
                </span>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={pending}
                  onClick={() => {
                    setDetailError("");
                    setVersion((v) => v + 1);
                  }}
                >
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {!detail ? (
            !detailError && (
              <Skeleton aria-label="正在读取项目配置" className="h-56 w-full rounded-xl" />
            )
          ) : (
            <Tabs
              value={activeTab}
              onValueChange={(next) => void switchTab(next)}
              className="gap-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <TabsList className="max-w-full overflow-x-auto">
                  <TabsTrigger value="skills">
                    <span>Skills</span>
                    {skillAttention && (
                      <span
                        aria-label="存在异常 Skill"
                        className="size-1.5 shrink-0 rounded-full bg-amber-500"
                      />
                    )}
                  </TabsTrigger>
                  <TabsTrigger value="mcp">
                    <span>MCP</span>
                    {detail.mcp.error && (
                      <span
                        aria-label="MCP 配置异常"
                        className="size-1.5 shrink-0 rounded-full bg-destructive"
                      />
                    )}
                  </TabsTrigger>
                  <TabsTrigger value="agents">
                    <span>AGENTS.md</span>
                    {agentsAttention && bindingMeta && (
                      <span
                        aria-label={bindingMeta.label}
                        title={bindingMeta.label}
                        className={`size-1.5 shrink-0 rounded-full ${bindingMeta.dotClass}`}
                      />
                    )}
                  </TabsTrigger>
                </TabsList>

                {activeTab === "skills" && (
                  <Button
                    className="h-8 text-xs"
                    disabled={stale || pending || editing}
                    onClick={() => skillsPanelRef.current?.openAdd()}
                  >
                    <Plus data-icon="inline-start" />
                    添加 Skill
                  </Button>
                )}

                {activeTab === "mcp" && (
                  <Button
                    className="h-8 text-xs"
                    disabled={!desktop || stale || pending || editing}
                    onClick={() => mcpPanelRef.current?.openAdd()}
                  >
                    <Plus data-icon="inline-start" />
                    添加服务
                  </Button>
                )}

                {activeTab === "agents" && !detail.agents.error && (
                  <div className="flex shrink-0 items-center gap-1.5">
                    {editing ? (
                      <>
                        <Button
                          variant="outline"
                          className="h-8 text-xs"
                          disabled={stale || pending}
                          onClick={async () => {
                            if (await discard()) {
                              setEditing(false);
                              setDraft(detail.agents.content);
                            }
                          }}
                        >
                          取消
                        </Button>
                        <Button
                          className="h-8 text-xs"
                          disabled={stale || pending || !dirty}
                          onClick={() =>
                            void prepare({
                              kind: "agents.edit",
                              content: draft,
                            })
                          }
                        >
                          预览修改
                        </Button>
                      </>
                    ) : (
                      <>
                        {(binding?.status === "drifted" || binding?.status === "outdated") && (
                          <Button
                            className="h-8 text-xs"
                            disabled={stale || pending}
                            onClick={() =>
                              binding.status === "drifted"
                                ? agentsComposeRef.current?.open({ startWithMerge: true })
                                : void prepare({ kind: "agents.sync" })
                            }
                          >
                            <RefreshCw data-icon="inline-start" />
                            {binding.status === "drifted" ? "手工合并" : "同步更新"}
                          </Button>
                        )}

                        <Button
                          variant={
                            binding?.status === "drifted" ||
                            binding?.status === "outdated" ||
                            detail.agents.exists
                              ? "outline"
                              : "default"
                          }
                          className="h-8 text-xs"
                          disabled={stale || pending}
                          onClick={() => setEditing(true)}
                        >
                          <Pencil data-icon="inline-start" />
                          {detail.agents.exists ? "编辑" : "创建"}
                        </Button>

                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                variant="outline"
                                size="icon"
                                aria-label="更多 AGENTS.md 操作"
                                disabled={stale || pending}
                              >
                                <MoreHorizontal />
                              </Button>
                            }
                          />
                          <DropdownMenuContent align="end">
                            <DropdownMenuGroup>
                              <DropdownMenuItem onClick={() => agentsComposeRef.current?.open()}>
                                <Layers />
                                选用模板 / 片段
                              </DropdownMenuItem>
                              {binding?.status === "synced" && (
                                <DropdownMenuItem
                                  onClick={() => void prepare({ kind: "agents.sync" })}
                                >
                                  <RefreshCw />
                                  重新同步
                                </DropdownMenuItem>
                              )}
                              <DropdownMenuSeparator />
                              <DropdownMenuItem onClick={() => void openLibraryView()}>
                                <Layers />
                                管理模板与片段库
                              </DropdownMenuItem>
                            </DropdownMenuGroup>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </>
                    )}
                  </div>
                )}
              </div>

              <TabsContent value="skills">
                <div className="flex flex-col gap-3">
                  <SkillsPanel
                    ref={skillsPanelRef}
                    key={`skills-${projectId}`}
                    projectId={projectId}
                    pending={pending || stale}
                    run={run}
                    buildPreview={buildPreview}
                    disabled={stale || editing}
                    data={detail.skills}
                    openPlugin={openPlugin}
                  />
                </div>
              </TabsContent>

              <TabsContent value="mcp">
                <div className="flex flex-col gap-3">
                  <McpPanel
                    ref={mcpPanelRef}
                    key={`mcp-${projectId}-${detail.revision}-${version}`}
                    desktop={desktop}
                    previewing={!!preview}
                    projectId={projectId}
                    data={detail.mcp}
                    disabled={stale || pending || editing}
                    prepare={prepare}
                  />
                </div>
              </TabsContent>

              <TabsContent value="agents">
                <div className="flex flex-col gap-3">
                  {detail.agents.libraryError && (
                    <Alert>
                      <AlertDescription className="text-xs">
                        {detail.agents.libraryError}
                      </AlertDescription>
                    </Alert>
                  )}

                  {detail.agents.error ? (
                    <Alert className="border-destructive/50 text-destructive">
                      <AlertDescription className="text-destructive">
                        {detail.agents.error}
                      </AlertDescription>
                    </Alert>
                  ) : editing ? (
                    <MarkdownEditor
                      disabled={pending || stale}
                      ariaLabel="项目指令"
                      value={draft}
                      onChange={setDraft}
                    />
                  ) : !detail.agents.exists ? (
                    <Empty className="rounded-xl border bg-card py-12">
                      <EmptyHeader>
                        <EmptyTitle>项目尚无 AGENTS.md</EmptyTitle>
                      </EmptyHeader>
                      <EmptyContent>
                        <div className="flex flex-wrap items-center justify-center gap-2">
                          <Button
                            className="h-8 text-xs"
                            disabled={stale || pending}
                            onClick={() => agentsComposeRef.current?.open()}
                          >
                            <Layers data-icon="inline-start" />
                            选用模板 / 片段
                          </Button>
                          <Button
                            variant="outline"
                            className="h-8 text-xs"
                            disabled={stale || pending}
                            onClick={() => setEditing(true)}
                          >
                            创建空白文件
                          </Button>
                        </div>
                      </EmptyContent>
                    </Empty>
                  ) : (
                    <div className="overflow-hidden rounded-xl border bg-card">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-4 py-2 text-xs">
                        <div className="flex min-w-0 flex-wrap items-center gap-2 text-muted-foreground">
                          <span className="inline-flex items-center gap-1.5 font-mono font-medium text-foreground">
                            <FileText className="size-3.5 text-muted-foreground" />
                            AGENTS.md
                          </span>
                          <span className="tabular-nums">{agentsLineCount} 行</span>
                          <span aria-hidden="true" className="text-border">
                            ·
                          </span>
                          {binding && bindingMeta ? (
                            <span className="inline-flex min-w-0 items-center gap-1.5">
                              <span
                                aria-hidden="true"
                                className={`size-1.5 shrink-0 rounded-full ${bindingMeta.dotClass}`}
                              />
                              <span className="text-foreground">{bindingMeta.label}</span>
                              {binding.templateName ? (
                                <span className="truncate">· {binding.templateName}</span>
                              ) : Array.isArray(binding.snippetIds) &&
                                binding.snippetIds.length > 0 ? (
                                <span>· {binding.snippetIds.length} 个片段</span>
                              ) : null}
                            </span>
                          ) : (
                            <span>独立文件</span>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() =>
                              setAgentsView((v) => (v === "preview" ? "source" : "preview"))
                            }
                          >
                            {agentsView === "preview" ? (
                              <>
                                <Code2 data-icon="inline-start" />
                                查看原文
                              </>
                            ) : (
                              <>
                                <Eye data-icon="inline-start" />
                                渲染预览
                              </>
                            )}
                          </Button>
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => {
                              void navigator.clipboard?.writeText(detail.agents.content).then(
                                () =>
                                  notifyToast("已复制 AGENTS.md", {
                                    tone: "success",
                                  }),
                                () => notifyToast("复制失败", { tone: "error" }),
                              );
                            }}
                          >
                            <Copy data-icon="inline-start" />
                            复制
                          </Button>
                        </div>
                      </div>

                      {agentsView === "preview" ? (
                        <AgentsMarkdown content={detail.agents.content} />
                      ) : (
                        <pre className="overflow-x-auto p-4 font-mono text-xs leading-5 break-words whitespace-pre-wrap text-foreground">
                          {detail.agents.content || "文件为空"}
                        </pre>
                      )}
                    </div>
                  )}

                  <AgentsComposeDialog
                    ref={agentsComposeRef}
                    key={`agents-${projectId}-${version}`}
                    previewing={!!preview}
                    projectId={projectId}
                    pending={pending || stale}
                    run={run}
                    buildPreview={buildPreview}
                    original={detail.agents.content}
                    onOpenLibrary={() => void openLibraryView()}
                  />
                </div>
              </TabsContent>
            </Tabs>
          )}
        </div>
      )}

      <PreviewDialog
        key={preview?.previewId ?? "closed"}
        projectId={projectId}
        projectName={selected?.name ?? ""}
        preview={preview}
        pending={pending}
        onClose={() => {
          closePreview();
          if (
            preview?.progress &&
            preview.reveal &&
            !editing &&
            (!preview.expired || preview.written?.length)
          )
            setVersion((v) => v + 1);
        }}
        onApply={apply}
        onRepreview={repreview}
      />

      <ProjectMetadataDialog
        key={JSON.stringify([metadataOpen, selected?.id, selected?.available])}
        open={metadataOpen}
        project={selected}
        onOpenChange={setMetadataOpen}
        onSaved={() => setVersion((v) => v + 1)}
      />

      <ProjectDialog
        open={addDirOpen}
        onOpenChange={(open) => {
          if (!open && !pending) setAddDirOpen(false);
        }}
        title={relocating ? "重新关联项目目录" : "添加项目目录"}
      >
        {addDirOpen && (
          <DirectoryPicker
            confirmLabel={relocating ? "重新关联" : "添加项目目录"}
            pending={pending}
            onEdit={(typing) => {
              setTypingPath(typing);
              setDirectoryError("");
            }}
            onSelect={registerDirectory}
            onCancel={() => setAddDirOpen(false)}
            submitError={directoryError}
          />
        )}
      </ProjectDialog>
    </ProjectLayout>
  );
}
