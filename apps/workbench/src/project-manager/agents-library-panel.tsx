"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button as ButtonPrimitive } from "@ui-sdk/react/button";
import {
  Check,
  Copy,
  Folder,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/ui/alert-dialog";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { DiffLines } from "@/ui/diff-lines";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "@/ui/empty";
import { Input } from "@/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";
import { Skeleton } from "@/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableCellText,
  TableHead,
  TableHeader,
  TableRow,
} from "@/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";
import { notifyToast } from "@/workbench/plugin-client";
import { MarkdownEditor, MarkdownPreview } from "@/workbench/plugin-markdown";
import { AgentsPublicationDialog } from "./agents-publication-dialog";
import { AgentsPublicationResult } from "./agents-publication-result";
import { SnippetPicker, snippetSummary } from "./agents-snippet-picker";
import { DataTablePagination, useRetainedValue } from "./panel-controls";
import {
  invoke,
  type AgentsBindingStatus,
  type AgentsLibraryStatus,
  type AgentsProjectDetail,
  type AgentsProjectSummary,
  type AgentsReplacePreview,
  type AgentsReplaceResult,
  type AgentsSnippet,
  type AgentsTemplate,
} from "./service";

const DEFAULT_PAGE_SIZE = 10;

const STATUS_META: Record<AgentsBindingStatus, { label: string; dotClass: string }> = {
  synced: { label: "已同步", dotClass: "bg-emerald-500" },
  outdated: { label: "有更新", dotClass: "bg-amber-500" },
  drifted: { label: "已偏离", dotClass: "bg-orange-500" },
  unbound: { label: "未绑定", dotClass: "bg-muted-foreground/60" },
  missing: { label: "缺失", dotClass: "bg-muted-foreground/40" },
  unavailable: { label: "不可访问", dotClass: "bg-destructive" },
};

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

function canPreviewSync(
  project: Pick<AgentsProjectSummary, "status" | "templateId" | "snippetIds">,
) {
  if (project.status === "missing") return !!project.templateId || project.snippetIds.length > 0;
  return ["synced", "outdated", "drifted"].includes(project.status);
}

