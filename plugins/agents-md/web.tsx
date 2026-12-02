import { bindSdk } from "./sdk-bridge";
import type { PluginWebSDK } from "@moon/plugin-sdk";
import "./scope.css";
import { ButtonPrimitive } from "./sdk-bridge";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Copy,
  ExternalLink,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Alert, AlertDescription, AlertTitle } from "./sdk-bridge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./sdk-bridge";
import { Button } from "./sdk-bridge";
import { Checkbox } from "./sdk-bridge";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "./sdk-bridge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./sdk-bridge";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "./sdk-bridge";
import { Input } from "./sdk-bridge";
import { notifyToast } from "./sdk-bridge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./sdk-bridge";
import { Skeleton } from "./sdk-bridge";
import {
  Table,
  TableBody,
  TableCell,
  TableCellText,
  TableHead,
  TableHeader,
  TableRow,
} from "./sdk-bridge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./sdk-bridge";
import { MarkdownEditor } from "./sdk-bridge";
import { ReadOnlyPatch } from "./sdk-bridge";
import type { PluginPageProps, PluginWebModule } from "@moon/plugin-sdk";
import { callPlugin } from "./sdk-bridge";
import { profileLocalStorage } from "./sdk-bridge";
import type {
  AgentsMdStatus,
  AgentsProjectDetail,
  AgentsProjectStatus,
  AgentsProjectSummary,
  AgentsReplacePreview,
  AgentsReplaceResult,
  AgentsSnippet,
  AgentsTemplate,
} from "./types";

const DEFAULT_PAGE_SIZE = 10;
const LAST_PUBLICATION = "agents-md:last-publication";

const PUBLICATION_OUTCOME = {
  pending: "尚未开始",
  created: "已新建",
  replaced: "已更新",
  conflict: "目标有变化",
  failed: "写入失败",
  stopped: "已停止",
  unknown: "待核对",
} satisfies Record<AgentsReplaceResult["results"][number]["outcome"], string>;

const STATUS_META: Record<AgentsProjectStatus, { label: string; dotClass: string }> = {
  synced: { label: "已同步", dotClass: "bg-emerald-500" },
  outdated: { label: "有更新", dotClass: "bg-amber-500" },
  drifted: { label: "已偏离", dotClass: "bg-orange-500" },
  unbound: { label: "未绑定", dotClass: "bg-muted-foreground/60" },
  missing: { label: "缺失", dotClass: "bg-muted-foreground/40" },
  unavailable: { label: "不可访问", dotClass: "bg-destructive" },
};

const invoke = async <T,>(name: string, input: object, signal?: AbortSignal): Promise<T> =>
  (await callPlugin<{ value: T }>("agents-md", name, input, undefined, signal)).value;

const errorMessage = (reason: unknown) =>
  reason instanceof Error ? reason.message : "操作未确认，请重新读取。";

const createId = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `id-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

function renderTemplateText(snippets: AgentsSnippet[], snippetIds: string[]) {
  const byId = new Map(snippets.map((item) => [item.id, item]));
  const parts: string[] = [];
  for (const id of snippetIds) {
    const body = byId.get(id)?.content.replace(/\r\n/g, "\n").trim();
    if (body) parts.push(body);
  }
  return parts.length ? `${parts.join("\n\n")}\n` : "";
}

function snippetSummary(content: string, title: string) {
  const normalizedTitle = title
    .trim()
    .replace(/(?:规范|规则)$/, "")
    .trim();
  const lines = content
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/^---+$/.test(line) && !/^```/.test(line));

  if (lines.length > 1 && /^#{1,6}\s+/.test(lines[0])) {
    const heading = lines[0]
      .replace(/^#{1,6}\s+/, "")
      .replace(/(?:规范|规则)$/, "")
      .trim();
    if (heading === normalizedTitle) lines.shift();
  }

  return lines
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/, "")
        .replace(/^>\s*/, "")
        .replace(/^[-*+]\s+/, "")
        .replace(/^\d+\.\s+/, "")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/__([^_]+)__/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .trim(),
    )
    .filter(Boolean)
    .join(" ");
}

function canPreviewSync(project: { status: AgentsProjectStatus }) {
  return ["synced", "outdated", "drifted"].includes(project.status);
}

function useRetainedValue<T>(value: T | null): T | null {
  const [retained, setRetained] = useState(() => value);
  if (value !== null && !Object.is(value, retained)) setRetained(() => value);
  return value ?? retained;
}

