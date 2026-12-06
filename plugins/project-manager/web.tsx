import { bindSdk, getSdk } from "./sdk-bridge";
import type { PluginWebSDK } from "@moon/plugin-sdk";
import "./scope.css";
import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronRight,
  ChevronsUpDown,
  Code2,
  Copy,
  ExternalLink,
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
  Trash2,
  X,
} from "lucide-react";
import { Alert, AlertDescription } from "./sdk-bridge";
import { Button } from "./sdk-bridge";
import { DialogFooter } from "./sdk-bridge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./sdk-bridge";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "./sdk-bridge";
import { Input } from "./sdk-bridge";
import { notifyToast } from "./sdk-bridge";
import { Separator } from "./sdk-bridge";
import { Skeleton } from "./sdk-bridge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./sdk-bridge";
import { MarkdownEditor } from "./sdk-bridge";
import type { PluginPageProps, PluginWebModule } from "@moon/plugin-sdk";
import { AgentsComposeDialog, type AgentsComposeHandle } from "./agents-compose-dialog";
import { McpPanel, type McpPanelHandle } from "./mcp-panel";
import { ProjectDialog, ProjectLayout, useConfirmation } from "./panel-controls";
import { PreviewDialog } from "./preview-dialog";
import { invoke, type AgentsBindingStatus, type Detail, type Project } from "./service";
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

function AgentsMarkdown({ content }: { content: string }) {
  if (!content.trim()) {
    return <p className="p-4 text-xs text-muted-foreground">文件为空</p>;
  }
  return (
    <div className="min-w-0 space-y-2 p-4 text-sm leading-6 [overflow-wrap:anywhere] select-text [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold [&_:is(td,th)]:border [&_:is(td,th)]:px-2 [&_:is(ul,ol)]:pl-5 [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_code]:rounded [&_code]:bg-muted/70 [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_h1]:text-base [&_h2]:pt-1 [&_h2]:text-sm [&_h3]:text-sm [&_li+li]:mt-1 [&_ol]:list-decimal [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_table]:block [&_table]:overflow-x-auto [&_ul]:list-disc">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
    </div>
  );
}

