"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Download, FolderPlus, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import { notifyToast } from "@/workbench/plugin-client";
import {
  DialogErrorContext,
  AddRootDialog,
  AddRepoDialog,
  CloneRepoDialog,
  EditRepoDialog,
  ConfirmRemoveRepoDialog,
  ConfirmRemoveRootDialog,
} from "./dialogs";

import {
  formatTime,
  type AddRootResult,
  type RepoItem,
  type RootItem,
  type ScanSummary,
} from "./types";

type TabId = "repos" | "roots" | "settings";
type StatusFilter = "all" | "available" | "updates" | "missing";

import { Alert, AlertDescription, AlertTitle } from "@/ui/alert";

import { Button } from "@/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/ui/empty";
import { Input } from "@/ui/input";
import { Skeleton } from "@/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";
import { Table, TableBody } from "@/ui/table";
import {
  CatalogHeader,
  CatalogMenu,
  MobileSort,
  displayDirectory,
  compareRepos,
  type Sort,
  type SortKey,
} from "./catalog-controls";
import { RepoRow } from "./repo-row";
import { Settings } from "./settings";
import { invoke, useCatalog } from "./use-catalog";
import { tagError } from "./types";

const UNLINKED_PROJECT = "__unlinked__";

function readInitialProjectContext(): string {
  if (typeof window === "undefined") return "";
  try {
    const params = new URLSearchParams(window.location.search);
    const direct = params.get("projectId")?.trim() || params.get("workspaceId")?.trim();
    if (direct) return direct;
    const raw = params.get("moonContext");
    if (raw) {
      const bytes = Uint8Array.from(atob(raw.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
      const ctx = JSON.parse(new TextDecoder().decode(bytes));
      for (const id of [ctx?.projectId, ctx?.workspaceId])
        if (typeof id === "string" && id.trim()) return id.trim();
    }
  } catch {
    /* Ignore malformed context query. */
  }
  return "";
}

export default function Page() {
  const { status, refresh, stale, alive } = useCatalog();
  const [report, setReport] = useState<string>("");
  function showScan(result: ScanSummary | AddRootResult) {
    const counts =
      "新增 " +
      result.added +
      "，更新 " +
      result.updated +
      "，失效 " +
      result.missing +
      "，失败 " +
      result.errors.length;
    if (result.truncated || result.errors.length) {
      const title = result.truncated
        ? "已达到单目录 2000 个仓库上限"
        : result.added + result.updated
          ? "部分扫描成功"
          : "扫描未完整完成";
      setReport(
        [title + " · " + counts, ...result.errors.map((e) => e.rootPath + " · " + e.error)].join(
          "\n",
        ),
      );
    } else {
      setReport("");
      notifyToast("扫描完成 · " + counts, { tone: "success" });
    }
  }
  const [activeTab, setActiveTab] = useState<TabId>("repos");
  const [repoFilter, setRepoFilter] = useState(() => typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("repoId") || "");
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [source, setSource] = useState<"all" | RepoItem["source"]>("all");
  const [projectFilter, setSelectedProject] = useState<string>(() =>
    readInitialProjectContext(),
  );
  const [sort, setSort] = useState<Sort>({ key: "name", descending: false });
  function changeSort(key: SortKey) {
    setSort((prev) => ({ key, descending: prev.key === key && !prev.descending }));
  }
  function clearFilters() {
    setRepoFilter("");
    setSearchQuery("");
    setSource("all");
    setSelectedTag("");
    setSelectedProject("");
    setStatusFilter("all");
  }
  const [selectedTag, setSelectedTag] = useState("");
  const [copiedId, setCopiedId] = useState("");

  const [addRootOpen, setAddRootOpen] = useState(false);
  const [addRepoOpen, setAddRepoOpen] = useState(false);
  const startedClones = useRef(new Set<string>());
  const [hiddenClones, setHiddenClones] = useState<string[]>([]);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [editingRepo, setEditingRepo] = useState<RepoItem | null>(null);
  const [removingRepo, setRemovingRepo] = useState<RepoItem | null>(null);
  const [removingRoot, setRemovingRoot] = useState<RootItem | null>(null);

  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [dialogError, setDialogError] = useState("");
  const dialogOpen = !!(
    addRootOpen ||
    addRepoOpen ||
    cloneOpen ||
    editingRepo ||
    removingRepo ||
    removingRoot
  );
  function closeDialog() {
    setDialogError("");
    setAddRootOpen(false);
    setAddRepoOpen(false);
    setCloneOpen(false);
    setEditingRepo(null);
    setRemovingRepo(null);
    setRemovingRoot(null);
  }

  const actionRef = useRef<AbortController | null>(null);

  useEffect(() => () => actionRef.current?.abort(), []);
  const run = async <T,>(fn: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> => {
    if (actionRef.current) return undefined;
    const ac = new AbortController();
    actionRef.current = ac;
    setPending(true);
    setError("");
    setDialogError("");
    try {
      return await fn(ac.signal);
    } catch (err) {
      if (!ac.signal.aborted && alive.current) {
        const message = err instanceof Error ? err.message : String(err);
        void refresh(undefined, true);
        if (dialogOpen) setDialogError(message);
        else {
          setError(message);
          notifyToast(message, { tone: "error" });
        }
      }
      return undefined;
    } finally {
      if (actionRef.current === ac) {
        actionRef.current = null;
        if (alive.current) setPending(false);
      }
    }
  };

  const handleAddRoot = async (path: string, maxDepth: number): Promise<boolean> => {
    const res = await run(async (signal) => {
      const result = await invoke<AddRootResult>(
        "addRoot",
        { path, maxDepth, scanNow: true },
        signal,
      );
      await refresh(signal);
      showScan(result.value);
      return true;
    });
    return Boolean(res);
  };

  const handleRemoveRoot = (root: RootItem, removeRepos: boolean) => {
    void run(async (signal) => {
      const { value } = await invoke<{ removedRepos: number }>(
        "removeRoot",
        { id: root.id, stamp: root.stamp, removeRepos },
        signal,
      );
      setRemovingRoot(null);
      await refresh(signal);
      notifyToast(
        removeRepos
          ? "已移除扫描目录及 " + value.removedRepos + " 条索引"
          : "已移除扫描根目录（原有仓库记录已保留）",
        { tone: "success" },
      );
    });
  };

  const handleScan = (rootId = "") => {
    void run(async (signal) => {
      const res = await invoke<ScanSummary>("scan", rootId ? { rootId } : {}, signal);
      await refresh(signal);
      showScan(res.value);
    });
  };

  const handleAddRepo = async (input: {
    path: string;
    tags: string[];
    note: string;
    projectId?: string;
  }): Promise<boolean> => {
    const res = await run(async (signal) => {
      if (tagError(input.tags)) throw new Error(tagError(input.tags));
      const result = await invoke<{ created: boolean }>("addRepo", input, signal);
      await refresh(signal);
      notifyToast(
        result.value.created ? "仓库已登记到列表" : "仓库已存在，已更新登记信息",
        { tone: "success" },
      );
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
    projectId?: string;
  }): Promise<boolean> =>
    Boolean(
      await run(async (signal) => {
        if (tagError(input.tags)) throw new Error(tagError(input.tags));
        const result = await invoke<{ id: string }>("startClone", input, signal);
        startedClones.current.add(result.value.id);
        await refresh(signal);
        notifyToast("已开始后台克隆仓库", { tone: "success" });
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
    patch: { tags: string[]; note: string; projectId: string },
  ): Promise<boolean> => {
    const res = await run(async (signal) => {
      if (tagError(patch.tags) || patch.note.length > 500)
        throw new Error(tagError(patch.tags) || "备注最多 500 个字符。");
      await invoke(
        "updateRepo",
        {
          id: repo.id,
          expected: repo.updatedAt,
          tags: JSON.stringify(patch.tags) === JSON.stringify(repo.tags) ? undefined : patch.tags,
          note: patch.note === repo.note ? undefined : patch.note,
          projectId:
            patch.projectId === (repo.projectId ?? "") ? undefined : patch.projectId,
        },
        signal,
      );
      await refresh(signal);
      notifyToast("仓库信息已更新", { tone: "success" });
      return true;
    });
    return Boolean(res);
  };

  const handleRemoveRepo = (repo: RepoItem) => {
    void run(async (signal) => {
      await invoke("removeRepo", { id: repo.id }, signal);
      setRemovingRepo(null);
      await refresh(signal);
      notifyToast(`已从索引移出 ${repo.name}`, { tone: "success" });
    });
  };

  const copyRepoPath = (repo: RepoItem) => {
    void run(async (signal) => {
      await navigator.clipboard.writeText(repo.path);
      if (!signal.aborted) {
        setCopiedId(repo.id);
        notifyToast("本地路径已复制", { tone: "success" });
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

  const projects = useMemo(() => status?.projects ?? [], [status?.projects]);
  const selectedProject = projects.find((p) => p.aliases.includes(projectFilter))?.id ?? projectFilter;
  const defaultProjectId = projects.find((p) => p.id === selectedProject)?.id ?? "";

  const filteredRepos = useMemo(() => {
    if (!status) return [];
    const q = searchQuery.trim().toLowerCase().replaceAll("\\", "/");
    const tagLower = selectedTag.toLowerCase();
    return status.repos
      .filter((repo) => {
        if (repoFilter && repo.id !== repoFilter) return false;
        if (source !== "all" && repo.source !== source) return false;
        if (statusFilter === "available" && !repo.available) return false;
        if (statusFilter === "updates" && !(taskByRepo.get(repo.id)?.behind || 0)) return false;
        if (statusFilter === "missing" && repo.available) return false;
        if (selectedProject === UNLINKED_PROJECT) {
          if (repo.projectMatchType !== "unlinked") return false;
        } else if (selectedProject && repo.resolvedProjectId !== selectedProject) return false;
        if (tagLower && !repo.tags.some((item) => item.toLowerCase() === tagLower)) {
          return false;
        }
        if (!q) return true;
        const hay = [
          repo.name,
          repo.ownerRepo,
          repo.path,
          repo.branch,
          repo.note,
          repo.resolvedProjectId ?? "",
          ...repo.tags,
        ]
          .join(" ")
          .toLowerCase()
          .replaceAll("\\", "/");
        return hay.includes(q);
      })
      .sort((a, b) => compareRepos(a, b, sort));
  }, [
    status,
    repoFilter,
    source,
    sort,
    searchQuery,
    statusFilter,
    selectedTag,
    selectedProject,
    taskByRepo,
  ]);

  useEffect(() => {
    for (const task of status?.tasks ?? []) {
      if (task.kind !== "clone" || task.running || !startedClones.current.delete(task.id)) continue;
      if (task.repoId) notifyToast(task.path + " · " + task.message);
    }
  }, [status?.tasks]);
  const cloneTasks =
    status?.tasks.filter(
      (task) =>
        task.kind === "clone" && !hiddenClones.includes(task.id) && (!task.repoId || task.running),
    ) || [];

  const hasActiveFilters = Boolean(repoFilter) ||
    source !== "all" ||
    Boolean(searchQuery.trim()) ||
    statusFilter !== "all" ||
    Boolean(selectedTag) ||
    Boolean(selectedProject);

  const cliStatusText = !status
    ? ""
    : status.ghAvailable && status.ghAuthenticated
      ? `${status.ghVersion} · 已登录`
      : status.ghAvailable
        ? `${status.ghVersion || "gh"} · 未登录（使用本机 Git 认证）`
        : "未检测到 gh（使用本机 Git）";

  return (
    <div className="flex min-w-0 flex-col gap-4" aria-label="本地 Git 仓库管理">
      {stale && (
        <Alert>
          <AlertTitle>{status ? "刷新失败，正在显示上次数据" : "加载失败"}</AlertTitle>
          <AlertDescription className="break-all">
            {stale}
            <Button variant="outline" onClick={() => void refresh()}>
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {status?.projectsError && (
        <Alert>
          <AlertTitle>项目列表读取失败</AlertTitle>
          <AlertDescription className="break-all">
            {status.projectsError}
            <Button variant="outline" onClick={() => void refresh()}>重试</Button>
          </AlertDescription>
        </Alert>
      )}
      {report && (
        <Alert>
          <AlertTitle>扫描结果</AlertTitle>
          <AlertDescription className="max-h-56 overflow-auto whitespace-pre-wrap break-all">
            {report}
            <Button variant="outline" onClick={() => setReport("")}>
              关闭
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert>
          <AlertTitle>操作未完成</AlertTitle>
          <AlertDescription className="break-all">{error}</AlertDescription>
        </Alert>
      )}

      {!status && stale ? null : !status ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-9 w-64 rounded-lg" />
          <Skeleton className="h-48 w-full rounded-xl" />
        </div>
      ) : (
        <>
          {activeTab !== "settings" &&
            (status.readOnly || !status.ghAvailable || !status.ghAuthenticated) && (
              <div className="text-xs text-muted-foreground">
                {[
                  status.readOnly && "Agent 只读",
                  !status.ghAvailable
                    ? "未检测到 GitHub CLI"
                    : !status.ghAuthenticated && "GitHub CLI 未登录",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            )}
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
                {task.running && task.cancellable && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={() => taskAction("cancelTask", { id: task.id })}
                  >
                    取消克隆
                  </Button>
                )}
                {!task.running && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="收起克隆结果"
                    onClick={() => setHiddenClones((ids) => [...ids, task.id])}
                  >
                    <X />
                  </Button>
                )}
                {task.recover && (
                  <Button
                    disabled={pending}
                    size="sm"
                    onClick={() =>
                      void handleAddRepo({
                        path: task.path,
                        tags: task.tags,
                        note: task.note,
                        projectId: task.projectId,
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
                <TabsTrigger value="settings">设置</TabsTrigger>
              </TabsList>

              {activeTab === "repos" && status.repos.length > 0 && (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"
                  aria-live="polite"
                >
                  <span>
                    {availableCount} 个可用仓库 · {status.tags.length} 个标签
                    {status.lastScannedAt ? ` · 最近扫描 ${formatTime(status.lastScannedAt)}` : ""}
                  </span>
                  {filteredRepos.length !== status.repos.length && (
                    <span>
                      已显示 {filteredRepos.length} / {status.repos.length}
                    </span>
                  )}
                </div>
              )}
              {activeTab === "repos" && (
                <div className="flex w-full flex-wrap items-center gap-2">
                  {status.repos.length > 0 && (
                    <>
                      <div className="relative min-w-0 flex-[1_1_15rem] max-md:basis-full">
                        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          className="h-8 pr-8 pl-8 text-xs"
                          value={searchQuery}
                          aria-label="搜索仓库"
                          placeholder="搜索仓库、分支、路径、标签或备注"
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

                      <CatalogMenu<StatusFilter>
                        label="状态"
                        value={statusFilter}
                        active={statusFilter !== "all"}
                        onSelect={setStatusFilter}
                        options={[
                          ["all", "全部状态"],
                          ["available", "可用 (" + availableCount + ")"],
                          ["updates", "可更新 (" + updateCount + ")"],
                          ["missing", "路径失联 (" + missingCount + ")"],
                        ]}
                      />
                      <CatalogMenu<typeof source>
                        label="来源"
                        value={source}
                        active={source !== "all"}
                        onSelect={setSource}
                        options={[
                          ["all", "全部来源"],
                          ["manual", "手动登记"],
                          ["scan", "目录扫描"],
                        ]}
                      />
                      {(projects.length > 0 || selectedProject) && (
                        <CatalogMenu<string>
                          label="项目"
                          value={selectedProject}
                          active={!!selectedProject}
                          onSelect={setSelectedProject}
                          options={[
                            ["", "全部项目"],
                            [UNLINKED_PROJECT, "未关联项目"],
                            ...(selectedProject &&
                            selectedProject !== UNLINKED_PROJECT &&
                            !projects.some((item) => item.id === selectedProject)
                              ? ([[selectedProject, selectedProject]] as [string, string][])
                              : []),
                            ...projects.map((ws): [string, string] => [ws.id, ws.name]),
                          ]}
                        />
                      )}
                      {(status.tags.length > 0 || selectedTag) && (
                        <CatalogMenu<string>
                          label="标签"
                          value={selectedTag}
                          active={!!selectedTag}
                          onSelect={setSelectedTag}
                          options={[
                            ["", "全部标签"],
                            ...status.tags.map(({ tag, count }): [string, string] => [
                              tag,
                              tag + " (" + count + ")",
                            ]),
                          ]}
                        />
                      )}
                      <MobileSort sort={sort} onSort={changeSort} />
                      {hasActiveFilters && (
                        <Button variant="ghost" size="sm" onClick={clearFilters}>
                          重置
                        </Button>
                      )}
                    </>
                  )}
                  <div className="ml-auto flex flex-wrap items-center gap-1.5">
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
                            克隆 Git 仓库
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => setAddRepoOpen(true)}>
                            <Plus />
                            登记单个本地仓库
                          </DropdownMenuItem>
                        </DropdownMenuGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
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

            <TabsContent value="repos" className="mt-1 flex flex-col gap-3">
              {status.repos.length === 0 ? (
                <Empty className="rounded-xl border bg-card py-12">
                  <EmptyHeader>
                    <EmptyTitle>尚未索引任何本地 Git 仓库</EmptyTitle>
                    <EmptyDescription>
                      添加扫描目录自动发现本机仓库，或直接克隆 Git 仓库、登记单个本地路径。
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
                        克隆 Git 仓库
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
                  {filteredRepos.length === 0 ? (
                    <Empty className="rounded-xl border bg-card py-10">
                      <EmptyHeader>
                        <EmptyTitle>没有匹配的仓库</EmptyTitle>
                        <EmptyDescription>当前搜索或筛选条件下未找到本地仓库。</EmptyDescription>
                      </EmptyHeader>
                      {hasActiveFilters && (
                        <EmptyContent>
                          <Button variant="outline" size="sm" onClick={clearFilters}>
                            重置筛选条件
                          </Button>
                        </EmptyContent>
                      )}
                    </Empty>
                  ) : (
                    <div className="rounded-lg border bg-card [&>[data-slot=table-container]]:overflow-visible">
                      <Table
                        aria-label="本地仓库"
                        className="table-fixed max-md:block md:[&_td]:py-1.5"
                      >
                        <CatalogHeader sort={sort} onSort={changeSort} />
                        <TableBody className="max-md:block">
                          {filteredRepos.map((repo) => (
                            <RepoRow
                              directory={displayDirectory(repo, status.roots)}
                              key={repo.id}
                              repo={repo}
                              projectName={projects.find((p) => p.id === repo.resolvedProjectId)?.name}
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
                        </TableBody>
                      </Table>
                    </div>
                  )}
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

            <TabsContent value="settings" keepMounted>
              <Settings status={status} cli={cliStatusText} refresh={refresh} />
            </TabsContent>
          </Tabs>

          <DialogErrorContext.Provider value={dialogError}>
            {addRootOpen && (
              <AddRootDialog
                open={addRootOpen}
                defaultDepth={status.defaultScanDepth}
                pending={pending}
                onOpenChange={closeDialog}
                onSubmit={handleAddRoot}
              />
            )}

            {addRepoOpen && (
              <AddRepoDialog
                open={addRepoOpen}
                projects={projects}
                projectsError={status.projectsError}
                defaultProjectId={defaultProjectId}
                pending={pending}
                onOpenChange={closeDialog}
                onSubmit={handleAddRepo}
              />
            )}

            {cloneOpen && (
              <CloneRepoDialog
                open={cloneOpen}
                roots={status.roots}
                repos={status.repos}
                projects={projects}
                projectsError={status.projectsError}
                defaultProjectId={defaultProjectId}
                ghAvailable={status.ghAvailable}
                ghAuthenticated={status.ghAuthenticated}
                ghVersion={status.ghVersion}
                pending={pending}
                onOpenChange={closeDialog}
                onClone={handleCloneRepo}
              />
            )}

            {editingRepo && (
              <EditRepoDialog
                latest={status.repos.find((item) => item.id === editingRepo?.id)}
                repo={editingRepo}
                allTags={status.tags}
                projects={projects}
                projectsError={status.projectsError}
                pending={pending}
                onClose={closeDialog}
                onSave={handleUpdateRepo}
              />
            )}

            <ConfirmRemoveRepoDialog
              repo={removingRepo}
              pending={pending}
              onClose={closeDialog}
              onConfirm={handleRemoveRepo}
            />

            {removingRoot && (
              <ConfirmRemoveRootDialog
                root={removingRoot}
                pending={pending}
                onClose={closeDialog}
                onConfirm={handleRemoveRoot}
              />
            )}
          </DialogErrorContext.Provider>
        </>
      )}
    </div>
  );
}