function DataTablePagination({
  summary,
  page,
  totalPages,
  pageSize,
  onPageChange,
  onPageSizeChange,
  label,
}: {
  summary: string;
  page: number;
  totalPages: number;
  pageSize: number;
  onPageChange: (next: number) => void;
  onPageSizeChange: (next: number) => void;
  label: string;
}) {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3 px-1 text-xs text-muted-foreground"
      aria-label={label}
    >
      <div className="tabular-nums">{summary}</div>
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-2">
          <span>每页</span>
          <Select
            value={String(pageSize)}
            onValueChange={(next) => {
              onPageSizeChange(Number(next));
              onPageChange(1);
            }}
          >
            <SelectTrigger aria-label="每页显示条数" className="w-[68px] text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value="10">10</SelectItem>
              <SelectItem value="20">20</SelectItem>
              <SelectItem value="50">50</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <span className="tabular-nums">
          第 {page} / {totalPages} 页
        </span>

        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon"
            aria-label="第一页"
            disabled={page <= 1}
            onClick={() => onPageChange(1)}
          >
            <ChevronsLeft className="size-4" />
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label="上一页"
            disabled={page <= 1}
            onClick={() => onPageChange(Math.max(1, page - 1))}
          >
            <ChevronLeft className="size-4" />
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label="下一页"
            disabled={page >= totalPages}
            onClick={() => onPageChange(Math.min(totalPages, page + 1))}
          >
            <ChevronRight className="size-4" />
          </Button>
          <Button
            variant="outline"
            size="icon"
            aria-label="最后一页"
            disabled={page >= totalPages}
            onClick={() => onPageChange(totalPages)}
          >
            <ChevronsRight className="size-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}

function RuleMarkdown({ content }: { content: string }) {
  if (!content.trim()) {
    return <span className="text-sm text-muted-foreground">暂无正文</span>;
  }
  return (
    <div className="min-w-0 space-y-2 text-sm leading-5 [overflow-wrap:anywhere] select-text [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold [&_:is(td,th)]:border [&_:is(td,th)]:px-2 [&_:is(ul,ol)]:pl-5 [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_code]:font-mono [&_code]:text-xs [&_h1]:text-base [&_h2]:text-sm [&_h3]:text-sm [&_li+li]:mt-1 [&_ol]:list-decimal [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-2 [&_table]:block [&_table]:overflow-x-auto [&_ul]:list-disc">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
    </div>
  );
}

type DeleteTarget =
  | { kind: "template"; template: AgentsTemplate; projectCount: number }
  | {
      kind: "snippet";
      snippet: AgentsSnippet;
      templateCount: number;
      projectCount: number;
    };

export function Page({ openPlugin }: PluginPageProps) {
  const [value, setValue] = useState<AgentsMdStatus>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [activeTab, setActiveTab] = useState<"templates" | "snippets" | "projects">("templates");

  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | AgentsProjectStatus>("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [snippetPage, setSnippetPage] = useState(1);
  const [snippetPageSize, setSnippetPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);

  const [snippetDialogOpen, setSnippetDialogOpen] = useState(false);
  const [editingSnippetId, setEditingSnippetId] = useState<string | null>(null);
  const [snippetName, setSnippetName] = useState("");
  const [snippetContent, setSnippetContent] = useState("");
  const [previewSnippet, setPreviewSnippet] = useState<AgentsSnippet | null>(null);

  const [templateDialogOpen, setTemplateDialogOpen] = useState(false);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [templateName, setTemplateName] = useState("");
  const [templateSnippetIds, setTemplateSnippetIds] = useState<string[]>([]);

  const [previewTemplate, setPreviewTemplate] = useState<AgentsTemplate | null>(null);
  const [copiedPreview, setCopiedPreview] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);

  const [applyTemplateTarget, setApplyTemplateTarget] = useState<AgentsTemplate | null>(null);
  const [applyProjectPaths, setApplyProjectPaths] = useState<string[]>([]);

  const [batchApplyDialogOpen, setBatchApplyDialogOpen] = useState(false);
  const [batchTemplateId, setBatchTemplateId] = useState("");

  const [inspectProject, setInspectProject] = useState<AgentsProjectSummary | null>(null);
  const [inspectDetail, setInspectDetail] = useState<AgentsProjectDetail | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState("");
  const [inspectTab, setInspectTab] = useState<"diff" | "full" | "source">("diff");

  const [syncPreview, setSyncPreview] = useState<
    (AgentsReplacePreview & { revision: number }) | null
  >(null);
  const [lastPublication, setLastPublication] = useState(
    () => profileLocalStorage.getItem(LAST_PUBLICATION) ?? "",
  );
  const [publicationResult, setPublicationResult] = useState<AgentsReplaceResult | null>(null);

  const lifetime = useRef<AbortController | null>(null);
  const busy = useRef(false);

  const applyStatus = (next: AgentsMdStatus) => {
    setValue(next);
    const valid = new Set(
      next.projects.filter((item) => item.status !== "unavailable").map((item) => item.path),
    );
    setSelectedPaths((prev) => prev.filter((item) => valid.has(item)));
  };

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void invoke<AgentsMdStatus>("status", {}, controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) applyStatus(next);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(errorMessage(reason));
      });
    return () => {
      controller.abort();
      lifetime.current = null;
    };
  }, []);

  const run = async (action: (signal: AbortSignal) => Promise<void>) => {
    const controller = lifetime.current;
    if (!controller || controller.signal.aborted || busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      await action(controller.signal);
    } catch (reason) {
      if (!controller.signal.aborted) setError(errorMessage(reason));
    } finally {
      busy.current = false;
      if (!controller.signal.aborted) setPending(false);
    }
  };

  const refresh = (silent = false) =>
    void run(async (signal) => {
      const next = await invoke<AgentsMdStatus>("status", {}, signal);
      if (!signal.aborted) {
        applyStatus(next);
        if (!silent) notifyToast("已刷新状态", { tone: "success" });
      }
    });

  const snippetMap = useMemo(
    () => new Map((value?.snippets || []).map((item) => [item.id, item])),
    [value],
  );

  const snippetUsage = useMemo(() => {
    const templates = new Map<string, number>();
    const projects = new Map<string, number>();
    for (const tpl of value?.templates || []) {
      for (const id of tpl.snippetIds) {
        templates.set(id, (templates.get(id) ?? 0) + 1);
      }
    }
    for (const proj of value?.projects || []) {
      for (const id of proj.snippetIds) {
        projects.set(id, (projects.get(id) ?? 0) + 1);
      }
    }
    return { templates, projects };
  }, [value]);

  const templateProjectCount = useMemo(() => {
    const counts = new Map<string, number>();
    for (const proj of value?.projects || []) {
      if (proj.templateId) {
        counts.set(proj.templateId, (counts.get(proj.templateId) ?? 0) + 1);
      }
    }
    return counts;
  }, [value]);

  const outdatedProjects = useMemo(
    () => (value?.projects || []).filter((item) => item.status === "outdated"),
    [value],
  );

  const attentionProjectCount = useMemo(
    () =>
      (value?.projects || []).filter(
        (item) => item.status === "outdated" || item.status === "drifted",
      ).length,
    [value],
  );

  const availableProjects = useMemo(
    () => (value?.projects || []).filter((item) => item.status !== "unavailable"),
    [value],
  );

  const filteredProjects = useMemo(() => {
    if (!value) return [];
    const keyword = query.trim().toLowerCase();
    return value.projects.filter((project) => {
      if (statusFilter !== "all" && project.status !== statusFilter) return false;
      if (!keyword) return true;
      return (
        project.name.toLowerCase().includes(keyword) ||
        project.path.toLowerCase().includes(keyword) ||
        project.templateName.toLowerCase().includes(keyword)
      );
    });
  }, [value, query, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredProjects.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedProjects = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredProjects.slice(start, start + pageSize);
  }, [filteredProjects, currentPage, pageSize]);

  const snippetTotalPages = Math.max(1, Math.ceil((value?.snippets.length ?? 0) / snippetPageSize));
  const currentSnippetPage = Math.min(snippetPage, snippetTotalPages);
  const pagedSnippets = useMemo(() => {
    const list = value?.snippets ?? [];
    const start = (currentSnippetPage - 1) * snippetPageSize;
    return list.slice(start, start + snippetPageSize);
  }, [value, currentSnippetPage, snippetPageSize]);
  const hasActiveFilter = query.trim().length > 0 || statusFilter !== "all";

  const selectedSet = useMemo(() => new Set(selectedPaths), [selectedPaths]);
  const selectableOnPage = useMemo(
    () => pagedProjects.filter((item) => item.status !== "unavailable"),
    [pagedProjects],
  );
  const allOnPageSelected =
    selectableOnPage.length > 0 && selectableOnPage.every((item) => selectedSet.has(item.path));

  const toggleSelectRow = (path: string, checked: boolean) => {
    setSelectedPaths((prev) =>
      checked
        ? prev.includes(path)
          ? prev
          : [...prev, path]
        : prev.filter((item) => item !== path),
    );
  };

  const toggleSelectPage = (checked: boolean) => {
    const pagePaths = selectableOnPage.map((item) => item.path);
    setSelectedPaths((prev) => {
      if (checked) return [...new Set([...prev, ...pagePaths])];
      const remove = new Set(pagePaths);
      return prev.filter((item) => !remove.has(item));
    });
  };

  const persistSnippets = (nextSnippets: AgentsSnippet[], feedback: string) => {
    if (!value) return;
    void run(async (signal) => {
      const next = await invoke<AgentsMdStatus>(
        "saveSnippets",
        { revision: value.revision, snippets: nextSnippets },
        signal,
      );
      if (!signal.aborted) {
        applyStatus(next);
        setSnippetDialogOpen(false);
        setDeleteTarget(null);
        notifyToast(feedback, { tone: "success" });
      }
    });
  };

  const openAddSnippet = () => {
    setEditingSnippetId(null);
    setSnippetName("");
    setSnippetContent("");
    setSnippetDialogOpen(true);
  };

  const openEditSnippet = (snippet: AgentsSnippet) => {
    setPreviewSnippet(null);
    setEditingSnippetId(snippet.id);
    setSnippetName(snippet.name);
    setSnippetContent(snippet.content);
    setSnippetDialogOpen(true);
  };

  const submitSnippet = () => {
    if (!value) return;
    const trimmedName = snippetName.trim();
    if (!trimmedName) return;
    if (editingSnippetId) {
      const next = value.snippets.map((item) =>
        item.id === editingSnippetId
          ? { ...item, name: trimmedName, content: snippetContent }
          : item,
      );
      persistSnippets(next, "片段已更新");
    } else {
      const next: AgentsSnippet[] = [
        ...value.snippets,
        {
          id: createId(),
          name: trimmedName,
          content: snippetContent,
          source: "manual",
        },
      ];
      persistSnippets(next, "片段已添加");
    }
  };

  const persistTemplates = (nextTemplates: AgentsTemplate[], feedback: string) => {
    if (!value) return;
    void run(async (signal) => {
      const next = await invoke<AgentsMdStatus>(
        "saveTemplates",
        { revision: value.revision, templates: nextTemplates },
        signal,
      );
      if (!signal.aborted) {
        applyStatus(next);
        setTemplateDialogOpen(false);
        setDeleteTarget(null);
        notifyToast(feedback, { tone: "success" });
      }
    });
  };

  const openAddTemplate = () => {
    setEditingTemplateId(null);
    setTemplateName("");
    setTemplateSnippetIds([]);
    setTemplateDialogOpen(true);
  };

  const openEditTemplate = (tpl: AgentsTemplate) => {
    setEditingTemplateId(tpl.id);
    setTemplateName(tpl.name);
    setTemplateSnippetIds(tpl.snippetIds);
    setTemplateDialogOpen(true);
  };

  const submitTemplate = () => {
    if (!value) return;
    const trimmedName = templateName.trim();
    if (!trimmedName) return;
    if (editingTemplateId) {
      const next = value.templates.map((item) =>
        item.id === editingTemplateId
          ? { ...item, name: trimmedName, snippetIds: templateSnippetIds }
          : item,
      );
      persistTemplates(next, "模板已更新");
    } else {
      const next: AgentsTemplate[] = [
        ...value.templates,
        {
          id: createId(),
          name: trimmedName,
          snippetIds: templateSnippetIds,
        },
      ];
      persistTemplates(next, "模板已创建");
    }
  };

  const confirmDelete = () => {
    if (!value || !deleteTarget) return;
    if (deleteTarget.kind === "template") {
      const next = value.templates.filter((item) => item.id !== deleteTarget.template.id);
      persistTemplates(next, `已删除模板「${deleteTarget.template.name}」`);
      return;
    }
    const next = value.snippets.filter((item) => item.id !== deleteTarget.snippet.id);
    persistSnippets(next, `已删除片段「${deleteTarget.snippet.name}」`);
  };

  const openSync = (paths: string[], templateId?: string) => {
    if (!value || paths.length === 0) return;
    const revision = value.revision;
    void run(async (signal) => {
      const next = await invoke<AgentsReplacePreview>(
        "previewSync",
        {
          revision,
          paths,
          ...(templateId ? { templateId } : {}),
        },
        signal,
      );
      if (!signal.aborted) {
        setApplyTemplateTarget(null);
        setBatchApplyDialogOpen(false);
        setSyncPreview({ ...next, revision });
      }
    });
  };

  const executeSync = () => {
    if (!syncPreview) return;
    const { publicationId, revision, targets } = syncPreview;
    void run(async (signal) => {
      profileLocalStorage.setItem(LAST_PUBLICATION, publicationId);
      setLastPublication(publicationId);
      let result: AgentsReplaceResult;
      try {
        result = await invoke<AgentsReplaceResult>(
          "replaceProjects",
          {
            publicationId,
            revision,
            paths: targets.map((item) => item.path),
          },
          signal,
        );
      } catch (reason) {
        signal.throwIfAborted();
        const known = await invoke<AgentsReplaceResult>(
          "replaceResult",
          { publicationId },
          signal,
        ).catch(() => null);
        if (known?.state !== "finished") throw reason;
        result = known;
      }
      if (signal.aborted) return;
      setSyncPreview(null);
      setInspectProject(null);
      setSelectedPaths([]);
      const written = result.results.filter(
        ({ outcome }) => outcome === "created" || outcome === "replaced",
      ).length;
      if (written === result.results.length) {
        notifyToast(`已更新 ${written} 个项目的 AGENTS.md`, { tone: "success" });
      } else {
        setPublicationResult(result);
      }
      try {
        const next = await invoke<AgentsMdStatus>("status", {}, signal);
        if (!signal.aborted) applyStatus(next);
      } catch (reason) {
        if (!signal.aborted) {
          setError(`发布结果已记录，列表刷新失败。${errorMessage(reason)}`);
        }
      }
    });
  };

  const showLastPublication = () => {
    void run(async (signal) => {
      const result = await invoke<AgentsReplaceResult>(
        "replaceResult",
        { publicationId: lastPublication },
        signal,
      );
      if (!signal.aborted) setPublicationResult(result);
    });
  };

  const openInspect = (project: AgentsProjectSummary) => {
    const controller = lifetime.current;
    if (!controller || controller.signal.aborted) return;
    setInspectProject(project);
    setInspectDetail(null);
    setInspectError("");
    setInspectTab(project.status === "outdated" || project.status === "drifted" ? "diff" : "full");
    setInspectLoading(true);
    void invoke<AgentsProjectDetail>("readProject", { path: project.path }, controller.signal)
      .then((detail) => {
        if (!controller.signal.aborted) {
          setInspectDetail(detail);
          setInspectTab(detail.diff ? "diff" : "full");
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setInspectError(errorMessage(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setInspectLoading(false);
      });
  };

  const copyText = async (text: string) => {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopiedPreview(true);
    notifyToast("已复制到剪贴板", { tone: "success" });
    window.setTimeout(() => setCopiedPreview(false), 1600);
  };

  const displayPreviewSnippet = useRetainedValue(previewSnippet);
  const displayPreviewTemplate = useRetainedValue(previewTemplate);
  const displayApplyTemplate = useRetainedValue(applyTemplateTarget);
  const displayInspectProject = useRetainedValue(inspectProject);
  const displaySyncPreview = useRetainedValue(syncPreview);
  const displayDeleteTarget = useRetainedValue(deleteTarget);
  const displayPublicationResult = useRetainedValue(publicationResult);

  const previewTemplateText = useMemo(
    () =>
      displayPreviewTemplate && value
        ? renderTemplateText(value.snippets, displayPreviewTemplate.snippetIds)
        : "",
    [displayPreviewTemplate, value],
  );

  return (
    <div className="flex min-w-0 flex-col gap-4" data-agents-md-page="" aria-label="AGENTS.md 管理">
      {error && !syncPreview && (
        <Alert>
          <AlertTitle>操作未完成</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{error}</span>
            {!value && (
              <Button size="sm" variant="outline" disabled={pending} onClick={() => refresh()}>
                重新读取
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      {!value ? (
        <div className="flex flex-col gap-4" aria-label="正在读取 AGENTS.md 状态">
          {!error && (
            <>
              <Skeleton className="h-8 w-56 rounded-lg" />
              <Skeleton className="h-56 w-full rounded-xl" />
            </>
          )}
        </div>
      ) : (
        <Tabs
          value={activeTab}
          onValueChange={(next) => setActiveTab(next as "templates" | "snippets" | "projects")}
          className="flex min-w-0 flex-col gap-4"
        >
          {/* 顶栏：整行 32px 等高，左右与内容容器齐平 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <TabsList>
              <TabsTrigger value="templates" className="px-3 text-xs">
                模板库
              </TabsTrigger>
              <TabsTrigger value="snippets" className="px-3 text-xs">
                片段库
              </TabsTrigger>
              <TabsTrigger value="projects" className="gap-1.5 px-3 text-xs">
                <span>项目同步</span>
                {attentionProjectCount > 0 && (
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-amber-500" />
                )}
              </TabsTrigger>
            </TabsList>

            <div className="flex items-center gap-2">
              {activeTab === "templates" && (
                <Button disabled={pending} onClick={openAddTemplate}>
                  <Plus className="size-4" />
                  新建模板
                </Button>
              )}
              {activeTab === "snippets" && (
                <Button disabled={pending} onClick={openAddSnippet}>
                  <Plus className="size-4" />
                  新建片段
                </Button>
              )}
              {activeTab === "projects" && lastPublication && (
                <Button variant="outline" disabled={pending} onClick={showLastPublication}>
                  发布结果
                </Button>
              )}
              {activeTab === "projects" && outdatedProjects.length > 0 && (
                <Button
                  disabled={pending}
                  onClick={() => openSync(outdatedProjects.map((item) => item.path))}
                >
                  <RefreshCw className="size-4" />
                  同步待更新
                </Button>
              )}
              <Button
                variant="outline"
                size="icon"
                aria-label="刷新状态"
                title="刷新状态"
                disabled={pending}
                onClick={() => refresh()}
              >
                <RefreshCw className={pending ? "size-4 animate-spin" : "size-4"} />
              </Button>
            </div>
          </div>

          {/* Tab 1：模板库 */}
          <TabsContent value="templates" className="m-0">
            <section className="@container" aria-label="模板库">
              {value.templates.length === 0 ? (
                <Empty className="border bg-card py-10">
                  <EmptyHeader>
                    <EmptyTitle>还没有模板</EmptyTitle>
                  </EmptyHeader>
                  <EmptyContent>
                    {value.snippets.length === 0 ? (
                      <Button
                        variant="outline"
                        onClick={() => {
                          setActiveTab("snippets");
                          openAddSnippet();
                        }}
                      >
                        <Plus className="size-4" />
                        先新建片段
                      </Button>
                    ) : (
                      <Button onClick={openAddTemplate}>
                        <Plus className="size-4" />
                        新建模板
                      </Button>
                    )}
                  </EmptyContent>
                </Empty>
              ) : (
                <ul className="flex flex-col gap-3">
                  {value.templates.map((tpl) => {
                    const boundCount = templateProjectCount.get(tpl.id) ?? 0;
                    return (
                      <li key={tpl.id} className="overflow-hidden rounded-xl border bg-card">
                        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3">
                          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
                            <h3 className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">
                              {tpl.name}
                            </h3>
                            {boundCount > 0 && (
                              <span className="text-xs text-muted-foreground tabular-nums">
                                {boundCount} 个项目使用
                              </span>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={pending || tpl.snippetIds.length === 0}
                              onClick={() => setPreviewTemplate(tpl)}
                            >
                              预览
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={
                                pending ||
                                tpl.snippetIds.length === 0 ||
                                availableProjects.length === 0
                              }
                              onClick={() => {
                                setApplyTemplateTarget(tpl);
                                setApplyProjectPaths([]);
                              }}
                            >
                              应用
                            </Button>
                            <DropdownMenu>
                              <DropdownMenuTrigger
                                render={
                                  <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={`${tpl.name}的更多操作`}
                                    title="更多操作"
                                    disabled={pending}
                                  >
                                    <MoreHorizontal className="size-4" />
                                  </Button>
                                }
                              />
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem onClick={() => openEditTemplate(tpl)}>
                                  编辑模板
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  variant="destructive"
                                  onClick={() =>
                                    setDeleteTarget({
                                      kind: "template",
                                      template: tpl,
                                      projectCount: boundCount,
                                    })
                                  }
                                >
                                  删除模板
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </div>

                        {tpl.snippetIds.length > 0 ? (
                          <ol className="flex flex-wrap items-center gap-2 px-5 py-3">
                            {tpl.snippetIds.map((id, index) => {
                              const snippet = snippetMap.get(id);
                              if (!snippet) {
                                return (
                                  <li
                                    key={id}
                                    className="inline-flex h-7 items-center gap-1.5 rounded-md border border-dashed px-2.5 text-xs text-muted-foreground line-through"
                                  >
                                    <span className="tabular-nums">{index + 1}.</span>
                                    <span>已删除的片段</span>
                                  </li>
                                );
                              }
                              return (
                                <li key={id} className="max-w-full min-w-0">
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    className="max-w-full font-normal"
                                    onClick={() => setPreviewSnippet(snippet)}
                                  >
                                    <span className="text-muted-foreground tabular-nums">
                                      {index + 1}.
                                    </span>
                                    <span className="truncate">{snippet.name}</span>
                                  </Button>
                                </li>
                              );
                            })}
                          </ol>
                        ) : (
                          <div className="flex items-center justify-between gap-3 px-5 py-3 text-xs text-muted-foreground">
                            <span>尚未添加片段</span>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={pending}
                              onClick={() => openEditTemplate(tpl)}
                            >
                              添加片段
                            </Button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </TabsContent>

          {/* Tab 2：片段库 */}
          <TabsContent value="snippets" className="m-0">
            <section className="flex min-w-0 flex-col gap-3" aria-label="片段库">
              {value.snippets.length === 0 ? (
                <Empty className="border bg-card py-10">
                  <EmptyHeader>
                    <EmptyTitle>还没有片段</EmptyTitle>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button onClick={openAddSnippet}>
                      <Plus className="size-4" />
                      新建片段
                    </Button>
                  </EmptyContent>
                </Empty>
              ) : (
                <>
                  <div className="overflow-hidden rounded-xl border bg-card">
                    <Table className="min-w-[600px] table-fixed">
                      <TableHeader className="bg-muted/30">
                        <TableRow className="hover:bg-transparent">
                          <TableHead className="w-[152px] pr-3 pl-4 text-xs text-muted-foreground">
                            名称
                          </TableHead>
                          <TableHead className="px-3 text-xs text-muted-foreground">摘要</TableHead>
                          <TableHead className="w-[124px] px-3 text-xs text-muted-foreground">
                            引用
                          </TableHead>
                          <TableHead className="w-12 pr-3 pl-0">
                            <span className="sr-only">操作</span>
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {pagedSnippets.map((snippet) => {
                          const tplCount = snippetUsage.templates.get(snippet.id) ?? 0;
                          const projCount = snippetUsage.projects.get(snippet.id) ?? 0;
                          const usage = [
                            tplCount > 0 ? `${tplCount} 模板` : "",
                            projCount > 0 ? `${projCount} 项目` : "",
                          ]
                            .filter(Boolean)
                            .join(" · ");
                          const summary = snippetSummary(snippet.content, snippet.name);
                          return (
                            <TableRow key={snippet.id}>
                              <TableCell className="h-12 pr-3 pl-4">
                                <TableCellText
                                  text={snippet.name}
                                  className="font-medium text-foreground"
                                />
                              </TableCell>
                              <TableCell className="h-12 px-3">
                                <TableCellText
                                  text={summary || "—"}
                                  className="text-xs text-muted-foreground"
                                />
                              </TableCell>
                              <TableCell className="h-12 px-3">
                                <span className="block truncate text-xs text-muted-foreground tabular-nums">
                                  {usage || "—"}
                                </span>
                              </TableCell>
                              <TableCell className="h-12 pr-3 pl-0">
                                <div className="flex items-center justify-end">
                                  <DropdownMenu>
                                    <DropdownMenuTrigger
                                      render={
                                        <Button
                                          variant="ghost"
                                          size="icon-sm"
                                          aria-label={`${snippet.name}的操作`}
                                          disabled={pending}
                                        >
                                          <MoreHorizontal className="size-4" />
                                        </Button>
                                      }
                                    />
                                    <DropdownMenuContent align="end">
                                      <DropdownMenuItem onClick={() => setPreviewSnippet(snippet)}>
                                        查看
                                      </DropdownMenuItem>
                                      <DropdownMenuItem onClick={() => openEditSnippet(snippet)}>
                                        编辑
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        disabled={!snippet.content.trim()}
                                        onClick={() => void copyText(snippet.content)}
                                      >
                                        复制正文
                                      </DropdownMenuItem>
                                      <DropdownMenuSeparator />
                                      <DropdownMenuItem
                                        variant="destructive"
                                        onClick={() =>
                                          setDeleteTarget({
                                            kind: "snippet",
                                            snippet,
                                            templateCount: tplCount,
                                            projectCount: projCount,
                                          })
                                        }
                                      >
                                        删除片段
                                      </DropdownMenuItem>
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                </div>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>

                  <DataTablePagination
                    summary={`共 ${value.snippets.length} 个片段`}
                    page={currentSnippetPage}
                    totalPages={snippetTotalPages}
                    pageSize={snippetPageSize}
                    onPageChange={setSnippetPage}
                    onPageSizeChange={setSnippetPageSize}
                    label="片段列表分页"
                  />
                </>
              )}
            </section>
          </TabsContent>

          {/* Tab 3：项目同步 */}
          <TabsContent value="projects" className="m-0">
            <section
              className="@container flex min-w-0 flex-col gap-3"
              aria-label="项目 AGENTS.md 列表"
            >
              {selectedPaths.length > 0 ? (
                <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground tabular-nums">
                    已选 {selectedPaths.length} 个项目
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="ghost" disabled={pending} onClick={() => setSelectedPaths([])}>
                      取消选择
                    </Button>
                    <Button
                      variant="outline"
                      disabled={pending || value.templates.length === 0}
                      onClick={() => {
                        setBatchTemplateId(value.templates[0]?.id ?? "");
                        setBatchApplyDialogOpen(true);
                      }}
                    >
                      应用模板
                    </Button>
                    <Button
                      disabled={
                        pending ||
                        !value.projects.some(
                          (item) => selectedSet.has(item.path) && canPreviewSync(item),
                        )
                      }
                      onClick={() =>
                        openSync(
                          value.projects
                            .filter((item) => selectedSet.has(item.path) && canPreviewSync(item))
                            .map((item) => item.path),
                        )
                      }
                    >
                      同步所选
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative min-w-[180px] flex-1">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={query}
                      onChange={(event) => {
                        setQuery(event.target.value);
                        setPage(1);
                      }}
                      placeholder="搜索项目名称、路径或模板"
                      variant="compact"
                      className="pr-8 pl-8"
                    />
                    {query && (
                      <ButtonPrimitive
                        type="button"
                        aria-label="清空搜索"
                        className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                        onClick={() => {
                          setQuery("");
                          setPage(1);
                        }}
                      >
                        <X className="size-3.5" />
                      </ButtonPrimitive>
                    )}
                  </div>

                  <Select
                    value={statusFilter}
                    onValueChange={(next) => {
                      setStatusFilter(next as "all" | AgentsProjectStatus);
                      setPage(1);
                    }}
                  >
                    <SelectTrigger aria-label="按状态筛选" className="w-[116px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="start">
                      <SelectItem value="all">全部状态</SelectItem>
                      <SelectItem value="outdated">有更新</SelectItem>
                      <SelectItem value="drifted">已偏离</SelectItem>
                      <SelectItem value="synced">已同步</SelectItem>
                      <SelectItem value="unbound">未绑定</SelectItem>
                      <SelectItem value="missing">缺失</SelectItem>
                      <SelectItem value="unavailable">不可访问</SelectItem>
                    </SelectContent>
                  </Select>

                  {openPlugin && (
                    <Button variant="outline" onClick={() => openPlugin("project-manager")}>
                      <ExternalLink className="size-4" />
                      管理项目目录
                    </Button>
                  )}
                </div>
              )}

              {value.projects.length === 0 ? (
                <Empty className="border bg-card py-10">
                  <EmptyHeader>
                    <EmptyTitle>尚未登记项目目录</EmptyTitle>
                  </EmptyHeader>
                  {openPlugin && (
                    <EmptyContent>
                      <Button variant="outline" onClick={() => openPlugin("project-manager")}>
                        <ExternalLink className="size-4" />
                        前往项目管理
                      </Button>
                    </EmptyContent>
                  )}
                </Empty>
              ) : filteredProjects.length === 0 ? (
                <Empty className="border bg-card py-10">
                  <EmptyHeader>
                    <EmptyTitle>没有匹配的项目</EmptyTitle>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button
                      variant="outline"
                      onClick={() => {
                        setQuery("");
                        setStatusFilter("all");
                        setPage(1);
                      }}
                    >
                      重置筛选
                    </Button>
                  </EmptyContent>
                </Empty>
              ) : (
                <>
                  <div className="overflow-hidden rounded-xl border bg-card">
                    <Table className="min-w-[640px] table-fixed">
                      <TableHeader className="bg-muted/30">
                        <TableRow className="hover:bg-transparent">
                          <TableHead className="w-10 pl-4">
                            <div className="flex items-center">
                              <Checkbox
                                aria-label="全选当前页"
                                checked={allOnPageSelected}
                                disabled={selectableOnPage.length === 0}
                                onCheckedChange={(checked) => toggleSelectPage(checked === true)}
                              />
                            </div>
                          </TableHead>
                          <TableHead className="w-[128px] px-3 text-xs text-muted-foreground">
                            项目
                          </TableHead>
                          <TableHead className="px-3 text-xs text-muted-foreground">路径</TableHead>
                          <TableHead className="w-[88px] px-3 text-xs text-muted-foreground">
                            状态
                          </TableHead>
                          <TableHead className="w-[120px] px-3 text-xs text-muted-foreground">
                            绑定
                          </TableHead>
                          <TableHead className="w-12 pr-3 pl-0">
                            <span className="sr-only">操作</span>
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {pagedProjects.map((project) => {
                          const meta = STATUS_META[project.status];
                          const selectable = project.status !== "unavailable";
                          const checked = selectedSet.has(project.path);
                          const needsReview =
                            project.status === "outdated" || project.status === "drifted";
                          const binding =
                            project.templateName ||
                            (project.snippetIds.length
                              ? `${project.snippetIds.length} 个片段`
                              : "");
                          return (
                            <TableRow
                              key={project.path}
                              data-state={checked ? "selected" : undefined}
                            >
                              <TableCell className="h-12 pl-4">
                                <div className="flex items-center">
                                  <Checkbox
                                    aria-label={`选择 ${project.name}`}
                                    checked={checked}
                                    disabled={!selectable}
                                    onCheckedChange={(state) =>
                                      toggleSelectRow(project.path, state === true)
                                    }
                                  />
                                </div>
                              </TableCell>
                              <TableCell className="h-12 px-3">
                                <TableCellText
                                  text={project.name}
                                  className="font-medium text-foreground"
                                />
                              </TableCell>
                              <TableCell className="h-12 px-3">
                                <TableCellText
                                  text={project.path}
                                  className="font-mono text-xs text-muted-foreground"
                                />
                              </TableCell>
                              <TableCell className="h-12 px-3">
                                <div
                                  title={project.unavailableReason || undefined}
                                  className="flex items-center gap-1.5 text-xs text-muted-foreground"
                                >
                                  <span
                                    aria-hidden="true"
                                    className={`size-1.5 shrink-0 rounded-full ${meta.dotClass}`}
                                  />
                                  <span className="truncate">{meta.label}</span>
                                </div>
                              </TableCell>
                              <TableCell className="h-12 px-3">
                                <TableCellText
                                  text={binding || "—"}
                                  className="text-xs text-muted-foreground"
                                />
                              </TableCell>
                              <TableCell className="h-12 pr-3 pl-0">
                                <div className="flex items-center justify-end">
                                  <DropdownMenu>
                                    <DropdownMenuTrigger
                                      render={
                                        <Button
                                          variant="ghost"
                                          size="icon-sm"
                                          aria-label={`${project.name}的操作`}
                                          disabled={pending || project.status === "unavailable"}
                                        >
                                          <MoreHorizontal className="size-4" />
                                        </Button>
                                      }
                                    />
                                    <DropdownMenuContent align="end">
                                      <DropdownMenuItem onClick={() => openInspect(project)}>
                                        {needsReview ? "对比差异" : "查看"}
                                      </DropdownMenuItem>
                                      {canPreviewSync(project) && (
                                        <DropdownMenuItem onClick={() => openSync([project.path])}>
                                          {project.status === "synced" ? "重新同步" : "同步更新"}
                                        </DropdownMenuItem>
                                      )}
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                </div>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>

                  <DataTablePagination
                    summary={
                      selectedPaths.length > 0
                        ? `已选 ${selectedPaths.length} / 共 ${filteredProjects.length} 项`
                        : hasActiveFilter
                          ? `匹配 ${filteredProjects.length} / 共 ${value.projects.length} 项`
                          : `已选 0 / 共 ${value.projects.length} 项`
                    }
                    page={currentPage}
                    totalPages={totalPages}
                    pageSize={pageSize}
                    onPageChange={setPage}
                    onPageSizeChange={setPageSize}
                    label="项目列表分页"
                  />
                </>
              )}
            </section>
          </TabsContent>
        </Tabs>
      )}

      {/* 弹窗 1：查看片段 */}
      <Dialog
        open={Boolean(previewSnippet)}
        onOpenChange={(open) => {
          if (!open) setPreviewSnippet(null);
        }}
      >
        <DialogContent className="flex max-h-[85dvh] flex-col gap-4 sm:max-w-[680px]">
          <DialogHeader>
            <DialogTitle>{displayPreviewSnippet?.name}</DialogTitle>
          </DialogHeader>
          <div className="moon-scrollbar min-h-0 flex-1 overflow-auto">
            <RuleMarkdown content={displayPreviewSnippet?.content ?? ""} />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={!displayPreviewSnippet?.content.trim()}
              onClick={() => displayPreviewSnippet && void copyText(displayPreviewSnippet.content)}
            >
              {copiedPreview ? <Check className="size-4" /> : <Copy className="size-4" />}
              {copiedPreview ? "已复制" : "复制正文"}
            </Button>
            {displayPreviewSnippet && (
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => openEditSnippet(displayPreviewSnippet)}
              >
                编辑
              </Button>
            )}
            <Button onClick={() => setPreviewSnippet(null)}>关闭</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 弹窗 2：新建 / 编辑片段 */}
      <Dialog open={snippetDialogOpen} onOpenChange={setSnippetDialogOpen}>
        <DialogContent className="flex max-h-[88dvh] flex-col gap-4 sm:max-w-[820px]">
          <DialogHeader>
            <DialogTitle>{editingSnippetId ? "编辑片段" : "新建片段"}</DialogTitle>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="agents-snippet-name" className="text-xs font-medium text-foreground">
                名称
              </label>
              <Input
                id="agents-snippet-name"
                variant="compact"
                value={snippetName}
                onChange={(event) => setSnippetName(event.target.value)}
                placeholder="例如：通用开发规范"
              />
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">Markdown 内容</span>
              <MarkdownEditor
                value={snippetContent}
                onChange={setSnippetContent}
                ariaLabel="片段 Markdown 编辑器"
                placeholder="## 规则说明"
                defaultMode="split"
                minHeightClass="h-[360px]"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => setSnippetDialogOpen(false)}
            >
              取消
            </Button>
            <Button disabled={pending || !snippetName.trim()} onClick={submitSnippet}>
              {pending ? "保存中…" : "保存"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 弹窗 3：新建 / 编辑模板 */}
      <Dialog open={templateDialogOpen} onOpenChange={setTemplateDialogOpen}>
        <DialogContent className="flex max-h-[88dvh] flex-col gap-4 sm:max-w-[720px]">
          <DialogHeader>
            <DialogTitle>{editingTemplateId ? "编辑模板" : "新建模板"}</DialogTitle>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="agents-template-name" className="text-xs font-medium text-foreground">
                模板名称
              </label>
              <Input
                id="agents-template-name"
                variant="compact"
                value={templateName}
                onChange={(event) => setTemplateName(event.target.value)}
                placeholder="例如：Tauri 全栈项目模板"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-foreground">可选片段</span>
                {value?.snippets.length ? (
                  <div className="moon-scrollbar max-h-60 space-y-1 overflow-auto rounded-lg border p-2">
                    {value.snippets.map((item) => {
                      const checked = templateSnippetIds.includes(item.id);
                      return (
                        <label
                          key={item.id}
                          className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-muted/50"
                        >
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(state) =>
                              setTemplateSnippetIds((prev) =>
                                state === true
                                  ? [...prev, item.id]
                                  : prev.filter((id) => id !== item.id),
                              )
                            }
                          />
                          <span className="truncate">{item.name}</span>
                        </label>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
                    片段库为空
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-foreground">已选顺序</span>
                {templateSnippetIds.length > 0 ? (
                  <ol className="moon-scrollbar max-h-60 divide-y overflow-auto rounded-lg border">
                    {templateSnippetIds.map((id, index) => (
                      <li
                        key={id}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                      >
                        <span className="truncate tabular-nums">
                          {index + 1}. {snippetMap.get(id)?.name ?? "已删除"}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            variant="outline"
                            size="icon-xs"
                            aria-label="上移"
                            disabled={index === 0}
                            onClick={() => {
                              const next = [...templateSnippetIds];
                              [next[index - 1], next[index]] = [next[index], next[index - 1]];
                              setTemplateSnippetIds(next);
                            }}
                          >
                            <ArrowUp className="size-3" />
                          </Button>
                          <Button
                            variant="outline"
                            size="icon-xs"
                            aria-label="下移"
                            disabled={index === templateSnippetIds.length - 1}
                            onClick={() => {
                              const next = [...templateSnippetIds];
                              [next[index], next[index + 1]] = [next[index + 1], next[index]];
                              setTemplateSnippetIds(next);
                            }}
                          >
                            <ArrowDown className="size-3" />
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <div className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
                    在左侧勾选片段
                  </div>
                )}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => setTemplateDialogOpen(false)}
            >
              取消
            </Button>
            <Button disabled={pending || !templateName.trim()} onClick={submitTemplate}>
              {pending ? "保存中…" : "保存"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 弹窗 4：预览模板内容 */}
      <Dialog
        open={Boolean(previewTemplate)}
        onOpenChange={(open) => {
          if (!open) setPreviewTemplate(null);
        }}
      >
        <DialogContent className="flex max-h-[85dvh] flex-col gap-4 sm:max-w-[680px]">
          <DialogHeader>
            <DialogTitle>{displayPreviewTemplate?.name}</DialogTitle>
          </DialogHeader>
          <div className="moon-scrollbar min-h-0 flex-1 overflow-auto">
            <RuleMarkdown content={previewTemplateText} />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={!previewTemplateText}
              onClick={() => void copyText(previewTemplateText)}
            >
              {copiedPreview ? <Check className="size-4" /> : <Copy className="size-4" />}
              {copiedPreview ? "已复制" : "复制全文"}
            </Button>
            <Button onClick={() => setPreviewTemplate(null)}>关闭</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 弹窗 5：应用模板到项目 */}
      <Dialog
        open={Boolean(applyTemplateTarget)}
        onOpenChange={(open) => {
          if (!open && !pending) setApplyTemplateTarget(null);
        }}
      >
        <DialogContent className="flex max-h-[85dvh] flex-col gap-4 sm:max-w-[540px]">
          <DialogHeader>
            <DialogTitle>应用「{displayApplyTemplate?.name}」</DialogTitle>
          </DialogHeader>
          <div className="moon-scrollbar max-h-72 divide-y overflow-auto rounded-lg border">
            {availableProjects.map((proj) => {
              const checked = applyProjectPaths.includes(proj.path);
              return (
                <label
                  key={proj.path}
                  className="flex cursor-pointer items-center gap-3 px-3 py-2 text-xs hover:bg-muted/40"
                >
                  <Checkbox
                    checked={checked}
                    onCheckedChange={(state) =>
                      setApplyProjectPaths((prev) =>
                        state === true
                          ? [...prev, proj.path]
                          : prev.filter((item) => item !== proj.path),
                      )
                    }
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-foreground">{proj.name}</div>
                    <div className="truncate font-mono text-xs text-muted-foreground">
                      {proj.path}
                    </div>
                  </div>
                  {proj.templateName && (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {proj.templateName}
                    </span>
                  )}
                </label>
              );
            })}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => setApplyTemplateTarget(null)}
            >
              取消
            </Button>
            <Button
              disabled={pending || applyProjectPaths.length === 0}
              onClick={() =>
                applyTemplateTarget && openSync(applyProjectPaths, applyTemplateTarget.id)
              }
            >
              预览应用
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 弹窗 6：为已选项目批量应用模板 */}
      <Dialog
        open={batchApplyDialogOpen}
        onOpenChange={(open) => {
          if (!open && !pending) setBatchApplyDialogOpen(false);
        }}
      >
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>为 {selectedPaths.length} 个项目应用模板</DialogTitle>
          </DialogHeader>
          <Select value={batchTemplateId} onValueChange={setBatchTemplateId}>
            <SelectTrigger aria-label="选择模板" className="w-full">
              <SelectValue placeholder="选择模板" />
            </SelectTrigger>
            <SelectContent>
              {value?.templates.map((tpl) => (
                <SelectItem key={tpl.id} value={tpl.id}>
                  {tpl.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => setBatchApplyDialogOpen(false)}
            >
              取消
            </Button>
            <Button
              disabled={pending || !batchTemplateId}
              onClick={() => openSync(selectedPaths, batchTemplateId)}
            >
              预览应用
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 弹窗 7：查看 / 对比项目 AGENTS.md */}
      <Dialog
        open={Boolean(inspectProject)}
        onOpenChange={(open) => {
          if (!open) setInspectProject(null);
        }}
      >
        <DialogContent className="flex max-h-[85dvh] flex-col gap-4 sm:max-w-[720px]">
          <DialogHeader>
            <DialogTitle>{displayInspectProject?.name}</DialogTitle>
          </DialogHeader>

          {inspectLoading ? (
            <div className="flex flex-col gap-2 py-4">
              <Skeleton className="h-6 w-1/3" />
              <Skeleton className="h-48 w-full" />
            </div>
          ) : inspectError ? (
            <Alert>
              <AlertTitle>读取失败</AlertTitle>
              <AlertDescription>{inspectError}</AlertDescription>
            </Alert>
          ) : inspectDetail ? (
            inspectDetail.status === "missing" ? (
              <Empty className="border py-8">
                <EmptyHeader>
                  <EmptyTitle>当前目录尚未创建 AGENTS.md</EmptyTitle>
                </EmptyHeader>
              </Empty>
            ) : (
              <Tabs
                value={inspectTab}
                onValueChange={(next) => setInspectTab(next as "diff" | "full" | "source")}
                className="flex min-h-0 flex-1 flex-col gap-3"
              >
                <TabsList className="w-fit">
                  {inspectDetail.diff && (
                    <TabsTrigger value="diff" className="px-3 text-xs">
                      待同步差异
                    </TabsTrigger>
                  )}
                  <TabsTrigger value="full" className="px-3 text-xs">
                    预览
                  </TabsTrigger>
                  <TabsTrigger value="source" className="px-3 text-xs">
                    原文
                  </TabsTrigger>
                </TabsList>
                {inspectDetail.diff && (
                  <TabsContent value="diff" className="moon-scrollbar min-h-0 flex-1 overflow-auto">
                    <ReadOnlyPatch legacyDiff={inspectDetail.diff} />
                  </TabsContent>
                )}
                <TabsContent value="full" className="moon-scrollbar min-h-0 flex-1 overflow-auto">
                  <RuleMarkdown content={inspectDetail.content} />
                </TabsContent>
                <TabsContent value="source" className="moon-scrollbar min-h-0 flex-1 overflow-auto">
                  <pre className="rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-5 break-words whitespace-pre-wrap text-foreground select-text">
                    {inspectDetail.content}
                  </pre>
                </TabsContent>
              </Tabs>
            )
          ) : null}

          <DialogFooter>
            <Button variant="outline" onClick={() => setInspectProject(null)}>
              关闭
            </Button>
            {displayInspectProject && canPreviewSync(inspectDetail ?? displayInspectProject) && (
              <Button disabled={pending} onClick={() => openSync([displayInspectProject.path])}>
                同步更新
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 弹窗 8：同步 / 应用确认 */}
      <AlertDialog
        open={Boolean(syncPreview)}
        onOpenChange={(open) => {
          if (!open && !pending) {
            setSyncPreview(null);
            setError("");
          }
        }}
      >
        <AlertDialogContent aria-describedby={undefined}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              确认更新 {displaySyncPreview?.targets.length || 0} 个项目的 AGENTS.md
            </AlertDialogTitle>
          </AlertDialogHeader>
          {error && (
            <Alert>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {displaySyncPreview && (
            <ul className="moon-scrollbar max-h-48 divide-y overflow-auto rounded-lg border text-xs">
              {displaySyncPreview.targets.map((item) => (
                <li key={item.path} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-foreground">{item.name}</div>
                    <div className="truncate font-mono text-xs text-muted-foreground">
                      {item.path}
                    </div>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">{item.actionLabel}</span>
                </li>
              ))}
            </ul>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(event) => {
                event.preventDefault();
                executeSync();
              }}
            >
              {pending ? "写入中…" : "确认写入"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 弹窗 9：删除确认 */}
      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open && !pending) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {displayDeleteTarget?.kind === "template"
                ? `删除模板「${displayDeleteTarget.template.name}」？`
                : displayDeleteTarget?.kind === "snippet"
                  ? `删除片段「${displayDeleteTarget.snippet.name}」？`
                  : ""}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {displayDeleteTarget?.kind === "template"
                ? displayDeleteTarget.projectCount > 0
                  ? `当前有 ${displayDeleteTarget.projectCount} 个项目绑定此模板，删除后这些项目将不再关联该模板，但已有 AGENTS.md 文件不会被移除。`
                  : "删除后无法恢复，但不会影响已写入项目的 AGENTS.md 文件。"
                : displayDeleteTarget?.kind === "snippet"
                  ? [
                      displayDeleteTarget.templateCount > 0
                        ? `将被 ${displayDeleteTarget.templateCount} 个模板移除引用`
                        : "",
                      displayDeleteTarget.projectCount > 0
                        ? `${displayDeleteTarget.projectCount} 个项目当前包含此片段`
                        : "",
                    ]
                      .filter(Boolean)
                      .join("；") || "删除后无法恢复，但不会移除项目磁盘中已写入的内容。"
                  : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={pending}
              onClick={(event) => {
                event.preventDefault();
                confirmDelete();
              }}
            >
              {pending ? "删除中…" : "确认删除"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 弹窗 10：发布结果 */}
      <Dialog
        open={Boolean(publicationResult)}
        onOpenChange={(open) => {
          if (!open) setPublicationResult(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>AGENTS.md 更新结果</DialogTitle>
          </DialogHeader>
          <ul className="moon-scrollbar max-h-[50vh] min-w-0 divide-y overflow-auto rounded-lg border text-xs">
            {displayPublicationResult?.results.map((item) => (
              <li key={item.path} className="flex flex-col gap-1 px-3 py-2">
                <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
                  <span className="font-medium [overflow-wrap:anywhere]">{item.name}</span>
                  <span>{PUBLICATION_OUTCOME[item.outcome]}</span>
                </div>
                <span className="font-mono [overflow-wrap:anywhere] text-muted-foreground">
                  {item.path}
                </span>
                {item.reason && <span>{item.reason}</span>}
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const plugin = {
  id: "agents-md",
  apiVersion: 1,
  ownsConfiguration: true,
  pages: [{ id: "manager", component: Page }],
} satisfies PluginWebModule;

export default function createPlugin(sdk: PluginWebSDK) {
  bindSdk(sdk);
  return plugin;
}