function DismissibleError({ error, onDismiss }: { error: string; onDismiss: () => void }) {
  if (!error) return null;
  return (
    <Alert className="border-destructive/50 text-destructive">
      <AlertDescription className="flex items-start justify-between gap-2 text-xs">
        <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">{error}</span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="关闭错误提示"
          className="shrink-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
          onClick={onDismiss}
        >
          <X />
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function Page({ openPlugin, navigationTarget }: PluginPageProps & { navigationTarget?: { id: string } }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState(navigationTarget?.id ?? "");
  const [handledTarget, setHandledTarget] = useState(navigationTarget);
  const [activeTab, setActiveTab] = useState<DetailTab>("skills");
  const [query, setQuery] = useState("");
  const [version, setVersion] = useState(0);
  const [detail, setDetail] = useState<Detail>();
  const [detailError, setDetailError] = useState("");
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [agentsView, setAgentsView] = useState<"preview" | "source">("preview");
  const [listError, setListError] = useState("");
  const [loading, setLoading] = useState(true);
  const [addDirOpen, setAddDirOpen] = useState(false);
  const [dirPathInput, setDirPathInput] = useState("");
  const skillsPanelRef = useRef<SkillsPanelHandle>(null);
  const mcpPanelRef = useRef<McpPanelHandle>(null);
  const agentsComposeRef = useRef<AgentsComposeHandle>(null);

  const selected = projects.find((row) => row.id === projectId);
  const dirty = editing && draft !== detail?.agents.content;
  const { confirm, dialog } = useConfirmation();

  const {
    preview,
    pending,
    error,
    setError,
    lastResult,
    setLastResult,
    hasReceipt,
    run,
    buildPreview,
    prepare,
    recover,
    apply,
    closePreview,
    reset: resetChange,
  } = useProjectChange({
    projectId,
    expectedRevision: detail?.revision,
    onApplied: () => {
      setEditing(false);
      setVersion((v) => v + 1);
    },
  });

  async function discard() {
    return !dirty || (await confirm("放弃尚未保存的项目指令？"));
  }

  function selectProject(id: string) {
    setProjectId(id);
    setDetail(undefined);
    setDetailError("");
    setEditing(false);
    setAgentsView("preview");
    resetChange();
  }

  async function navigate(id: string) {
    if (!(await discard())) return;
    selectProject(id);
  }

  async function switchTab(next: string) {
    if (next === activeTab) return;
    if (activeTab === "agents" && !(await discard())) return;
    if (editing) {
      setEditing(false);
      setDraft(detail?.agents.content ?? "");
    }
    setError("");
    setActiveTab(next as DetailTab);
  }

  useEffect(() => {
    if (navigationTarget === handledTarget) return;
    setHandledTarget(navigationTarget);
    if (navigationTarget && navigationTarget.id !== projectId) void navigate(navigationTarget.id);
  });

  useEffect(() => {
    const controller = new AbortController();
    invoke<Project[]>("listProjects", {}, controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) {
          setProjects(rows);
          setListError("");
          setLoading(false);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setListError(message(e));
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [version]);

  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    invoke<Detail>("inspectProject", { projectId }, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setDetail(data);
          setDraft(data.agents.content);
          setDetailError("");
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setDetailError(message(e));
      });
    return () => controller.abort();
  }, [projectId, version]);

  async function registerPickedPath(registeredPath: string) {
    const rows = await invoke<Project[]>("listProjects");
    setProjects(rows);
    selectProject(rows.find((p) => p.path === registeredPath)?.id ?? "");
    setVersion((v) => v + 1);
    setQuery("");
  }

  async function add() {
    if (!(await discard())) return;
    if (!getSdk().host.isDesktop) {
      setDirPathInput("");
      setAddDirOpen(true);
      return;
    }
    await run(async () => {
      const picked = await invoke<{ cancelled: boolean; path: string }>("chooseDirectory");
      if (picked.cancelled) return;
      await registerPickedPath(picked.path);
    });
  }

  async function submitManualPath() {
    const trimmed = dirPathInput.trim();
    if (!trimmed) return;
    await run(async () => {
      const res = await invoke<{ path: string }>("addDirectory", {
        path: trimmed,
      });
      setAddDirOpen(false);
      setDirPathInput("");
      await registerPickedPath(res.path);
    });
  }

  function copyPath(path: string) {
    void navigator.clipboard?.writeText(path).then(
      () => notifyToast("已复制项目路径", { tone: "success" }),
      () => notifyToast("复制失败", { tone: "error" }),
    );
  }

  const visible = projects.filter((p) =>
    (p.name + " " + p.path).toLowerCase().includes(query.toLowerCase()),
  );
  const binding = detail?.agents.binding;
  const bindingMeta = binding ? BINDING_STATUS_META[binding.status] : undefined;
  const skillAttention = detail?.skills.items.some(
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
        /* 项目列表视图 */
        <div className="flex flex-col gap-3">
          {(projects.length > 0 || query) && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-muted-foreground">已登记目录</span>
              <div className="flex items-center gap-2">
                <div className="relative w-48 transition-[width] duration-150 focus-within:w-60">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    aria-label="搜索项目"
                    placeholder="搜索项目"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    className="h-8 pl-8 text-xs"
                  />
                </div>
                <Button className="h-8 text-xs" onClick={add} disabled={pending}>
                  <Plus data-icon="inline-start" />
                  添加目录
                </Button>
              </div>
            </div>
          )}

          {listError && (
            <Alert className="border-destructive/50 text-destructive">
              <AlertDescription className="flex items-center justify-between gap-2">
                <span className="min-w-0 flex-1">{listError}</span>
                <Button variant="outline" size="xs" onClick={() => setVersion((v) => v + 1)}>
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
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[13px] font-medium text-foreground">
                            {p.name}
                          </span>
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
        </div>
      ) : (
        /* 项目详情视图：项目上下文卡片头 + 聚焦标签页 */
        <div className="flex flex-col gap-4">
          <header className="flex items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3">
            <div className="flex min-w-0 flex-1 items-center gap-3">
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
                className="h-6 shrink-0 data-vertical:self-center"
              />

              <div className="flex min-w-0 flex-1 items-center gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/40 text-muted-foreground">
                  <Folder className="size-4" />
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex min-w-0 items-center gap-2">
                    {projects.length > 1 ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              variant="ghost"
                              disabled={pending}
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
                                <span className="truncate">{p.name}</span>
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : (
                      <h2 className="truncate text-sm leading-6 font-semibold text-foreground">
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
                className="h-8 text-xs"
                disabled={pending}
                onClick={async () => {
                  if (await discard()) {
                    setEditing(false);
                    setVersion((v) => v + 1);
                  }
                }}
              >
                <RefreshCw data-icon="inline-start" />
                刷新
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
                    {hasReceipt && (
                      <DropdownMenuItem onClick={() => void recover()}>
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
                              (await confirm("从手动登记清单移除此目录？"))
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

          {detailError && !detail ? (
            <Alert className="border-destructive/50 text-destructive">
              <AlertDescription className="flex items-center justify-between gap-2 text-xs">
                <span className="min-w-0 flex-1">{detailError}</span>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    setDetailError("");
                    setVersion((v) => v + 1);
                  }}
                >
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          ) : !detail ? (
            <Skeleton aria-label="正在读取项目配置" className="h-56 w-full rounded-xl" />
          ) : (
            <Tabs
              value={activeTab}
              onValueChange={(next) => void switchTab(next)}
              className="gap-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <TabsList>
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
                    disabled={pending || editing}
                    onClick={() => skillsPanelRef.current?.openAdd()}
                  >
                    <Plus data-icon="inline-start" />
                    添加 Skill
                  </Button>
                )}

                {activeTab === "mcp" && (
                  <Button
                    className="h-8 text-xs"
                    disabled={pending || editing}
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
                          disabled={pending}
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
                          disabled={pending || !dirty}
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
                            disabled={pending}
                            onClick={() => void prepare({ kind: "agents.sync" })}
                          >
                            <RefreshCw data-icon="inline-start" />
                            同步更新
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
                          disabled={pending}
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
                                disabled={pending}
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
                              {openPlugin && (
                                <>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem onClick={() => openPlugin("agents-md")}>
                                    <ExternalLink />
                                    打开模板库
                                  </DropdownMenuItem>
                                </>
                              )}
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
                  <DismissibleError error={error} onDismiss={() => setError("")} />
                  <SkillsPanel
                    ref={skillsPanelRef}
                    key={`skills-${projectId}`}
                    projectId={projectId}
                    pending={pending}
                    error={error}
                    run={run}
                    buildPreview={buildPreview}
                    disabled={editing}
                    data={detail.skills}
                    openPlugin={openPlugin}
                  />
                </div>
              </TabsContent>

              <TabsContent value="mcp">
                <div className="flex flex-col gap-3">
                  <DismissibleError error={error} onDismiss={() => setError("")} />
                  <McpPanel
                    ref={mcpPanelRef}
                    key={`mcp-${projectId}`}
                    projectId={projectId}
                    data={detail.mcp}
                    disabled={pending || editing}
                    prepare={prepare}
                  />
                </div>
              </TabsContent>

              <TabsContent value="agents">
                <div className="flex flex-col gap-3">
                  <DismissibleError error={error} onDismiss={() => setError("")} />

                  {detail.agents.libraryError && (
                    <Alert>
                      <AlertDescription className="text-xs">
                        {detail.agents.libraryError}
                      </AlertDescription>
                    </Alert>
                  )}

                  {detail.agents.error ? (
                    <Alert className="border-destructive/50 text-destructive">
                      <AlertDescription>{detail.agents.error}</AlertDescription>
                    </Alert>
                  ) : editing ? (
                    <MarkdownEditor ariaLabel="项目指令" value={draft} onChange={setDraft} />
                  ) : !detail.agents.exists ? (
                    <Empty className="rounded-xl border bg-card py-12">
                      <EmptyHeader>
                        <EmptyTitle>项目尚无 AGENTS.md</EmptyTitle>
                      </EmptyHeader>
                      <EmptyContent>
                        <div className="flex flex-wrap items-center justify-center gap-2">
                          <Button
                            className="h-8 text-xs"
                            disabled={pending}
                            onClick={() => agentsComposeRef.current?.open()}
                          >
                            <Layers data-icon="inline-start" />
                            选用模板 / 片段
                          </Button>
                          <Button
                            variant="outline"
                            className="h-8 text-xs"
                            disabled={pending}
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
                              ) : binding.snippetIds.length > 0 ? (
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
                    key={`agents-${projectId}`}
                    projectId={projectId}
                    pending={pending}
                    error={error}
                    run={run}
                    buildPreview={buildPreview}
                    original={detail.agents.content}
                    openPlugin={openPlugin}
                  />
                </div>
              </TabsContent>
            </Tabs>
          )}
        </div>
      )}

      <PreviewDialog
        projectName={selected?.name ?? ""}
        preview={preview}
        pending={pending}
        error={error}
        onClose={closePreview}
        onApply={apply}
      />

      <ProjectDialog
        open={addDirOpen}
        onOpenChange={(open) => {
          if (!open && !pending) setAddDirOpen(false);
        }}
        title="添加项目目录"
      >
        <Input
          aria-label="项目目录绝对路径"
          placeholder="输入绝对目录路径，例如 H:\workspace\demo"
          value={dirPathInput}
          onChange={(e) => setDirPathInput(e.target.value)}
          className="h-8 text-xs"
          onKeyDown={(e) => {
            if (e.key === "Enter" && dirPathInput.trim() && !pending) void submitManualPath();
          }}
        />
        <DialogFooter>
          <Button
            variant="outline"
            className="h-8 text-xs"
            disabled={pending}
            onClick={() => setAddDirOpen(false)}
          >
            取消
          </Button>
          <Button
            className="h-8 text-xs"
            disabled={pending || !dirPathInput.trim()}
            onClick={() => void submitManualPath()}
          >
            添加
          </Button>
        </DialogFooter>
      </ProjectDialog>
    </ProjectLayout>
  );
}

const plugin = {
  id: "project-manager",
  apiVersion: 1,
  ownsConfiguration: true,
  pages: [{ id: "manager", component: Page }],
} satisfies PluginWebModule;

export default function createPlugin(sdk: PluginWebSDK) {
  bindSdk(sdk);
  return plugin;
}