function RuleMarkdown({ content }: { content: string }) {
  if (!content.trim()) {
    return <span className="text-sm text-muted-foreground">暂无正文</span>;
  }
  return (
    <div className="min-w-0 space-y-2 text-sm leading-5 [overflow-wrap:anywhere] select-text [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold [&_:is(td,th)]:border [&_:is(td,th)]:px-2 [&_:is(ul,ol)]:pl-5 [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_code]:font-mono [&_code]:text-xs [&_h1]:text-base [&_h2]:text-sm [&_h3]:text-sm [&_li+li]:mt-1 [&_ol]:list-decimal [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-2 [&_table]:block [&_table]:overflow-x-auto [&_ul]:list-disc">
      <MarkdownPreview text={content} />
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

export function AgentsLibraryPanel({
  onSelectProject,
  onOpenProjects,
  onLibraryChanged,
}: {
  onSelectProject: (projectId: string) => void;
  onOpenProjects: () => void;
  onLibraryChanged?: () => void;
}) {
  const [value, setValue] = useState<AgentsLibraryStatus>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [activeTab, setActiveTab] = useState<"templates" | "snippets" | "projects">("templates");

  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | AgentsBindingStatus>("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [snippetPage, setSnippetPage] = useState(1);
  const [snippetPageSize, setSnippetPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);

  const [snippetDialogOpen, setSnippetDialogOpen] = useState(false);
  const [editingSnippetId, setEditingSnippetId] = useState<string | null>(null);
  const [snippetName, setSnippetName] = useState("");
  const [snippetContent, setSnippetContent] = useState("");
  const [previewSnippet, setPreviewSnippet] = useState<AgentsSnippet | undefined>();

  const [templateDialogOpen, setTemplateDialogOpen] = useState(false);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [templateName, setTemplateName] = useState("");
  const [templateSnippetIds, setTemplateSnippetIds] = useState<string[]>([]);

  const [previewTemplate, setPreviewTemplate] = useState<AgentsTemplate | undefined>();
  const [copiedPreview, setCopiedPreview] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | undefined>();

  const [applyTemplateTarget, setApplyTemplateTarget] = useState<AgentsTemplate | undefined>();
  const [applyProjectPaths, setApplyProjectPaths] = useState<string[]>([]);

  const [batchApplyDialogOpen, setBatchApplyDialogOpen] = useState(false);
  const [batchTemplateId, setBatchTemplateId] = useState("");

  const [inspectProject, setInspectProject] = useState<AgentsProjectSummary | undefined>();
  const [inspectDetail, setInspectDetail] = useState<AgentsProjectDetail | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState("");
  const [inspectTab, setInspectTab] = useState<"diff" | "full" | "source">("diff");

  const [syncPreview, setSyncPreview] = useState<
    (AgentsReplacePreview & { revision: number }) | null
  >(null);
  const [lastPublication, setLastPublication] = useState("");
  const [publicationResult, setPublicationResult] = useState<AgentsReplaceResult | null>(null);

  const lifetime = useRef<AbortController | null>(null);
  const busy = useRef(false);
  const inspectRequest = useRef<AbortController | null>(null);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [draftError, setDraftError] = useState("");

  const originalSnippet = value?.snippets.find((s) => s.id === editingSnippetId);
  const originalTemplate = value?.templates.find((t) => t.id === editingTemplateId);
  const snippetDirty =
    snippetDialogOpen &&
    (snippetName !== (originalSnippet?.name ?? "") ||
      snippetContent !== (originalSnippet?.content ?? ""));
  const templateDirty =
    templateDialogOpen &&
    (templateName !== (originalTemplate?.name ?? "") ||
      JSON.stringify(templateSnippetIds) !== JSON.stringify(originalTemplate?.snippetIds ?? []));

  function closeEditor() {
    if (pending || ((snippetDirty || templateDirty) && !window.confirm("放弃未保存的修改？")))
      return;
    setSnippetDialogOpen(false);
    setTemplateDialogOpen(false);
    setError("");
    setDraftError("");
  }

  useEffect(() => {
    if (!snippetDirty && !templateDirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [snippetDirty, templateDirty]);

  async function recent(signal: AbortSignal) {
    const { id } = await invoke<{ id: string }>("recentAgentsPublication", {}, signal);
    if (!signal.aborted) setLastPublication(id);
  }

  const applyStatus = (next: AgentsLibraryStatus) => {
    setValue(next);
    const valid = new Set(
      next.projects.filter((item) => item.status !== "unavailable").map((item) => item.path),
    );
    setSelectedPaths((prev) => prev.filter((item) => valid.has(item)));
  };

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const { signal } = controller;
    void (async () => {
      const library = await invoke<AgentsLibraryStatus>(
        "agentsStatus",
        { libraryOnly: true },
        signal,
      );
      if (signal.aborted) return;
      applyStatus(library);
      const next = await invoke<AgentsLibraryStatus>("agentsStatus", {}, signal);
      if (signal.aborted) return;
      applyStatus(next);
      setProjectsLoading(false);
      await recent(signal);
    })()
      .catch((reason) => {
        if (!signal.aborted) setError(errorMessage(reason));
      })
      .finally(() => {
        if (!signal.aborted) setProjectsLoading(false);
      });
    return () => {
      controller.abort();
      inspectRequest.current?.abort();
      lifetime.current = null;
    };
  }, []);

  const run = async (action: (signal: AbortSignal) => Promise<void>) => {
    const controller = lifetime.current;
    if (!controller || controller.signal.aborted || busy.current) return;
    busy.current = true;
    setDraftError("");
    setPending(true);
    setError("");
    try {
      await action(controller.signal);
    } catch (reason) {
      if (!controller.signal.aborted) {
        if (snippetDialogOpen || templateDialogOpen) setDraftError(errorMessage(reason));
        else setError(errorMessage(reason));
      }
    } finally {
      busy.current = false;
      if (!controller.signal.aborted) setPending(false);
    }
  };

  const refresh = (silent = false) =>
    void run(async (signal) => {
      const next = await invoke<AgentsLibraryStatus>("agentsStatus", {}, signal);
      if (!signal.aborted) {
        applyStatus(next);
        await recent(signal);
        if (!silent) notifyToast("已刷新状态", { tone: "success" });
      }
    });

  useEffect(() => {
    const focus = () => {
      if (
        !projectsLoading &&
        !snippetDialogOpen &&
        !templateDialogOpen &&
        !syncPreview &&
        !inspectProject &&
        !deleteTarget &&
        !applyTemplateTarget &&
        !batchApplyDialogOpen &&
        !document.hidden
      )
        refresh(true);
    };
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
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
      const next = await invoke<AgentsLibraryStatus>(
        "saveSnippets",
        { revision: value.revision, snippets: nextSnippets },
        signal,
      );
      if (!signal.aborted) {
        applyStatus(next);
        setSnippetDialogOpen(false);
        setDeleteTarget(undefined);
        onLibraryChanged?.();
        notifyToast(feedback, { tone: "success" });
      }
    });
  };

  const openAddSnippet = () => {
    setEditingSnippetId(null);
    setSnippetName("");
    setSnippetContent("");
    setDraftError("");
    setSnippetDialogOpen(true);
  };

  const openEditSnippet = (snippet: AgentsSnippet) => {
    setPreviewSnippet(undefined);
    setEditingSnippetId(snippet.id);
    setSnippetName(snippet.name);
    setSnippetContent(snippet.content);
    setDraftError("");
    setSnippetDialogOpen(true);
  };

  const submitSnippet = () => {
    if (!value) return;
    const trimmedName = snippetName.trim();
    if (trimmedName.length > 120 || snippetContent.length > 200000) {
      setDraftError("名称最多 120 字，正文最多 200,000 字。");
      return;
    }
    if (
      originalSnippet?.content.trim() &&
      !snippetContent.trim() &&
      !window.confirm("该片段的正文将被清空。后续同步会移除项目中的对应规则，确定保存？")
    )
      return;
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
      const next = await invoke<AgentsLibraryStatus>(
        "saveTemplates",
        { revision: value.revision, templates: nextTemplates },
        signal,
      );
      if (!signal.aborted) {
        applyStatus(next);
        setTemplateDialogOpen(false);
        setDeleteTarget(undefined);
        onLibraryChanged?.();
        notifyToast(feedback, { tone: "success" });
      }
    });
  };

  const openAddTemplate = () => {
    setEditingTemplateId(null);
    setTemplateName("");
    setTemplateSnippetIds([]);
    setDraftError("");
    setTemplateDialogOpen(true);
  };

  const openEditTemplate = (tpl: AgentsTemplate) => {
    setEditingTemplateId(tpl.id);
    setTemplateName(tpl.name);
    setTemplateSnippetIds(tpl.snippetIds);
    setDraftError("");
    setTemplateDialogOpen(true);
  };

  const submitTemplate = () => {
    if (!value) return;
    const trimmedName = templateName.trim();
    if (trimmedName.length > 120 || templateSnippetIds.length > 64) {
      setDraftError("名称最多 120 字，每个模板最多选择 64 个片段。");
      return;
    }
    if (value.templates.some((t) => t.id !== editingTemplateId && t.name === trimmedName)) {
      setDraftError("模板名称重复，请修改名称。");
      return;
    }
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
    if (paths.length > 256) {
      setError("每次最多选择 256 个项目，请分批处理。");
      return;
    }
    const revision = value.revision;
    void run(async (signal) => {
      const next = await invoke<AgentsReplacePreview>(
        "previewAgentsSync",
        {
          revision,
          paths,
          ...(templateId ? { templateId } : {}),
        },
        signal,
      );
      if (!signal.aborted) {
        setApplyTemplateTarget(undefined);
        setBatchApplyDialogOpen(false);
        inspectRequest.current?.abort();
        setInspectProject(undefined);
        setSyncPreview({ ...next, revision });
      }
    });
  };

  const resolvePreview = (path: string, resolution: string) => {
    if (!syncPreview) return;
    void run(async (signal) => {
      const next = await invoke<AgentsReplacePreview>(
        "resolveAgentsPreview",
        { publicationId: syncPreview.publicationId, path, resolution },
        signal,
      );
      if (!signal.aborted) setSyncPreview({ ...next, revision: syncPreview.revision });
    });
  };

  const executeSync = (confirmedPaths: string[]) => {
    if (!syncPreview) return;
    const { publicationId, revision, targets } = syncPreview;
    void run(async (signal) => {
      let result: AgentsReplaceResult;
      try {
        result = await invoke<AgentsReplaceResult>(
          "applyAgentsSync",
          {
            publicationId,
            revision,
            confirmedPaths,
            paths: targets.map((item) => item.path),
          },
          signal,
        );
      } catch (reason) {
        signal.throwIfAborted();
        const known = await invoke<AgentsReplaceResult>(
          "agentsSyncResult",
          { publicationId },
          signal,
        ).catch(() => null);
        if (known?.state !== "finished") throw reason;
        result = known;
      }
      if (signal.aborted) return;
      setLastPublication(publicationId);
      setSyncPreview(null);
      setInspectProject(undefined);
      onLibraryChanged?.();
      setSelectedPaths(
        result.results
          .filter((r) => r.outcome === "conflict" || r.outcome === "failed")
          .map((r) => r.path),
      );
      const written = result.results.filter(
        ({ outcome }) => outcome === "created" || outcome === "replaced",
      ).length;
      if (written === result.results.length && !result.results.some((item) => item.reason)) {
        notifyToast(`已更新 ${written} 个项目的 AGENTS.md`, { tone: "success" });
      } else {
        setPublicationResult(result);
      }
      try {
        const next = await invoke<AgentsLibraryStatus>("agentsStatus", {}, signal);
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
      const latest = await invoke<{ id: string }>("recentAgentsPublication", {}, signal);
      const result = await invoke<AgentsReplaceResult>(
        "agentsSyncResult",
        { publicationId: latest.id || lastPublication },
        signal,
      );
      if (!signal.aborted) setPublicationResult(result);
    });
  };

  const openInspect = (project: AgentsProjectSummary) => {
    inspectRequest.current?.abort();
    const controller = new AbortController();
    inspectRequest.current = controller;
    setError("");
    setInspectProject(project);
    setInspectDetail(null);
    setInspectError("");
    setInspectTab(project.status === "outdated" || project.status === "drifted" ? "diff" : "full");
    setInspectLoading(true);
    void invoke<AgentsProjectDetail>("readAgentsProject", { path: project.path }, controller.signal)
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
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      notifyToast("无法访问剪贴板，请手动复制。");
      return;
    }
    setCopiedPreview(true);
    notifyToast("已复制到剪贴板", { tone: "success" });
    window.setTimeout(() => setCopiedPreview(false), 1600);
  };

  const displayPreviewSnippet = useRetainedValue(previewSnippet);
  const displayPreviewTemplate = useRetainedValue(previewTemplate);
  const displayApplyTemplate = useRetainedValue(applyTemplateTarget);
  const displayInspectProject = useRetainedValue(inspectProject);
  const displayDeleteTarget = useRetainedValue(deleteTarget);

  const previewTemplateText = useMemo(
    () =>
      displayPreviewTemplate && value
        ? renderTemplateText(value.snippets, displayPreviewTemplate.snippetIds)
        : "",
    [displayPreviewTemplate, value],
  );

  return (
    <div className="flex min-w-0 flex-col gap-4" aria-label="AGENTS.md 模板与片段库">
      {error && !syncPreview && (
        <Alert>
          <AlertTitle>操作未完成</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{error}</span>
            {!pending && (
              <Button size="sm" variant="outline" disabled={pending} onClick={() => refresh()}>
                重新读取
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      {projectsLoading && value && (
        <p className="text-xs text-muted-foreground" role="status">
          正在核对项目绑定…
        </p>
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <TabsList>
              <TabsTrigger value="templates" className="px-3 text-xs">
                模板库
              </TabsTrigger>
              <TabsTrigger value="snippets" className="px-3 text-xs">
                片段库
              </TabsTrigger>
              <TabsTrigger value="projects" className="gap-1.5 px-3 text-xs">
                <span>批量同步</span>
                {attentionProjectCount > 0 && (
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-amber-500" />
                )}
              </TabsTrigger>
            </TabsList>

            <div className="flex items-center gap-2">
              {activeTab === "templates" && (
                <Button className="h-8 text-xs" disabled={pending || projectsLoading} onClick={openAddTemplate}>
                  <Plus data-icon="inline-start" />
                  新建模板
                </Button>
              )}
              {activeTab === "snippets" && (
                <Button className="h-8 text-xs" disabled={pending || projectsLoading} onClick={openAddSnippet}>
                  <Plus data-icon="inline-start" />
                  新建片段
                </Button>
              )}
              {activeTab === "projects" && lastPublication && (
                <Button variant="outline" className="h-8 text-xs" disabled={pending} onClick={showLastPublication}>
                  发布结果
                </Button>
              )}
              {activeTab === "projects" && outdatedProjects.length > 0 && (
                <Button
                  className="h-8 text-xs"
                  disabled={pending}
                  onClick={() => openSync(outdatedProjects.map((item) => item.path))}
                >
                  <RefreshCw data-icon="inline-start" />
                  同步待更新
                </Button>
              )}
              <Button
                variant="outline"
                size="icon"
                className="size-8"
                aria-label="刷新状态"
                title="刷新状态"
                disabled={pending || projectsLoading}
                onClick={() => refresh()}
              >
                <RefreshCw className={pending ? "size-3.5 animate-spin" : "size-3.5"} />
              </Button>
            </div>
          </div>

          <TabsContent value="templates" className="m-0">
            <section className="@container" aria-label="模板库" inert={projectsLoading}>
              {value.templates.length === 0 ? (
                <Empty className="rounded-xl border bg-card py-10">
                  <EmptyHeader>
                    <EmptyTitle>还没有模板</EmptyTitle>
                  </EmptyHeader>
                  <EmptyContent>
                    {value.snippets.length === 0 ? (
                      <Button
                        variant="outline"
                        className="h-8 text-xs"
                        onClick={() => {
                          setActiveTab("snippets");
                          openAddSnippet();
                        }}
                      >
                        <Plus data-icon="inline-start" />
                        先新建片段
                      </Button>
                    ) : (
                      <Button className="h-8 text-xs" onClick={openAddTemplate}>
                        <Plus data-icon="inline-start" />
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
                              {!tpl.snippetIds.length && " · 空模板草稿"}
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

          <TabsContent value="snippets" className="m-0">
            <section
              className="flex min-w-0 flex-col gap-3"
              aria-label="片段库"
              inert={projectsLoading}
            >
              {value.snippets.length === 0 ? (
                <Empty className="rounded-xl border bg-card py-10">
                  <EmptyHeader>
                    <EmptyTitle>还没有片段</EmptyTitle>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button className="h-8 text-xs" onClick={openAddSnippet}>
                      <Plus data-icon="inline-start" />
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
                          <TableHead className="sticky right-0 w-12 bg-card pr-3 pl-0">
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
                              <TableCell className="sticky right-0 h-12 bg-card pr-3 pl-0">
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

          <TabsContent value="projects" className="m-0">
            <section
              className="@container flex min-w-0 flex-col gap-3"
              aria-label="项目 AGENTS.md 批量同步"
            >
              {selectedPaths.length > 0 ? (
                <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground tabular-nums">
                    已选 {selectedPaths.length} 个项目
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="ghost" className="h-8 text-xs" disabled={pending} onClick={() => setSelectedPaths([])}>
                      取消选择
                    </Button>
                    <Button
                      variant="outline"
                      className="h-8 text-xs"
                      disabled={pending || value.templates.length === 0}
                      onClick={() => {
                        setBatchTemplateId(value.templates[0]?.id ?? "");
                        setBatchApplyDialogOpen(true);
                      }}
                    >
                      应用模板
                    </Button>
                    <Button className="h-8 text-xs" disabled={pending} onClick={() => openSync(selectedPaths)}>
                      同步所选
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative min-w-[180px] flex-1">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={query}
                      onChange={(event) => {
                        setQuery(event.target.value);
                        setPage(1);
                      }}
                      placeholder="搜索项目名称、路径或模板"
                      className="h-8 pr-8 pl-8 text-xs"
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
                      setStatusFilter(next as "all" | AgentsBindingStatus);
                      setPage(1);
                    }}
                  >
                    <SelectTrigger aria-label="按状态筛选" className="h-8 w-[116px] text-xs">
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
                </div>
              )}

              {projectsLoading ? (
                <Skeleton className="h-48 w-full rounded-xl" />
              ) : value.projects.length === 0 ? (
                <Empty className="rounded-xl border bg-card py-10">
                  <EmptyHeader>
                    <EmptyTitle>尚未登记项目目录</EmptyTitle>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button variant="outline" className="h-8 text-xs" onClick={onOpenProjects}>
                      <Folder data-icon="inline-start" />
                      管理项目目录
                    </Button>
                  </EmptyContent>
                </Empty>
              ) : filteredProjects.length === 0 ? (
                <Empty className="rounded-xl border bg-card py-10">
                  <EmptyHeader>
                    <EmptyTitle>没有匹配的项目</EmptyTitle>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button
                      variant="outline"
                      className="h-8 text-xs"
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
                          <TableHead className="sticky right-0 w-12 bg-card pr-3 pl-0">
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
                              <TableCell className="sticky right-0 h-12 bg-card pr-3 pl-0">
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
                                          {project.status === "missing"
                                            ? "按原绑定恢复"
                                            : project.status === "synced"
                                              ? "重新同步"
                                              : "同步更新"}
                                        </DropdownMenuItem>
                                      )}
                                      <DropdownMenuSeparator />
                                      <DropdownMenuItem onClick={() => onSelectProject(project.id)}>
                                        打开项目详情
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

      {/* 查看片段 */}
      <Dialog
        open={Boolean(previewSnippet)}
        onOpenChange={(open) => {
          if (!open) setPreviewSnippet(undefined);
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
            <Button onClick={() => setPreviewSnippet(undefined)}>关闭</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 新建 / 编辑片段 */}
      <Dialog
        open={snippetDialogOpen}
        onOpenChange={(v) => {
          if (!v) closeEditor();
        }}
      >
        <DialogContent className="flex max-h-[88dvh] flex-col gap-4 sm:max-w-[820px]">
          <DialogHeader>
            <DialogTitle>{editingSnippetId ? "编辑片段" : "新建片段"}</DialogTitle>
          </DialogHeader>
          {draftError && (
            <p role="alert" className="text-sm text-destructive wrap-anywhere">
              {draftError}
            </p>
          )}
          <div inert={pending} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-1">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="agents-snippet-name" className="text-xs font-medium text-foreground">
                名称
              </label>
              <Input
                id="agents-snippet-name"
                value={snippetName}
                onChange={(event) => setSnippetName(event.target.value)}
                placeholder="例如：通用开发规范"
              />
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-1.5">
              <span className="text-xs font-medium text-foreground">Markdown 内容</span>
              {!snippetContent.trim() && (
                <p className="text-xs text-destructive">
                  正文为空。引用此片段的 {snippetUsage.templates.get(editingSnippetId ?? "") ?? 0}{" "}
                  个模板、{snippetUsage.projects.get(editingSnippetId ?? "") ?? 0}{" "}
                  个项目可能在同步后失去规则。
                </p>
              )}
              {value?.snippets.some(
                (s) => s.id !== editingSnippetId && s.name === snippetName.trim(),
              ) && (
                <p className="text-xs text-muted-foreground">存在同名片段，请通过正文摘要区分。</p>
              )}
              <MarkdownEditor
                disabled={pending}
                value={snippetContent}
                onChange={setSnippetContent}
                ariaLabel="片段 Markdown 编辑器"
                placeholder="## 规则说明"
                defaultMode="split"
                minHeightClass="h-[clamp(12rem,45dvh,22.5rem)]"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={pending} onClick={closeEditor}>
              取消
            </Button>
            <Button disabled={pending || !snippetName.trim()} onClick={submitSnippet}>
              {pending ? "保存中…" : "保存"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 新建 / 编辑模板 */}
      <Dialog
        open={templateDialogOpen}
        onOpenChange={(v) => {
          if (!v) closeEditor();
        }}
      >
        <DialogContent className="flex max-h-[88dvh] flex-col gap-4 sm:max-w-[720px]">
          <DialogHeader>
            <DialogTitle>{editingTemplateId ? "编辑模板" : "新建模板"}</DialogTitle>
          </DialogHeader>
          {draftError && (
            <p role="alert" className="text-sm text-destructive wrap-anywhere">
              {draftError}
            </p>
          )}
          <div inert={pending} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="agents-template-name" className="text-xs font-medium text-foreground">
                模板名称
              </label>
              <Input
                id="agents-template-name"
                value={templateName}
                onChange={(event) => setTemplateName(event.target.value)}
                placeholder="例如：Tauri 全栈项目模板"
              />
            </div>

            {!templateSnippetIds.length && (
              <p className="text-sm text-destructive">
                空模板可保存为草稿，暂不能应用。已绑定的{" "}
                {templateProjectCount.get(editingTemplateId ?? "") ?? 0}{" "}
                个项目再次同步时可能清空规则。
              </p>
            )}
            <SnippetPicker
              snippets={value?.snippets ?? []}
              templateSnippetIds={templateSnippetIds}
              setTemplateSnippetIds={setTemplateSnippetIds}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={pending} onClick={closeEditor}>
              取消
            </Button>
            <Button disabled={pending || !templateName.trim()} onClick={submitTemplate}>
              {pending ? "保存中…" : "保存"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 预览模板内容 */}
      <Dialog
        open={Boolean(previewTemplate)}
        onOpenChange={(open) => {
          if (!open) setPreviewTemplate(undefined);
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
            <Button onClick={() => setPreviewTemplate(undefined)}>关闭</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 应用模板到项目 */}
      <Dialog
        open={Boolean(applyTemplateTarget)}
        onOpenChange={(open) => {
          if (!open && !pending) setApplyTemplateTarget(undefined);
        }}
      >
        <DialogContent className="flex max-h-[85dvh] flex-col gap-4 sm:max-w-[540px]">
          <DialogHeader>
            <DialogTitle>应用「{displayApplyTemplate?.name}」</DialogTitle>
          </DialogHeader>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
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
              onClick={() => setApplyTemplateTarget(undefined)}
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

      {/* 为已选项目批量应用模板 */}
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
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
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

      {/* 查看 / 对比项目 AGENTS.md */}
      <Dialog
        open={Boolean(inspectProject)}
        onOpenChange={(open) => {
          if (!open) {
            inspectRequest.current?.abort();
            setInspectProject(undefined);
          }
        }}
      >
        <DialogContent className="flex max-h-[85dvh] flex-col gap-4 sm:max-w-[720px]">
          <DialogHeader>
            <DialogTitle>{displayInspectProject?.name}</DialogTitle>
          </DialogHeader>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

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
                    <DiffLines diff={inspectDetail.diff} />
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
            <Button
              variant="outline"
              onClick={() => {
                inspectRequest.current?.abort();
                setInspectProject(undefined);
              }}
            >
              关闭
            </Button>
            {displayInspectProject &&
              !inspectLoading &&
              !inspectError &&
              canPreviewSync(inspectDetail ?? displayInspectProject) && (
                <Button disabled={pending} onClick={() => openSync([displayInspectProject.path])}>
                  同步更新
                </Button>
              )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {syncPreview && (
        <AgentsPublicationDialog
          key={syncPreview.publicationId}
          preview={syncPreview}
          pending={pending}
          error={error}
          close={() => {
            setSyncPreview(null);
            setError("");
          }}
          publish={executeSync}
          merge={resolvePreview}
        />
      )}

      {/* 删除确认 */}
      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open && !pending) setDeleteTarget(undefined);
        }}
      >
        <AlertDialogContent className="max-h-[90dvh] overflow-auto">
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
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {displayDeleteTarget && value && (
            <div className="max-h-40 overflow-auto text-xs wrap-anywhere">
              {displayDeleteTarget.kind === "snippet" && (
                <>
                  <p className="text-destructive">
                    项目文件暂不变，后续同步可能移除规则甚至清空文件。
                  </p>
                  {value.templates
                    .filter((t) => t.snippetIds.includes(displayDeleteTarget.snippet.id))
                    .map((t) => (
                      <p key={t.id}>
                        模板 · {t.name}
                        {t.snippetIds.length === 1 ? "（将变为空模板）" : ""}
                      </p>
                    ))}
                </>
              )}
              {value.projects
                .filter((p) =>
                  displayDeleteTarget.kind === "snippet"
                    ? p.snippetIds.includes(displayDeleteTarget.snippet.id)
                    : p.templateId === displayDeleteTarget.template.id,
                )
                .map((p) => (
                  <p key={p.id}>
                    {p.name} · {p.path}
                  </p>
                ))}
            </div>
          )}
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

      {publicationResult && (
        <AgentsPublicationResult
          result={publicationResult}
          close={() => setPublicationResult(null)}
        />
      )}
    </div>
  );
}
