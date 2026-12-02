import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Copy,
  Download,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import type { PluginWebModule, PluginWebSDK } from "@moon/plugin-sdk";
import "./scope.css";

export default function createPlugin(sdk: PluginWebSDK): PluginWebModule {
  const { Alert, AlertDescription, AlertTitle, Badge, Button, Input, Skeleton, Switch } = sdk.ui;

  const id = "git-repos";

  type GitReposConfig = {
    defaultScanDepth: number;
    readOnly: boolean;
  };

  type RootItem = {
    id: string;
    path: string;
    maxDepth: number;
    addedAt: string;
    repoCount: number;
  };

  type RepoItem = {
    id: string;
    path: string;
    name: string;
    remoteUrl: string;
    ownerRepo: string;
    branch: string;
    tags: string[];
    note: string;
    source: "scan" | "manual";
    rootId: string | null;
    available: boolean;
    lastScannedAt: string;
    updatedAt: string;
  };

  type TagSummary = {
    tag: string;
    count: number;
  };

  type ToolItem = {
    name: string;
    description: string;
    effect: "read" | "write";
    destructive: boolean;
    enabled: boolean;
  };

  type GitReposStatus = {
    tasks: RepoTask[];
    defaultScanDepth: number;
    readOnly: boolean;
    ghAvailable: boolean;
    ghAuthenticated: boolean;
    ghVersion: string;
    lastScannedAt: string | null;
    roots: RootItem[];
    repos: RepoItem[];
    tags: TagSummary[];
    tools: ToolItem[];
  };

  type ScanSummary = {
    scannedRoots: number;
    totalRepos: number;
    availableRepos: number;
    added: number;
    updated: number;
    missing: number;
    truncated: boolean;
    errors: { rootPath: string; error: string }[];
    scannedAt: string;
  };

  type AddRootResult = {
    root: RootItem;
    existed: boolean;
    added: number;
    updated: number;
    missing: number;
    truncated: boolean;
  };

  type RepoTask = {
    id: string;
    kind: "clone" | "check" | "pull";
    path: string;
    repoId: string;
    running: boolean;
    message: string;
    checkedAt: string;
    branch: string;
    canPull: boolean;
    behind: number;
    recover: boolean;
    tags: string[];
    note: string;
  };

  const defaultConfig: GitReposConfig = {
    defaultScanDepth: 3,
    readOnly: false,
  };

  const normalizeConfig = (raw: unknown): GitReposConfig => {
    let parsed = raw;
    if (typeof raw === "string") {
      try {
        parsed = JSON.parse(raw);
      } catch {
        return defaultConfig;
      }
    }
    if (!parsed || typeof parsed !== "object") return defaultConfig;
    const record = parsed as Record<string, unknown>;
    const depth =
      typeof record.defaultScanDepth === "number" &&
      record.defaultScanDepth >= 1 &&
      record.defaultScanDepth <= 6
        ? Math.trunc(record.defaultScanDepth)
        : 3;
    return {
      defaultScanDepth: depth,
      readOnly: Boolean(record.readOnly),
    };
  };

  const invoke = <T,>(operation: string, input: object, signal?: AbortSignal) =>
    sdk.call<{ value: T }>(operation, input, undefined, signal);

  const parseTagInput = (raw: string) =>
    raw
      .split(/[,，\n]+/)
      .map((item) => item.trim())
      .filter(Boolean);

  const formatTime = (iso: string | null) => {
    if (!iso) return "";
    try {
      return new Date(iso).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return iso;
    }
  };

  const deriveFolderName = (repoUrl: string) => {
    const trimmed = repoUrl.trim();
    if (!trimmed) return "";
    const cleaned = trimmed.replace(/\.git$/i, "").replace(/[\\/]+$/, "");
    const segment =
      cleaned
        .split(/[/:\\]/)
        .filter(Boolean)
        .pop() || "";
    if (!segment || segment === "." || segment === "..") return "";
    return segment;
  };

  const previewTargetPath = (parentDir: string, folderName: string) => {
    const base = parentDir.trim().replace(/[\\/]+$/, "");
    const folder = folderName.trim();
    if (!base || !folder) return "";
    const sep = base.includes("\\") ? "\\" : "/";
    return `${base}${sep}${folder}`;
  };

  function CloneRepoForm({
    roots,
    ghAvailable,
    ghAuthenticated,
    ghVersion,
    pending,
    onPickParentDir,
    onClone,
    onClose,
  }: {
    roots: RootItem[];
    ghAvailable: boolean;
    ghAuthenticated: boolean;
    ghVersion: string;
    pending: boolean;
    onPickParentDir: (setter: (value: string) => void) => void;
    onClone: (input: {
      repo: string;
      parentDir: string;
      folderName: string;
      tags: string[];
      note: string;
    }) => Promise<boolean>;
    onClose?: () => void;
  }) {
    const [repo, setRepo] = useState("");
    const [parentDir, setParentDir] = useState(roots[0]?.path || "");
    const [folderName, setFolderName] = useState("");
    const [tagsInput, setTagsInput] = useState("");
    const [noteInput, setNoteInput] = useState("");

    const effectiveParent = parentDir || roots[0]?.path || "";
    const derivedFolder = deriveFolderName(repo);
    const effectiveFolder = folderName.trim() || derivedFolder;
    const finalPath = previewTargetPath(effectiveParent, effectiveFolder);

    const submitClone = async () => {
      if (!repo.trim() || !effectiveParent.trim()) return;
      const res = await onClone({
        repo: repo.trim(),
        parentDir: effectiveParent.trim(),
        folderName: folderName.trim(),
        tags: parseTagInput(tagsInput),
        note: noteInput.trim(),
      });
      if (res) {
        setRepo("");
        setFolderName("");
        setTagsInput("");
        setNoteInput("");
        onClose?.();
      }
    };

    const cliLabel =
      ghAvailable && ghAuthenticated
        ? `${ghVersion} · 已登录`
        : ghAvailable
          ? "gh 未登录（公开仓库自动使用 git；私有仓库请先 gh auth login）"
          : "未检测到 gh（公开仓库使用 git clone）";

    return (
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-2">
          <Input
            className="h-8 font-mono text-xs"
            value={repo}
            disabled={pending}
            placeholder="owner/repo 或 GitHub 仓库地址"
            onChange={(e) => {
              setRepo(e.target.value);
            }}
          />

          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="h-8 min-w-[200px] flex-1 font-mono text-xs"
              value={effectiveParent}
              disabled={pending}
              placeholder="存放到的本地父目录路径"
              onChange={(e) => {
                setParentDir(e.target.value);
              }}
            />
            <Button
              variant="outline"
              className="h-8 text-xs"
              disabled={pending}
              onClick={() => onPickParentDir(setParentDir)}
            >
              <FolderOpen className="size-3.5" />
              浏览
            </Button>
          </div>

          {roots.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {roots.map((root) => {
                const selected = effectiveParent.trim().toLowerCase() === root.path.toLowerCase();
                return (
                  <Badge
                    key={root.id}
                    variant={selected ? "default" : "secondary"}
                    className="max-w-full cursor-pointer font-mono text-[11px] font-normal"
                    onClick={() => {
                      setParentDir(root.path);
                    }}
                  >
                    <span className="truncate">{root.path}</span>
                  </Badge>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="h-8 min-w-[140px] flex-1 font-mono text-xs"
              value={folderName}
              disabled={pending}
              placeholder={derivedFolder ? `目录名（默认 ${derivedFolder}）` : "目录名（可选）"}
              onChange={(e) => {
                setFolderName(e.target.value);
              }}
            />
            <Input
              className="h-8 min-w-[140px] flex-1 text-xs"
              value={tagsInput}
              disabled={pending}
              placeholder="初始标签（逗号分隔，可选）"
              onChange={(e) => setTagsInput(e.target.value)}
            />
            <Input
              className="h-8 min-w-[140px] flex-1 text-xs"
              value={noteInput}
              disabled={pending}
              placeholder="备注（可选）"
              onChange={(e) => setNoteInput(e.target.value)}
            />
          </div>
        </div>

        {finalPath && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-md bg-muted/50 px-2.5 py-1.5 text-xs">
            <span className="shrink-0 text-muted-foreground">落盘路径</span>
            <span className="min-w-0 font-mono break-all">{finalPath}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-[11px] text-muted-foreground">{cliLabel}</span>
          <div className="flex flex-wrap items-center gap-2">
            {onClose && (
              <Button variant="ghost" className="h-8 text-xs" disabled={pending} onClick={onClose}>
                收起
              </Button>
            )}
            <Button
              className="h-8 text-xs"
              disabled={pending || !repo.trim() || !effectiveParent.trim()}
              onClick={() => void submitClone()}
            >
              <Download className="size-3.5" />
              克隆并登记
            </Button>
          </div>
        </div>
      </div>
    );
  }

  function RepoRow({
    repo,
    pending,
    copiedId,
    task,
    onTask,
    onCopy,
    onUpdate,
    onRemove,
  }: {
    repo: RepoItem;
    pending: boolean;
    copiedId: string;
    task?: RepoTask;
    onTask: (operation: string, input: object) => void;
    onCopy: (repo: RepoItem) => void;
    onUpdate: (repo: RepoItem, patch: { tags?: string[]; note?: string }) => Promise<void>;
    onRemove: (repo: RepoItem) => void;
  }) {
    const [tagDraft, setTagDraft] = useState("");
    const [editingNote, setEditingNote] = useState(false);
    const [noteDraft, setNoteDraft] = useState(repo.note);

    const startEditingNote = () => {
      setNoteDraft(repo.note);
      setEditingNote(true);
    };

    const addTagsFromDraft = async () => {
      const incoming = parseTagInput(tagDraft);
      if (incoming.length === 0) return;
      const existingLower = new Set(repo.tags.map((t) => t.toLowerCase()));
      const merged = [...repo.tags];
      for (const tag of incoming) {
        if (!existingLower.has(tag.toLowerCase())) {
          existingLower.add(tag.toLowerCase());
          merged.push(tag);
        }
      }
      setTagDraft("");
      await onUpdate(repo, { tags: merged });
    };

    const removeTag = async (target: string) => {
      const next = repo.tags.filter((t) => t.toLowerCase() !== target.toLowerCase());
      await onUpdate(repo, { tags: next });
    };

    const saveNote = async () => {
      const trimmed = noteDraft.trim();
      setEditingNote(false);
      if (trimmed === repo.note) return;
      await onUpdate(repo, { note: trimmed });
    };

    return (
      <div className="flex flex-col gap-2 py-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-medium">{repo.name}</span>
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
            </div>
            <div className="mt-1 flex items-center gap-1.5 font-mono text-xs text-muted-foreground">
              <span className="min-w-0 break-all">{repo.path}</span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={pending}
              onClick={() => onCopy(repo)}
            >
              {copiedId === repo.id ? (
                <Check className="size-3.5" />
              ) : (
                <Copy className="size-3.5" />
              )}
              {copiedId === repo.id ? "已复制" : "复制路径"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
              disabled={pending}
              title="从索引移出（不删除磁盘文件）"
              onClick={() => onRemove(repo)}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Button
            size="sm"
            variant="outline"
            disabled={pending || !repo.available || task?.running}
            onClick={() => onTask("checkUpdates", { id: repo.id })}
          >
            检查更新
          </Button>
          {task && (
            <span role="status" className="break-all text-muted-foreground">
              {task.message}
              {task.checkedAt && " · " + task.branch + " · " + formatTime(task.checkedAt)}
            </span>
          )}
          {task?.canPull && (
            <Button
              size="sm"
              disabled={pending || !repo.available || task.running}
              onClick={() => onTask("pullUpdates", { id: repo.id, checkId: task.id })}
            >
              拉取更新
            </Button>
          )}
          {task?.running && (
            <Button size="sm" variant="ghost" onClick={() => onTask("cancelTask", { id: task.id })}>
              取消
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {repo.tags.map((tag) => (
            <Badge key={tag} variant="secondary" className="gap-1 pr-1 font-normal">
              <span>{tag}</span>
              <button
                type="button"
                disabled={pending}
                aria-label={`移除标签 ${tag}`}
                className="rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                onClick={() => void removeTag(tag)}
              >
                <X className="size-3" />
              </button>
            </Badge>
          ))}
          <div className="flex items-center gap-1">
            <Input
              className="h-6 w-32 px-2 text-xs"
              value={tagDraft}
              disabled={pending}
              placeholder="+ 添加标签"
              onChange={(e) => setTagDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void addTagsFromDraft();
                }
              }}
            />
            {tagDraft.trim() && (
              <Button
                variant="outline"
                size="sm"
                className="h-6 px-2 text-xs"
                disabled={pending}
                onClick={() => void addTagsFromDraft()}
              >
                添加
              </Button>
            )}
          </div>
        </div>

        {editingNote ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Input
              className="h-7 min-w-0 flex-1 text-xs"
              value={noteDraft}
              disabled={pending}
              placeholder="输入备注"
              onChange={(e) => setNoteDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void saveNote();
                } else if (e.key === "Escape") {
                  setNoteDraft(repo.note);
                  setEditingNote(false);
                }
              }}
            />
            <Button
              size="sm"
              className="h-7 px-2.5 text-xs"
              disabled={pending}
              onClick={() => void saveNote()}
            >
              保存
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={pending}
              onClick={() => {
                setNoteDraft(repo.note);
                setEditingNote(false);
              }}
            >
              取消
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            {repo.note ? (
              <button
                type="button"
                className="text-left break-words hover:text-foreground"
                onClick={startEditingNote}
              >
                {repo.note}
              </button>
            ) : (
              <button
                type="button"
                className="text-muted-foreground/60 hover:text-foreground"
                onClick={startEditingNote}
              >
                + 添加备注
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  function Page() {
    const [status, setStatus] = useState<GitReposStatus | null>(null);
    const [savedConfig, setSavedConfig] = useState<GitReposConfig>(defaultConfig);
    const [defaultScanDepth, setDefaultScanDepth] = useState("3");
    const [readOnly, setReadOnly] = useState(false);

    const [rootPathInput, setRootPathInput] = useState("");
    const [rootDepthInput, setRootDepthInput] = useState("3");
    const [showClonePanel, setShowClonePanel] = useState(false);
    const [showAddRepo, setShowAddRepo] = useState(false);
    const [repoPathInput, setRepoPathInput] = useState("");
    const [repoTagsInput, setRepoTagsInput] = useState("");
    const [repoNoteInput, setRepoNoteInput] = useState("");

    const [searchQuery, setSearchQuery] = useState("");
    const [updatesOnly, setUpdatesOnly] = useState(false);
    const [selectedTag, setSelectedTag] = useState("");
    const [copiedId, setCopiedId] = useState("");

    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    const alive = useRef(true);
    const actionRef = useRef<AbortController | null>(null);

    const applyDraft = (cfg: GitReposConfig, nextStatus: GitReposStatus) => {
      setSavedConfig(cfg);
      setDefaultScanDepth(String(cfg.defaultScanDepth));
      setRootDepthInput(String(cfg.defaultScanDepth));
      setReadOnly(cfg.readOnly);
      setStatus(nextStatus);
    };

    const loadAll = async (signal?: AbortSignal) => {
      const [configuration, res] = await Promise.all([
        sdk.host.readConfiguration(signal),
        invoke<GitReposStatus>("status", {}, signal),
      ]);
      const descriptor = configuration;
      return {
        cfg: normalizeConfig(descriptor?.configuration),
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
      const load = (signal?: AbortSignal) =>
        Promise.all([
          sdk.host.readConfiguration(signal),
          invoke<GitReposStatus>("status", {}, signal),
        ]).then(([configuration, res]) => {
          if (signal?.aborted || !alive.current) return;
          const descriptor = configuration;
          applyDraft(normalizeConfig(descriptor?.configuration), res.value);
        });
      void load(ac.signal).catch((err) => {
        if (!ac.signal.aborted && alive.current) {
          setError(err instanceof Error ? err.message : String(err));
        }
      });
      const off = sdk.onEvent("catalog-changed", () => {
        void invoke<GitReposStatus>("status", {}, ac.signal)
          .then((res) => {
            if (!ac.signal.aborted) setStatus(res.value);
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
          if (!ac.signal.aborted) setStatus(result.value);
        } catch (error) {
          if (!ac.signal.aborted) setError(error instanceof Error ? error.message : String(error));
        } finally {
          if (!ac.signal.aborted) timer = setTimeout(poll, 1500);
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

    const handleAddRoot = () => {
      const trimmed = rootPathInput.trim();
      if (!trimmed) return;
      const depth = Math.max(1, Math.min(6, Math.trunc(Number(rootDepthInput) || 3)));
      void run(async (signal) => {
        const res = await invoke<AddRootResult>(
          "addRoot",
          { path: trimmed, maxDepth: depth, scanNow: true },
          signal,
        );
        if (!signal.aborted) setRootPathInput("");
        await refresh(signal);
        sdk.host.refresh();
        sdk.host.notify(
          `已扫描根目录：新增 ${res.value.added} 个、更新 ${res.value.updated} 个仓库`,
          { tone: "success" },
        );
      });
    };

    const handleRemoveRoot = (root: RootItem) => {
      void run(async (signal) => {
        await invoke("removeRoot", { id: root.id, removeRepos: false }, signal);
        await refresh(signal);
        sdk.host.refresh();
        sdk.host.notify("已移除扫描根目录（原有仓库记录已保留）", { tone: "success" });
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

    const registerLocalRepo = async (input: { path: string; tags: string[]; note: string }) => {
      const res = await run(async (signal) => {
        await invoke("addRepo", input, signal);
        await refresh(signal);
        sdk.host.refresh();
        sdk.host.notify("仓库已登记到列表", { tone: "success" });
        return true;
      });
      return Boolean(res);
    };

    const handleAddRepo = () => {
      const trimmed = repoPathInput.trim();
      if (!trimmed) return;
      void registerLocalRepo({
        path: trimmed,
        tags: parseTagInput(repoTagsInput),
        note: repoNoteInput.trim(),
      }).then((ok) => {
        if (ok && alive.current) {
          setRepoPathInput("");
          setRepoTagsInput("");
          setRepoNoteInput("");
          setShowAddRepo(false);
        }
      });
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
          return true;
        }),
      );

    const taskAction = (operation: string, input: object) => {
      void run(async (signal) => {
        await invoke(operation, input, signal);
        await refresh(signal);
      });
    };

    const handleUpdateRepo = async (repo: RepoItem, patch: { tags?: string[]; note?: string }) => {
      await run(async (signal) => {
        await invoke(
          "updateRepo",
          {
            id: repo.id,
            ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
            ...(patch.note !== undefined ? { note: patch.note } : {}),
          },
          signal,
        );
        await refresh(signal);
        sdk.host.refresh();
      });
    };

    const handleRemoveRepo = (repo: RepoItem) => {
      void run(async (signal) => {
        await invoke("removeRepo", { id: repo.id }, signal);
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

    const filteredRepos = useMemo(() => {
      if (!status) return [];
      const q = searchQuery.trim().toLowerCase();
      const tagLower = selectedTag.toLowerCase();
      return status.repos.filter((repo) => {
        if (updatesOnly && !(taskByRepo.get(repo.id)?.behind || 0)) return false;
        if (tagLower && !repo.tags.some((item) => item.toLowerCase() === tagLower)) {
          return false;
        }
        if (!q) return true;
        const hay = [repo.name, repo.ownerRepo, repo.path, repo.branch, repo.note, ...repo.tags]
          .join(" ")
          .toLowerCase();
        return hay.includes(q);
      });
    }, [status, searchQuery, selectedTag, updatesOnly, taskByRepo]);

    const availableCount = status ? status.repos.filter((repo) => repo.available).length : 0;
    const isEmpty = status !== null && status.repos.length === 0;

    const renderManualAddRepoBox = () => (
      <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="h-8 min-w-[200px] flex-1 font-mono text-xs"
            value={repoPathInput}
            disabled={pending}
            placeholder="单个本地 Git 仓库的绝对路径"
            onChange={(e) => setRepoPathInput(e.target.value)}
          />
          <Button
            variant="outline"
            className="h-8 text-xs"
            disabled={pending}
            onClick={() => pickDirectoryInto(setRepoPathInput)}
          >
            <FolderOpen className="size-3.5" />
            浏览
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="h-8 min-w-[140px] flex-1 text-xs"
            value={repoTagsInput}
            disabled={pending}
            placeholder="初始标签（逗号分隔，可选）"
            onChange={(e) => setRepoTagsInput(e.target.value)}
          />
          <Input
            className="h-8 min-w-[140px] flex-1 text-xs"
            value={repoNoteInput}
            disabled={pending}
            placeholder="备注（可选）"
            onChange={(e) => setRepoNoteInput(e.target.value)}
          />
          <Button
            className="h-8 text-xs"
            disabled={pending || !repoPathInput.trim()}
            onClick={handleAddRepo}
          >
            确认登记
          </Button>
        </div>
      </div>
    );

    const renderScanRootForm = () => (
      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="h-8 min-w-[180px] flex-1 font-mono text-xs"
          value={rootPathInput}
          disabled={pending}
          placeholder="存放多个本地仓库的父目录路径"
          onChange={(e) => setRootPathInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              handleAddRoot();
            }
          }}
        />
        <Input
          type="number"
          min={1}
          max={6}
          aria-label="扫描深度"
          title="最大扫描深度"
          className="h-8 w-16 font-mono text-xs"
          value={rootDepthInput}
          disabled={pending}
          onChange={(e) => setRootDepthInput(e.target.value)}
        />
        <Button
          variant="outline"
          className="h-8 text-xs"
          disabled={pending}
          onClick={() => pickDirectoryInto(setRootPathInput)}
        >
          <FolderOpen className="size-3.5" />
          浏览
        </Button>
        <Button
          className="h-8 text-xs"
          disabled={pending || !rootPathInput.trim()}
          onClick={handleAddRoot}
        >
          <FolderPlus className="size-3.5" />
          添加并扫描
        </Button>
      </div>
    );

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
            <Skeleton className="h-44 w-full rounded-xl" />
            <Skeleton className="h-32 w-full rounded-xl" />
          </div>
        ) : (
          <>
            {status.tasks
              .filter((task) => task.kind === "clone" && (!task.repoId || task.running))
              .map((task) => (
                <div
                  key={task.id}
                  role="status"
                  className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm"
                >
                  <span className="break-all">
                    {task.path} · {task.message}
                  </span>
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
                        void registerLocalRepo({
                          path: task.path,
                          tags: task.tags,
                          note: task.note,
                        })
                      }
                    >
                      登记该本地仓库
                    </Button>
                  )}
                </div>
              ))}
            {isEmpty ? (
              <div className="grid gap-4 lg:grid-cols-2">
                <section className="flex flex-col gap-3 rounded-xl border bg-card p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <FolderPlus className="size-4 text-muted-foreground" />
                      <span className="text-sm font-medium">扫描已有仓库</span>
                    </div>
                    <Badge variant="secondary" className="font-normal">
                      本地目录
                    </Badge>
                  </div>

                  {renderScanRootForm()}

                  {status.roots.length > 0 && (
                    <div className="flex flex-col divide-y border-t">
                      {status.roots.map((root) => (
                        <div key={root.id} className="flex items-center justify-between gap-2 py-2">
                          <span className="min-w-0 flex-1 font-mono text-xs break-all text-muted-foreground">
                            {root.path}
                          </span>
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              disabled={pending}
                              onClick={() => handleScan(root.id)}
                            >
                              <RefreshCw className="size-3.5" />
                              扫描
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
                              disabled={pending}
                              onClick={() => handleRemoveRoot(root)}
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="mt-auto border-t pt-3">
                    <button
                      type="button"
                      className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                      onClick={() => setShowAddRepo((v) => !v)}
                    >
                      <Plus className="size-3.5" />
                      登记单个本地仓库
                    </button>
                    {showAddRepo && <div className="mt-2">{renderManualAddRepoBox()}</div>}
                  </div>
                </section>

                <section className="flex flex-col gap-3 rounded-xl border bg-card p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Download className="size-4 text-muted-foreground" />
                      <span className="text-sm font-medium">克隆 GitHub 仓库</span>
                    </div>
                    <Badge variant="secondary" className="font-normal">
                      GitHub 地址
                    </Badge>
                  </div>

                  <CloneRepoForm
                    roots={status.roots}
                    ghAvailable={status.ghAvailable}
                    ghAuthenticated={status.ghAuthenticated}
                    ghVersion={status.ghVersion}
                    pending={pending}
                    onPickParentDir={pickDirectoryInto}
                    onClone={handleCloneRepo}
                  />
                </section>
              </div>
            ) : (
              <section className="flex flex-col gap-3 rounded-xl border bg-card p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">{availableCount} 个仓库</span>
                    <span className="text-xs text-muted-foreground">
                      {status.tags.length} 个标签
                      {status.lastScannedAt
                        ? ` · 最近扫描 ${formatTime(status.lastScannedAt)}`
                        : ""}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      className="h-8 text-xs"
                      disabled={pending}
                      onClick={() => setShowClonePanel((v) => !v)}
                    >
                      <Download className="size-3.5" />
                      克隆 GitHub 仓库
                    </Button>
                    <Button
                      variant="outline"
                      className="h-8 text-xs"
                      disabled={
                        pending ||
                        !availableCount ||
                        Boolean(status.tasks.some((task) => task.kind === "check" && task.running))
                      }
                      onClick={() => taskAction("checkAllUpdates", {})}
                    >
                      检查全部更新
                    </Button>
                    <Button
                      variant="outline"
                      className="h-8 text-xs"
                      disabled={pending || (!status.roots.length && !status.repos.length)}
                      onClick={() => handleScan()}
                    >
                      <RefreshCw className="size-3.5" />
                      刷新仓库
                    </Button>
                  </div>
                </div>

                {showClonePanel && (
                  <div className="rounded-lg border bg-muted/20 p-3">
                    <CloneRepoForm
                      roots={status.roots}
                      ghAvailable={status.ghAvailable}
                      ghAuthenticated={status.ghAuthenticated}
                      ghVersion={status.ghVersion}
                      pending={pending}
                      onPickParentDir={pickDirectoryInto}
                      onClone={handleCloneRepo}
                      onClose={() => setShowClonePanel(false)}
                    />
                  </div>
                )}

                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    className="h-8 pl-8 text-xs"
                    value={searchQuery}
                    placeholder="搜索仓库名、owner/repo、路径、标签或备注"
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                </div>

                {(updateCount > 0 || updatesOnly) && (
                  <Button
                    size="sm"
                    variant={updatesOnly ? "secondary" : "outline"}
                    className="self-start"
                    aria-pressed={updatesOnly}
                    onClick={() => setUpdatesOnly((value) => !value)}
                  >
                    仅看有更新（{updateCount}）
                  </Button>
                )}

                {status.tags.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Tag className="size-3.5 text-muted-foreground" />
                    <Badge
                      variant={selectedTag === "" ? "default" : "outline"}
                      className="cursor-pointer font-normal"
                      onClick={() => setSelectedTag("")}
                    >
                      全部 ({status.repos.length})
                    </Badge>
                    {status.tags.map((item) => {
                      const active = selectedTag.toLowerCase() === item.tag.toLowerCase();
                      return (
                        <Badge
                          key={item.tag}
                          variant={active ? "default" : "secondary"}
                          className="cursor-pointer font-normal"
                          onClick={() => setSelectedTag(active ? "" : item.tag)}
                        >
                          {item.tag}
                          <span className="ml-1 opacity-70">{item.count}</span>
                        </Badge>
                      );
                    })}
                  </div>
                )}

                {filteredRepos.length === 0 ? (
                  <div className="rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
                    当前筛选条件下没有匹配的仓库。
                  </div>
                ) : (
                  <div className="flex flex-col divide-y border-t">
                    {filteredRepos.map((repo) => (
                      <RepoRow
                        key={repo.id}
                        repo={repo}
                        pending={pending}
                        task={taskByRepo.get(repo.id)}
                        onTask={taskAction}
                        copiedId={copiedId}
                        onCopy={copyRepoPath}
                        onUpdate={handleUpdateRepo}
                        onRemove={handleRemoveRepo}
                      />
                    ))}
                  </div>
                )}
              </section>
            )}

            {!isEmpty && (
              <details className="group rounded-xl border bg-card">
                <summary className="flex cursor-pointer items-center justify-between px-4 py-3 text-xs font-medium text-muted-foreground select-none">
                  <span>扫描目录与本地登记（{status.roots.length} 个目录）</span>
                  <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" />
                </summary>
                <div className="flex flex-col gap-3 border-t p-4">
                  {renderScanRootForm()}

                  {status.roots.length > 0 && (
                    <div className="flex flex-col divide-y border-t">
                      {status.roots.map((root) => (
                        <div
                          key={root.id}
                          className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-mono text-xs break-all">{root.path}</div>
                            <div className="text-[11px] text-muted-foreground">
                              {root.repoCount} 个仓库 · 深度 {root.maxDepth}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              disabled={pending}
                              onClick={() => handleScan(root.id)}
                            >
                              <RefreshCw className="size-3.5" />
                              扫描
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
                              disabled={pending}
                              onClick={() => handleRemoveRoot(root)}
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="border-t pt-3">
                    <div className="flex items-center justify-between">
                      <button
                        type="button"
                        className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                        onClick={() => setShowAddRepo((v) => !v)}
                      >
                        <Plus className="size-3.5" />
                        手动登记单个本地仓库
                      </button>
                    </div>
                    {showAddRepo && <div className="mt-2">{renderManualAddRepoBox()}</div>}
                  </div>
                </div>
              </details>
            )}

            <details className="group rounded-xl border bg-card">
              <summary className="flex cursor-pointer items-center justify-between px-4 py-3 text-xs font-medium text-muted-foreground select-none">
                <span>
                  插件配置（默认深度 {savedConfig.defaultScanDepth}
                  {savedConfig.readOnly ? " · 只读" : ""}）
                </span>
                <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" />
              </summary>
              <div className="flex flex-col gap-3 border-t p-4">
                <div className="grid gap-x-4 gap-y-3 sm:grid-cols-[100px_minmax(0,1fr)] sm:items-center">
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

                  <label
                    htmlFor="git-repos-readonly"
                    className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                  >
                    Agent 只读
                  </label>
                  <div className="flex items-center gap-2">
                    <Switch
                      id="git-repos-readonly"
                      checked={readOnly}
                      onCheckedChange={setReadOnly}
                    />
                    <span className="text-xs text-muted-foreground">
                      开启后禁止 Agent 工具克隆、扫描或修改标签
                    </span>
                  </div>
                </div>

                {configDirty && (
                  <div className="flex justify-end">
                    <Button
                      className="h-8 text-xs"
                      disabled={pending || invalidDepth}
                      onClick={saveConfig}
                    >
                      保存配置
                    </Button>
                  </div>
                )}
              </div>
            </details>

            <details className="group rounded-xl border bg-card">
              <summary className="flex cursor-pointer items-center justify-between px-4 py-3 text-xs font-medium text-muted-foreground select-none">
                <span>Agent 可用工具（{status.tools.length}）</span>
                <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" />
              </summary>
              <div className="flex flex-col divide-y border-t px-4">
                {status.tools.map((tool) => (
                  <div key={tool.name} className="flex items-start justify-between gap-3 py-2.5">
                    <div className="min-w-0">
                      <div className="font-mono text-xs font-medium">{tool.name}</div>
                      <div className="text-xs text-muted-foreground">{tool.description}</div>
                    </div>
                    <Badge
                      variant={tool.enabled ? "secondary" : "outline"}
                      className="shrink-0 text-[11px]"
                    >
                      {tool.effect === "read" ? "只读" : tool.enabled ? "写入" : "已禁用"}
                    </Badge>
                  </div>
                ))}
              </div>
            </details>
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
