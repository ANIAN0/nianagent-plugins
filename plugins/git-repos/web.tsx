import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  FolderOpen,
  FolderPlus,
  GitBranch,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import type { PluginWebModule, PluginWebSDK } from "@moon/plugin-sdk";
import "./scope.css";
import { createDialogs } from "./dialogs";

import {
  DEFAULT_CONFIG,
  formatTime,
  normalizeConfig,
  type AddRootResult,
  type GitReposConfig,
  type GitReposStatus,
  type RepoItem,
  type RepoTask,
  type RootItem,
  type ScanSummary,
} from "./types";

type TabId = "repos" | "roots" | "settings";
type StatusFilter = "all" | "updates" | "missing";

export default function createPlugin(sdk: PluginWebSDK): PluginWebModule {
  const {
    Alert,
    AlertDescription,
    AlertTitle,
    Badge,
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    Empty,
    EmptyContent,
    EmptyDescription,
    EmptyHeader,
    EmptyTitle,
    Input,
    Skeleton,
    Switch,
    Tabs,
    TabsContent,
    TabsList,
    TabsTrigger,
  } = sdk.ui;
  const { AddRootDialog, AddRepoDialog, CloneRepoDialog, EditRepoDialog, ConfirmRemoveRepoDialog, ConfirmRemoveRootDialog } = createDialogs(sdk.ui);

  function RepoRow({
    repo,
    pending,
    copied,
    task,
    selectedTag,
    onSelectTag,
    onTask,
    onCopy,
    onEdit,
    onRemove,
  }: {
    repo: RepoItem;
    pending: boolean;
    copied: boolean;
    task?: RepoTask;
    selectedTag: string;
    onSelectTag: (tag: string) => void;
    onTask: (operation: string, input: object) => void;
    onCopy: (repo: RepoItem) => void;
    onEdit: (repo: RepoItem) => void;
    onRemove: (repo: RepoItem) => void;
  }) {
    const hasMeta = repo.tags.length > 0 || Boolean(repo.note);

    return (
      <div className="flex flex-col gap-1.5 px-4 py-3 transition-colors hover:bg-muted/20">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-medium text-foreground">{repo.name}</span>
              {repo.ownerRepo && (
                <span className="font-mono text-xs text-muted-foreground">{repo.ownerRepo}</span>
              )}
              {repo.branch && (
                <Badge
                  variant="secondary"
                  className="gap-1 px-1.5 py-0 font-mono text-[11px] font-normal"
                >
                  <GitBranch className="size-3" />
                  {repo.branch}
                </Badge>
              )}
              {!repo.available && (
                <Badge variant="destructive" className="gap-1 px-1.5 py-0 text-[11px] font-normal">
                  <AlertTriangle className="size-3" />
                  路径失联
                </Badge>
              )}
              {task?.running && (
                <Badge variant="secondary" className="px-1.5 py-0 text-[11px] font-normal">
                  {task.message}…
                </Badge>
              )}
              {!task?.running && task?.canPull && (
                <Badge
                  variant="outline"
                  className="border-amber-500/40 bg-amber-500/10 px-1.5 py-0 text-[11px] font-normal text-amber-700 dark:text-amber-300"
                >
                  落后 {task.behind} 提交
                </Badge>
              )}
            </div>

            <div className="mt-0.5 font-mono text-xs break-all text-muted-foreground">
              {repo.path}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {task?.canPull && !task.running && (
              <Button
                size="sm"
                disabled={pending || !repo.available}
                onClick={() => onTask("pullUpdates", { id: repo.id, checkId: task.id })}
              >
                拉取更新
              </Button>
            )}
            {task?.running && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => onTask("cancelTask", { id: task.id })}
              >
                取消
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`复制 ${repo.name} 路径`}
              title="复制本地路径"
              disabled={pending}
              onClick={() => onCopy(repo)}
            >
              {copied ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />}
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`编辑 ${repo.name} 标签与备注`}
              title="编辑标签与备注"
              disabled={pending}
              onClick={() => onEdit(repo)}
            >
              <Pencil className="size-3.5" />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`更多 ${repo.name} 操作`}
                    disabled={pending}
                  >
                    <MoreHorizontal className="size-3.5" />
                  </Button>
                }
              />
              <DropdownMenuContent align="end">
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    disabled={!repo.available || Boolean(task?.running)}
                    onClick={() => onTask("checkUpdates", { id: repo.id })}
                  >
                    <RefreshCw />
                    检查上游更新
                  </DropdownMenuItem>
                  {task?.canPull && !task.running && (
                    <DropdownMenuItem
                      disabled={!repo.available}
                      onClick={() => onTask("pullUpdates", { id: repo.id, checkId: task.id })}
                    >
                      <Download />
                      拉取快进更新
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={() => onEdit(repo)}>
                    <Pencil />
                    编辑标签与备注
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onCopy(repo)}>
                    <Copy />
                    复制本地路径
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="text-destructive focus:text-destructive"
                  onClick={() => onRemove(repo)}
                >
                  <Trash2 />
                  从索引移出
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {hasMeta && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {repo.tags.map((tag) => {
              const active = selectedTag.toLowerCase() === tag.toLowerCase();
              return (
                <Button
                  key={tag}
                  type="button"
                  size="xs"
                  variant={active ? "default" : "secondary"}
                  aria-pressed={active}
                  className="h-5 rounded-full px-2 text-[11px] font-normal"
                  onClick={() => onSelectTag(active ? "" : tag)}
                >
                  {tag}
                </Button>
              );
            })}
            {repo.note && (
              <span className="text-xs break-words text-muted-foreground">{repo.note}</span>
            )}
          </div>
        )}

        {task && !task.running && !task.canPull && task.message && (
          <div role="status" className="text-[11px] text-muted-foreground">
            {task.message}
            {task.checkedAt ? ` · ${formatTime(task.checkedAt)}` : ""}
          </div>
        )}
      </div>
    );
  }


  const id = "git-repos";

  const invoke = <T,>(operation: string, input: object, signal?: AbortSignal) =>
    sdk.call<{ value: T }>(operation, input, undefined, signal);

  function Page() {
    const [status, setStatus] = useState<GitReposStatus | null>(null);
    const [savedConfig, setSavedConfig] = useState<GitReposConfig>(DEFAULT_CONFIG);
    const [defaultScanDepth, setDefaultScanDepth] = useState("3");
    const [readOnly, setReadOnly] = useState(false);

    const [activeTab, setActiveTab] = useState<TabId>("repos");
    const [searchQuery, setSearchQuery] = useState("");
    const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
    const [selectedTag, setSelectedTag] = useState("");
    const [copiedId, setCopiedId] = useState("");

    const [addRootOpen, setAddRootOpen] = useState(false);
    const [addRepoOpen, setAddRepoOpen] = useState(false);
    const [cloneOpen, setCloneOpen] = useState(false);
    const [editingRepo, setEditingRepo] = useState<RepoItem | null>(null);
    const [removingRepo, setRemovingRepo] = useState<RepoItem | null>(null);
    const [removingRoot, setRemovingRoot] = useState<RootItem | null>(null);

    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    const alive = useRef(true);
    const actionRef = useRef<AbortController | null>(null);

    const applyDraft = (cfg: GitReposConfig, nextStatus: GitReposStatus) => {
      setSavedConfig(cfg);
      setDefaultScanDepth(String(cfg.defaultScanDepth));
      setReadOnly(cfg.readOnly);
      setStatus(nextStatus);
    };

    const loadAll = async (signal?: AbortSignal) => {
      const [configuration, res] = await Promise.all([
        sdk.host.readConfiguration(signal),
        invoke<GitReposStatus>("status", {}, signal),
      ]);
      return {
        cfg: normalizeConfig(configuration?.configuration),
        status: res.value,
      };
    };

    const refresh = async (signal?: AbortSignal) => {
      const data = await loadAll(signal);
      if (!signal?.aborted && alive.current) applyDraft(data.cfg, data.status);
    };

    useEffect(() => {
      alive.current = true;
      const ac = new AbortController();
      void loadAll(ac.signal)
        .then((data) => {
          if (!ac.signal.aborted && alive.current) applyDraft(data.cfg, data.status);
        })
        .catch((err) => {
          if (!ac.signal.aborted && alive.current) {
            setError(err instanceof Error ? err.message : String(err));
          }
        });
      const off = sdk.onEvent("catalog-changed", () => {
        void invoke<GitReposStatus>("status", {}, ac.signal)
          .then((res) => {
            if (!ac.signal.aborted && alive.current) setStatus(res.value);
          })
          .catch(() => {});
      });
      return () => {
        alive.current = false;
        ac.abort();
        actionRef.current?.abort();
        off();
      };
    }, []);

    const run = async <T,>(fn: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> => {
      actionRef.current?.abort();
      const ac = new AbortController();
      actionRef.current = ac;
      setPending(true);
      setError("");
      try {
        return await fn(ac.signal);
      } catch (err) {
        if (!ac.signal.aborted && alive.current) {
          const message = err instanceof Error ? err.message : String(err);
          setError(message);
          sdk.host.notify(message, { tone: "error" });
        }
        return undefined;
      } finally {
        if (actionRef.current === ac && alive.current) setPending(false);
      }
    };

    const hasActiveTasks = status?.tasks.some((task) => task.running) ?? false;
    useEffect(() => {
      if (!hasActiveTasks) return;
      const ac = new AbortController();
      let timer: ReturnType<typeof setTimeout>;
      const poll = async () => {
        try {
          const result = await invoke<GitReposStatus>("status", {}, ac.signal);
          if (!ac.signal.aborted && alive.current) setStatus(result.value);
        } catch (err) {
          if (!ac.signal.aborted && alive.current) {
            setError(err instanceof Error ? err.message : String(err));
          }
        } finally {
          if (!ac.signal.aborted && alive.current) timer = setTimeout(poll, 1500);
        }
      };
      timer = setTimeout(poll, 1000);
      return () => {
        ac.abort();
        clearTimeout(timer);
      };
    }, [hasActiveTasks]);

    const parsedDepth = Number(defaultScanDepth);
    const invalidDepth = !Number.isInteger(parsedDepth) || parsedDepth < 1 || parsedDepth > 6;
    const configDirty =
      parsedDepth !== savedConfig.defaultScanDepth || readOnly !== savedConfig.readOnly;

    const saveConfig = () => {
      if (invalidDepth) return;
      void run(async (signal) => {
        const current = await sdk.host.readConfiguration(signal);
        if (!current) throw new Error("本地 Git 仓库插件当前不可用，请刷新后重试。");
        const nextConfig: GitReposConfig = {
          defaultScanDepth: parsedDepth,
          readOnly,
        };
        await sdk.host.configure(
          {
            revision: current.revision,
            enabled: current.enabled,
            configuration: JSON.stringify(nextConfig),
          },
          signal,
        );
        await refresh(signal);
        sdk.host.refresh();
        sdk.host.notify("插件配置已保存", { tone: "success" });
      });
    };

    const pickDirectoryInto = (setter: (value: string) => void) => {
      void run(async (signal) => {
        const res = await invoke<{ path: string | null }>("pickDirectory", {}, signal);
        if (!signal.aborted && res.value.path) {
          setter(res.value.path);
        }
      });
    };

    const handleAddRoot = async (path: string, maxDepth: number): Promise<boolean> => {
      const res = await run(async (signal) => {
        const result = await invoke<AddRootResult>(
          "addRoot",
          { path, maxDepth, scanNow: true },
          signal,
        );
        await refresh(signal);
        sdk.host.refresh();
        sdk.host.notify(
          `已扫描根目录：新增 ${result.value.added} 个、更新 ${result.value.updated} 个仓库`,
          { tone: "success" },
        );
        return true;
      });
      return Boolean(res);
    };

    const handleRemoveRoot = (root: RootItem, removeRepos: boolean) => {
      void run(async (signal) => {
        await invoke("removeRoot", { id: root.id, removeRepos }, signal);
        setRemovingRoot(null);
        await refresh(signal);
        sdk.host.refresh();
        sdk.host.notify(
          removeRepos ? "已移除扫描根目录及关联仓库索引" : "已移除扫描根目录（原有仓库记录已保留）",
          { tone: "success" },
        );
      });
    };

    const handleScan = (rootId = "") => {
      void run(async (signal) => {
        const res = await invoke<ScanSummary>("scan", rootId ? { rootId } : {}, signal);
        await refresh(signal);
        sdk.host.refresh();
        sdk.host.notify(
          `扫描完成：共 ${res.value.availableRepos} 个可用仓库（新增 ${res.value.added}，更新 ${res.value.updated}）`,
          { tone: "success" },
        );
      });
    };

    const handleAddRepo = async (input: {
      path: string;
      tags: string[];
      note: string;
    }): Promise<boolean> => {
      const res = await run(async (signal) => {
        await invoke("addRepo", input, signal);
        await refresh(signal);
        sdk.host.refresh();
        sdk.host.notify("仓库已登记到列表", { tone: "success" });
        return true;
      });
      return Boolean(res);
    };

    const handleCloneRepo = async (input: {
      repo: string;
      parentDir: string;
      folderName: string;
      tags: string[];
      note: string;
    }): Promise<boolean> =>
      Boolean(
        await run(async (signal) => {
          await invoke("startClone", input, signal);
          await refresh(signal);
          sdk.host.notify("已开始后台克隆仓库", { tone: "success" });
          return true;
        }),
      );

    const taskAction = (operation: string, input: object) => {
      void run(async (signal) => {
        await invoke(operation, input, signal);
        await refresh(signal);
      });
    };

    const handleUpdateRepo = async (
      repo: RepoItem,
      patch: { tags: string[]; note: string },
    ): Promise<boolean> => {
      const res = await run(async (signal) => {
        await invoke(
          "updateRepo",
          {
            id: repo.id,
            tags: patch.tags,
            note: patch.note,
          },
          signal,
        );
        await refresh(signal);
        sdk.host.refresh();
        sdk.host.notify("标签与备注已更新", { tone: "success" });
        return true;
      });
      return Boolean(res);
    };

    const handleRemoveRepo = (repo: RepoItem) => {
      void run(async (signal) => {
        await invoke("removeRepo", { id: repo.id }, signal);
        setRemovingRepo(null);
        await refresh(signal);
        sdk.host.refresh();
        sdk.host.notify(`已从索引移出 ${repo.name}`, { tone: "success" });
      });
    };

    const copyRepoPath = (repo: RepoItem) => {
      void run(async (signal) => {
        await navigator.clipboard.writeText(repo.path);
        if (!signal.aborted) {
          setCopiedId(repo.id);
          sdk.host.notify("本地路径已复制", { tone: "success" });
          window.setTimeout(() => {
            if (alive.current) setCopiedId("");
          }, 1600);
        }
      });
    };

    const taskByRepo = useMemo(
      () =>
        new Map(
          (status?.tasks || []).filter((task) => task.repoId).map((task) => [task.repoId, task]),
        ),
      [status?.tasks],
    );

    const updateCount =
      status?.repos.filter((repo) => (taskByRepo.get(repo.id)?.behind || 0) > 0).length || 0;
    const missingCount = status?.repos.filter((repo) => !repo.available).length || 0;
    const availableCount = status?.repos.filter((repo) => repo.available).length || 0;
    const checkingAny = status?.tasks.some((task) => task.kind === "check" && task.running) || false;

    const filteredRepos = useMemo(() => {
      if (!status) return [];
      const q = searchQuery.trim().toLowerCase();
      const tagLower = selectedTag.toLowerCase();
      return status.repos.filter((repo) => {
        if (statusFilter === "updates" && !(taskByRepo.get(repo.id)?.behind || 0)) return false;
        if (statusFilter === "missing" && repo.available) return false;
        if (tagLower && !repo.tags.some((item) => item.toLowerCase() === tagLower)) {
          return false;
        }
        if (!q) return true;
        const hay = [repo.name, repo.ownerRepo, repo.path, repo.branch, repo.note, ...repo.tags]
          .join(" ")
          .toLowerCase();
        return hay.includes(q);
      });
    }, [status, searchQuery, statusFilter, selectedTag, taskByRepo]);

    const cloneTasks =
      status?.tasks.filter((task) => task.kind === "clone" && (!task.repoId || task.running)) || [];

    const hasActiveFilters =
      Boolean(searchQuery.trim()) || statusFilter !== "all" || Boolean(selectedTag);

    const cliStatusText = !status
      ? ""
      : status.ghAvailable && status.ghAuthenticated
        ? `${status.ghVersion} · 已登录`
        : status.ghAvailable
          ? `${status.ghVersion || "gh"} · 未登录（私有仓库需先 gh auth login）`
          : "未检测到 gh（公开仓库将使用 git clone）";

    return (
      <div className="flex min-w-0 flex-col gap-4" aria-label="本地 Git 仓库管理">
        {error && (
          <Alert>
            <AlertTitle>操作未完成</AlertTitle>
            <AlertDescription className="break-all">{error}</AlertDescription>
          </Alert>
        )}

        {!status ? (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-9 w-64 rounded-lg" />
            <Skeleton className="h-48 w-full rounded-xl" />
          </div>
        ) : (
          <>
            {cloneTasks.map((task) => (
              <div
                key={task.id}
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-4 py-3 text-xs"
              >
                <span className="min-w-0 flex-1 font-mono break-all text-foreground">
                  {task.path} · {task.message}
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  {task.running && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => taskAction("cancelTask", { id: task.id })}
                    >
                      取消克隆
                    </Button>
                  )}
                  {task.recover && (
                    <Button
                      size="sm"
                      onClick={() =>
                        void handleAddRepo({
                          path: task.path,
                          tags: task.tags,
                          note: task.note,
                        })
                      }
                    >
                      补登记该仓库
                    </Button>
                  )}
                </div>
              </div>
            ))}

            <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as TabId)}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <TabsList>
                  <TabsTrigger value="repos">
                    <span>仓库</span>
                    {status.repos.length > 0 && (
                      <span className="text-xs text-muted-foreground tabular-nums">
                        ({status.repos.length})
                      </span>
                    )}
                    {updateCount > 0 && (
                      <span
                        aria-label={`${updateCount} 个仓库有更新`}
                        className="size-1.5 shrink-0 rounded-full bg-amber-500"
                      />
                    )}
                  </TabsTrigger>
                  <TabsTrigger value="roots">
                    <span>扫描目录</span>
                    {status.roots.length > 0 && (
                      <span className="text-xs text-muted-foreground tabular-nums">
                        ({status.roots.length})
                      </span>
                    )}
                  </TabsTrigger>
                  <TabsTrigger value="settings">
                    <span>设置</span>
                    {savedConfig.readOnly && (
                      <span className="text-[11px] text-muted-foreground">· 只读</span>
                    )}
                  </TabsTrigger>
                </TabsList>

                {activeTab === "repos" && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {status.repos.length > 0 && (
                      <>
                        <Button
                          variant="outline"
                          className="h-8 text-xs"
                          disabled={pending || !availableCount || checkingAny}
                          onClick={() => taskAction("checkAllUpdates", {})}
                        >
                          {checkingAny ? "检查中…" : "检查更新"}
                        </Button>
                        <Button
                          variant="outline"
                          className="h-8 text-xs"
                          disabled={pending || (!status.roots.length && !status.repos.length)}
                          onClick={() => handleScan()}
                        >
                          <RefreshCw data-icon="inline-start" />
                          刷新
                        </Button>
                      </>
                    )}
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button className="h-8 text-xs" disabled={pending}>
                            <Plus data-icon="inline-start" />
                            添加
                          </Button>
                        }
                      />
                      <DropdownMenuContent align="end">
                        <DropdownMenuGroup>
                          <DropdownMenuItem onClick={() => setAddRootOpen(true)}>
                            <FolderPlus />
                            添加扫描根目录
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => setCloneOpen(true)}>
                            <Download />
                            克隆 GitHub 仓库
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => setAddRepoOpen(true)}>
                            <Plus />
                            登记单个本地仓库
                          </DropdownMenuItem>
                        </DropdownMenuGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )}

                {activeTab === "roots" && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {status.roots.length > 0 && (
                      <Button
                        variant="outline"
                        className="h-8 text-xs"
                        disabled={pending}
                        onClick={() => handleScan()}
                      >
                        <RefreshCw data-icon="inline-start" />
                        全部扫描
                      </Button>
                    )}
                    <Button
                      className="h-8 text-xs"
                      disabled={pending}
                      onClick={() => setAddRootOpen(true)}
                    >
                      <FolderPlus data-icon="inline-start" />
                      添加扫描目录
                    </Button>
                  </div>
                )}
              </div>

              <TabsContent value="repos" className="mt-3 flex flex-col gap-3">
                {status.repos.length === 0 ? (
                  <Empty className="rounded-xl border bg-card py-12">
                    <EmptyHeader>
                      <EmptyTitle>尚未索引任何本地 Git 仓库</EmptyTitle>
                      <EmptyDescription>
                        添加扫描目录自动发现本机仓库，或直接克隆 GitHub 仓库、登记单个本地路径。
                      </EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <Button
                          className="h-8 text-xs"
                          disabled={pending}
                          onClick={() => setAddRootOpen(true)}
                        >
                          <FolderPlus data-icon="inline-start" />
                          添加扫描目录
                        </Button>
                        <Button
                          variant="outline"
                          className="h-8 text-xs"
                          disabled={pending}
                          onClick={() => setCloneOpen(true)}
                        >
                          <Download data-icon="inline-start" />
                          克隆 GitHub 仓库
                        </Button>
                        <Button
                          variant="outline"
                          className="h-8 text-xs"
                          disabled={pending}
                          onClick={() => setAddRepoOpen(true)}
                        >
                          <Plus data-icon="inline-start" />
                          登记单个仓库
                        </Button>
                      </div>
                      {status.roots.length > 0 && (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={pending}
                          onClick={() => handleScan()}
                        >
                          <RefreshCw data-icon="inline-start" />
                          立即扫描已配置的 {status.roots.length} 个目录
                        </Button>
                      )}
                    </EmptyContent>
                  </Empty>
                ) : (
                  <>
                    <div className="flex flex-col gap-2.5">
                      <div className="relative">
                        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          className="h-8 pr-8 pl-8 text-xs"
                          value={searchQuery}
                          placeholder="搜索仓库名、owner/repo、路径、标签或备注"
                          onChange={(e) => setSearchQuery(e.target.value)}
                        />
                        {searchQuery && (
                          <button
                            type="button"
                            aria-label="清空搜索"
                            className="absolute top-1/2 right-2 -translate-y-1/2 rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
                            onClick={() => setSearchQuery("")}
                          >
                            <X className="size-3.5" />
                          </button>
                        )}
                      </div>

                      {(updateCount > 0 ||
                        missingCount > 0 ||
                        statusFilter !== "all" ||
                        status.tags.length > 0) && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {(updateCount > 0 || missingCount > 0 || statusFilter !== "all") && (
                            <>
                              <Button
                                type="button"
                                size="xs"
                                variant={statusFilter === "all" && !selectedTag ? "default" : "outline"}
                                aria-pressed={statusFilter === "all" && !selectedTag}
                                className="rounded-full font-normal"
                                onClick={() => {
                                  setStatusFilter("all");
                                  setSelectedTag("");
                                }}
                              >
                                全部 ({status.repos.length})
                              </Button>
                              {(updateCount > 0 || statusFilter === "updates") && (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant={statusFilter === "updates" ? "default" : "secondary"}
                                  aria-pressed={statusFilter === "updates"}
                                  className="rounded-full font-normal"
                                  onClick={() =>
                                    setStatusFilter((prev) =>
                                      prev === "updates" ? "all" : "updates",
                                    )
                                  }
                                >
                                  可更新 ({updateCount})
                                </Button>
                              )}
                              {(missingCount > 0 || statusFilter === "missing") && (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant={statusFilter === "missing" ? "destructive" : "secondary"}
                                  aria-pressed={statusFilter === "missing"}
                                  className="rounded-full font-normal"
                                  onClick={() =>
                                    setStatusFilter((prev) =>
                                      prev === "missing" ? "all" : "missing",
                                    )
                                  }
                                >
                                  路径失联 ({missingCount})
                                </Button>
                              )}
                            </>
                          )}

                          {status.tags.length > 0 && (
                            <>
                              <Tag className="ml-0.5 size-3.5 text-muted-foreground" />
                              {status.tags.map((item) => {
                                const active = selectedTag.toLowerCase() === item.tag.toLowerCase();
                                return (
                                  <Button
                                    key={item.tag}
                                    type="button"
                                    size="xs"
                                    variant={active ? "default" : "secondary"}
                                    aria-pressed={active}
                                    className="rounded-full font-normal"
                                    onClick={() => setSelectedTag(active ? "" : item.tag)}
                                  >
                                    {item.tag}
                                    <span className="ml-1 opacity-70">{item.count}</span>
                                  </Button>
                                );
                              })}
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {filteredRepos.length === 0 ? (
                      <Empty className="rounded-xl border bg-card py-10">
                        <EmptyHeader>
                          <EmptyTitle>没有匹配的仓库</EmptyTitle>
                          <EmptyDescription>当前搜索或筛选条件下未找到本地仓库。</EmptyDescription>
                        </EmptyHeader>
                        {hasActiveFilters && (
                          <EmptyContent>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                setSearchQuery("");
                                setStatusFilter("all");
                                setSelectedTag("");
                              }}
                            >
                              重置筛选条件
                            </Button>
                          </EmptyContent>
                        )}
                      </Empty>
                    ) : (
                      <div className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card">
                        {filteredRepos.map((repo) => (
                          <RepoRow
                            key={repo.id}
                            repo={repo}
                            pending={pending}
                            copied={copiedId === repo.id}
                            task={taskByRepo.get(repo.id)}
                            selectedTag={selectedTag}
                            onSelectTag={setSelectedTag}
                            onTask={taskAction}
                            onCopy={copyRepoPath}
                            onEdit={setEditingRepo}
                            onRemove={setRemovingRepo}
                          />
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
                      <span>
                        {availableCount} 个可用仓库 · {status.tags.length} 个标签
                        {status.lastScannedAt
                          ? ` · 最近扫描 ${formatTime(status.lastScannedAt)}`
                          : ""}
                      </span>
                      {filteredRepos.length !== status.repos.length && (
                        <span>
                          已显示 {filteredRepos.length} / {status.repos.length}
                        </span>
                      )}
                    </div>
                  </>
                )}
              </TabsContent>

              <TabsContent value="roots" className="mt-3 flex flex-col gap-3">
                {status.roots.length === 0 ? (
                  <Empty className="rounded-xl border bg-card py-12">
                    <EmptyHeader>
                      <EmptyTitle>尚未配置扫描根目录</EmptyTitle>
                      <EmptyDescription>
                        添加存放代码仓库的父级目录后，可一键扫描并保持路径与分支信息同步。
                      </EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent>
                      <Button
                        className="h-8 text-xs"
                        disabled={pending}
                        onClick={() => setAddRootOpen(true)}
                      >
                        <FolderPlus data-icon="inline-start" />
                        添加扫描目录
                      </Button>
                    </EmptyContent>
                  </Empty>
                ) : (
                  <div className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card">
                    {status.roots.map((root) => (
                      <div
                        key={root.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-mono text-xs font-medium break-all text-foreground">
                            {root.path}
                          </div>
                          <div className="mt-0.5 text-xs text-muted-foreground">
                            {root.repoCount} 个仓库 · 深度 {root.maxDepth} 层 · 添加于{" "}
                            {formatTime(root.addedAt)}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={pending}
                            onClick={() => handleScan(root.id)}
                          >
                            <RefreshCw data-icon="inline-start" />
                            扫描
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`移除扫描目录 ${root.path}`}
                            className="text-muted-foreground hover:text-destructive"
                            disabled={pending}
                            onClick={() => setRemovingRoot(root)}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </TabsContent>

              <TabsContent value="settings" className="mt-3">
                <section className="flex flex-col gap-4 rounded-xl border bg-card p-4">
                  <div className="grid gap-x-4 gap-y-3 sm:grid-cols-[110px_minmax(0,1fr)] sm:items-center">
                    <label
                      htmlFor="git-repos-depth"
                      className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                    >
                      默认扫描深度
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        id="git-repos-depth"
                        type="number"
                        min={1}
                        max={6}
                        className="h-8 w-24 font-mono text-xs"
                        value={defaultScanDepth}
                        aria-invalid={invalidDepth}
                        onChange={(e) => setDefaultScanDepth(e.target.value)}
                      />
                      <span className="text-xs text-muted-foreground">层（1–6）</span>
                    </div>

                    <span className="text-xs font-medium whitespace-nowrap text-muted-foreground">
                      Agent 只读模式
                    </span>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs text-muted-foreground">
                        开启后禁止 Agent 工具克隆、扫描或修改标签与备注
                      </span>
                      <Switch
                        aria-label="Agent 只读模式"
                        checked={readOnly}
                        onCheckedChange={setReadOnly}
                      />
                    </div>

                    <span className="text-xs font-medium whitespace-nowrap text-muted-foreground">
                      GitHub CLI
                    </span>
                    <span className="font-mono text-xs break-all text-muted-foreground">
                      {cliStatusText}
                    </span>
                  </div>

                  <div className="flex items-center justify-end gap-2 border-t pt-3">
                    {configDirty && (
                      <span className="mr-auto text-xs text-muted-foreground">有未保存的修改</span>
                    )}
                    <Button
                      className="h-8 text-xs"
                      disabled={pending || !configDirty || invalidDepth}
                      onClick={saveConfig}
                    >
                      {pending ? "保存中…" : "保存配置"}
                    </Button>
                  </div>
                </section>
              </TabsContent>
            </Tabs>

            <AddRootDialog
              open={addRootOpen}
              defaultDepth={savedConfig.defaultScanDepth}
              pending={pending}
              onOpenChange={setAddRootOpen}
              onPickDir={pickDirectoryInto}
              onSubmit={handleAddRoot}
            />

            <AddRepoDialog
              open={addRepoOpen}
              pending={pending}
              onOpenChange={setAddRepoOpen}
              onPickDir={pickDirectoryInto}
              onSubmit={handleAddRepo}
            />

            <CloneRepoDialog
              open={cloneOpen}
              roots={status.roots}
              ghAvailable={status.ghAvailable}
              ghAuthenticated={status.ghAuthenticated}
              ghVersion={status.ghVersion}
              pending={pending}
              onOpenChange={setCloneOpen}
              onPickDir={pickDirectoryInto}
              onClone={handleCloneRepo}
            />

            <EditRepoDialog
              repo={editingRepo}
              allTags={status.tags}
              pending={pending}
              onClose={() => setEditingRepo(null)}
              onSave={handleUpdateRepo}
            />

            <ConfirmRemoveRepoDialog
              repo={removingRepo}
              pending={pending}
              onClose={() => setRemovingRepo(null)}
              onConfirm={handleRemoveRepo}
            />

            <ConfirmRemoveRootDialog
              root={removingRoot}
              pending={pending}
              onClose={() => setRemovingRoot(null)}
              onConfirm={handleRemoveRoot}
            />
          </>
        )}
      </div>
    );
  }

  const plugin: PluginWebModule = {
    id,
    apiVersion: 1,
    ownsConfiguration: true,
    pages: [{ id: "repos", component: () => <Page /> }],
  };

  return plugin;
}
