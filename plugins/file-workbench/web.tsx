import { bindSdk, getSdk } from "./sdk-bridge";
import type { PluginWebSDK } from "@moon/plugin-sdk";
import "./scope.css";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  File,
  FileDiff,
  RefreshCw,
  Download,
  Quote,
  ChevronsDownUp,
  Search,
  Copy,
  X,
} from "lucide-react";
import { Button } from "./sdk-bridge";
import { Input } from "./sdk-bridge";
import { Alert, AlertDescription, AlertTitle } from "./sdk-bridge";
import { Skeleton } from "./sdk-bridge";
import { notifyToast } from "./sdk-bridge";
import { Field, FieldLabel } from "./sdk-bridge";
import { SourceViewer } from "./source-viewer";
import { PdfViewer as PdfBody } from "./pdf-viewer";
import { ChangesViewer } from "./changes-viewer";
import {
  FileWorkbenchServiceContext,
  useFileWorkbenchService,
  fileWorkbenchService,
  editorConfiguration,
  type FileWorkbenchService,
} from "./file-service";
import type { PluginContext, PluginDeliveryProps, PluginWebModule } from "@moon/plugin-sdk";
import type { MaterialReference } from "@moon/plugin-sdk";
import { pluginsChanged } from "./sdk-bridge";
import type { InstalledEditor } from "@moon/plugin-sdk";
import "./web.css";

export const id = "file-workbench";
const messageOf = (error: unknown) =>
  error instanceof Error
    ? error.message
    : typeof error === "string" && error.trim()
      ? error
      : error && typeof error === "object" && "message" in error
        ? String(error.message)
        : "本机文件操作未能完成，请重试。";
export function Page({ pluginId }: { pluginId: string }) {
  const [editors, setEditors] = useState<InstalledEditor[]>([]);
  const baseline =
    useRef<Awaited<ReturnType<PluginWebSDK["host"]["readConfiguration"]>>>(undefined);
  const [conflict, setConflict] = useState(false);
  const [savedPath, setSavedPath] = useState("");
  const [draftPath, setDraftPath] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [loadRevision, setLoadRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const check = () => {
      void getSdk()
        .host.readConfiguration()
        .then((current) => {
          if (current && baseline.current && current.revision > baseline.current.revision)
            setConflict(true);
        })
        .catch((error) => setError(messageOf(error)));
    };
    return getSdk().host.onConfigurationChange(check);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void getSdk()
      .host.readConfiguration(controller.signal)
      .then((plugin) => {
        if (controller.signal.aborted) return;
        if (!plugin) throw new Error("无法读取文件插件设置。");
        const current = editorConfiguration(plugin.configuration).editorPath;
        setSavedPath(current);
        if (!baseline.current) setDraftPath(current);
        baseline.current = plugin;
        setConflict(false);
        setError("");
        setLoaded(true);
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(messageOf(err));
        }
      });
    return () => controller.abort();
  }, [pluginId, loadRevision]);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setBusy(false);
    }
  };
  const saveEditorPath = async (path: string) => {
    setDraftPath(path);
    if (conflict) throw new Error("草稿已保留，请重新读取后再保存。");
    const plugin = baseline.current;
    if (!plugin) throw new Error("文件插件已不可用，请重新读取插件状态。");
    baseline.current = await getSdk().host.configure({
      revision: plugin.revision,
      enabled: plugin.enabled,
      configuration: JSON.stringify({
        ...editorConfiguration(plugin.configuration),
        editorPath: path,
      }),
    });
    setConflict(false);
    setSavedPath(path);
    setDraftPath(path);
    notifyToast(path ? "外部编辑器已更新" : "已恢复系统默认程序", {
      tone: "success",
    });
    pluginsChanged();
  };
  const dirty = loaded && draftPath.trim() !== savedPath;
  return (
    <div className="flex min-w-0 flex-col gap-4" aria-label="外部编辑器设置">
      {(error || conflict) && (
        <Alert>
          <AlertTitle>{conflict ? "设置已被其他窗口修改，请重新读取" : "操作未完成"}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
          {loaded && (
            <Button
              disabled={busy}
              variant="outline"
              onClick={() => {
                setLoaded(false);
                setError("");
                getSdk().host.refresh();
                setLoadRevision((value) => value + 1);
              }}
            >
              重新读取并保留草稿
            </Button>
          )}
        </Alert>
      )}
      {!loaded ? (
        error ? (
          <Button
            variant="outline"
            className="self-start"
            onClick={() => {
              setError("");
              setLoadRevision((value) => value + 1);
            }}
          >
            重新读取
          </Button>
        ) : (
          <Skeleton
            role="status"
            aria-label="正在读取编辑器设置"
            className="h-36 w-full rounded-xl"
          />
        )
      ) : (
        <section className="flex flex-col gap-4 rounded-xl border bg-card p-4">
          {dirty && (
            <p className="text-xs break-all">当前保存的程序为 {savedPath || "系统默认程序"}</p>
          )}
          <Field>
            <FieldLabel htmlFor="file-workbench-editor-path">外部编辑器路径</FieldLabel>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id="file-workbench-editor-path"
                className="min-w-0 flex-[1_1_14rem] font-mono text-xs"
                value={draftPath}
                placeholder="留空则使用系统默认关联程序"
                disabled={busy}
                onChange={(event) => setDraftPath(event.target.value)}
              />
              <Button
                className="text-xs"
                disabled={busy || !dirty}
                onClick={() => void run(() => saveEditorPath(draftPath.trim()))}
              >
                保存
              </Button>
              {savedPath && (
                <Button
                  variant="outline"
                  className="text-xs"
                  disabled={busy}
                  onClick={() => void run(() => saveEditorPath(""))}
                >
                  恢复默认
                </Button>
              )}
            </div>
          </Field>
          {getSdk().host.isDesktop ? (
            <div className="flex flex-col gap-3 border-t pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  className="text-xs"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const installed = await getSdk().host.files!.desktop!.editors();
                      setEditors(installed);
                      if (!installed.length) {
                        notifyToast("未检测到常见编辑器，可手动选择程序", {
                          tone: "warning",
                        });
                      }
                    })
                  }
                >
                  <Search className="size-3.5" />
                  检测已安装编辑器
                </Button>
                <Button
                  variant="outline"
                  className="text-xs"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const path = await getSdk().host.files!.desktop!.chooseEditor();
                      if (path) await saveEditorPath(path);
                    })
                  }
                >
                  <FolderOpen className="size-3.5" />
                  浏览程序文件
                </Button>
              </div>
              {editors.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {editors.map((editor) => {
                    const active = savedPath === editor.path;
                    return (
                      <Button
                        key={editor.path}
                        variant={active ? "secondary" : "outline"}
                        className="text-xs"
                        disabled={busy}
                        title={editor.path}
                        onClick={() => void run(() => saveEditorPath(editor.path))}
                      >
                        {active && <Check className="size-3.5 text-primary" />}
                        {editor.name}
                      </Button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <p className="border-t pt-3 text-xs text-muted-foreground">
              自动检测与浏览程序仅在桌面端可用。
            </p>
          )}
        </section>
      )}
    </div>
  );
}
type FileInfo = {
  path: string;
  requested: string;
  displayPath?: string;
  name: string;
  bytes: number;
  version: string;
  kind: "text" | "markdown" | "image" | "pdf" | "unsupported";
  mimeType: string;
};
export type MediaPosition = {
  page?: number;
  zoom?: number;
  scrollTop?: number;
  scrollLeft?: number;
};
type FileTab = {
  info: FileInfo;
  offset: number;
  line: number;
  scroll: number;
  source: boolean;
  media?: MediaPosition;
};
type Layout = { tab?: FileTab };
const MAX_LAYOUT_CACHE = 50;
const layouts = new Map<string, Layout>();
function setLayoutCache(key: string, value: Layout) {
  if (layouts.has(key)) layouts.delete(key);
  layouts.set(key, value);
  if (layouts.size > MAX_LAYOUT_CACHE) {
    const oldest = layouts.keys().next().value;
    if (oldest !== undefined) layouts.delete(oldest);
  }
}
const nameOf = (path: string) => path.split(/[\\/]/).at(-1) || path;
async function readComplete(
  info: FileInfo,
  sessionId: string,
  purpose: string,
  signal?: AbortSignal,
  call = fileWorkbenchService.call,
) {
  if (!Number.isSafeInteger(info.bytes) || info.bytes < 0 || info.bytes > 32 * 1024 * 1024)
    throw new Error("网页完整读取最多支持32MiB，请在本机外部程序打开或另存原文件。");
  const chunks: Uint8Array[] = [];
  let offset = 0;
  do {
    const part = await call<{
      data: string;
      next: number;
      complete: boolean;
      version: string;
    }>(
      "bytes",
      { path: info.requested, offset, expected: info.version, purpose },
      sessionId,
      signal,
    );
    const decoded = atob(part.data);
    const buf = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i++) buf[i] = decoded.charCodeAt(i);
    chunks.push(buf);
    if (part.complete) break;
    if (part.next <= offset) throw new Error("文件读取未完成，未保存部分内容。");
    offset = part.next;
  } while (!signal?.aborted);
  signal?.throwIfAborted();
  const bytes = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let index = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, index);
    index += chunk.length;
  }
  if (index !== info.bytes) throw new Error("文件读取不完整，未保存部分内容。");
  return bytes;
}
type TreeState = "loading" | "failed" | "match" | "none" | "partial" | "empty";
function useVisible(active: boolean) {
  const [foreground, setForeground] = useState(() => !document.hidden);
  useEffect(() => {
    const changed = () => setForeground(!document.hidden);
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  return active && foreground;
}
function Tree({
  active,
  report,
  sessionId,
  path,
  refreshTick,
  filter,
  activePath,
  onOpen,
}: {
  active: boolean;
  report: (path: string, state?: TreeState) => void;
  sessionId: string;
  path: string;
  refreshTick: number;
  filter: string;
  activePath?: string;
  onOpen: (path: string) => void;
}) {
  const { call } = useFileWorkbenchService();
  const [result, setResult] = useState<{
    entries: {
      path: string;
      name: string;
      directory: boolean;
      linked: boolean;
    }[];
    truncated: boolean;
  }>();
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [pending, setPending] = useState(true);
  const entries = result?.entries.filter(
    (entry) =>
      !filter || entry.directory || entry.name.toLowerCase().includes(filter.toLowerCase()),
  );
  const state: TreeState = pending
    ? "loading"
    : error
      ? "failed"
      : entries?.some((entry) => !entry.directory)
        ? "match"
        : result?.truncated
          ? "partial"
          : result?.entries.length
            ? "none"
            : "empty";
  useLayoutEffect(() => {
    report(path, state);
    return () => report(path);
  }, [path, report, state]);
  useEffect(() => {
    if (!active) return;
    setPending(true);
    const controller = new AbortController();
    void call<NonNullable<typeof result>>("tree", { path }, sessionId, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return;
        setResult(value);
        const directories = new Set(
          value.entries.filter((entry) => entry.directory).map((entry) => entry.path),
        );
        setOpen((previous) => new Set([...previous].filter((item) => directories.has(item))));
        setError("");
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(messageOf(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setPending(false);
      });
    return () => controller.abort();
  }, [sessionId, path, refreshTick, retry, active, call]);
  return (
    <div className="file-tree-level">
      {error && (
        <p className="file-message" role="alert">
          {error} {result && "下方为上次读取的目录，可能已过期。"}
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => setRetry((value) => value + 1)}
          >
            重试此目录
          </Button>
        </p>
      )}
      {pending && (
        <p className="file-message" role="status">
          正在读取目录…
        </p>
      )}
      {result?.entries.length === 0 && !error && <p className="file-message">此目录为空。</p>}
      {entries?.map((entry) => {
        const expanded = entry.directory && open.has(entry.path);
        const isCurrent = !entry.directory && activePath === entry.path;
        return (
          <div key={entry.path}>
            <Button
              variant="ghost"
              size="sm"
              className="file-tree-entry"
              data-active={isCurrent ? "true" : undefined}
              title={entry.path}
              aria-expanded={entry.directory ? expanded : undefined}
              onClick={() => {
                if (!entry.directory) onOpen(entry.path);
                else
                  setOpen((previous) => {
                    const next = new Set(previous);
                    if (next.has(entry.path)) next.delete(entry.path);
                    else next.add(entry.path);
                    return next;
                  });
              }}
            >
              {entry.directory ? (
                <>
                  {expanded ? (
                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                  ) : (
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  {expanded ? (
                    <FolderOpen className="size-4 shrink-0" />
                  ) : (
                    <Folder className="size-4 shrink-0" />
                  )}
                </>
              ) : (
                <>
                  <span className="size-3.5 shrink-0" aria-hidden />
                  <File className="size-4 shrink-0 text-muted-foreground" />
                </>
              )}
              <span>
                {entry.name}
                {entry.linked ? " ↗" : ""}
              </span>
            </Button>
            {expanded && (
              <Tree
                active={active}
                report={report}
                sessionId={sessionId}
                path={entry.path}
                refreshTick={refreshTick}
                filter={filter}
                activePath={activePath}
                onOpen={onOpen}
              />
            )}
          </div>
        );
      })}
      {result?.truncated && <p role="status">本层只列出2000项，请在外部编辑器查看其余内容。</p>}
    </div>
  );
}
function FileBody({
  tab,
  sessionId,
  onUpdate,
  onMaterial,
  active,
}: {
  active: boolean;
  tab: FileTab;
  sessionId: string;
  onUpdate: (update: Partial<FileTab>) => void;
  onMaterial: PluginContext["reference"];
}) {
  const { call } = useFileWorkbenchService();
  const [text, setText] = useState<{
    content: string;
    offset: number;
    next: number;
    nextLine: number;
    endLine: number;
    limited: boolean;
    complete: boolean;
    line: number;
  }>();
  const [blob, setBlob] = useState("");
  const [pdf, setPdf] = useState<Uint8Array>();
  const [error, setError] = useState("");
  const [stateError, setStateError] = useState("");
  const [revision, setRevision] = useState(0);
  const [jumpError, setJumpError] = useState("");
  const [jumpLine, setJumpLine] = useState("");
  const [pendingJumpLine, setPendingJumpLine] = useState<number | undefined>();
  const [selection, setSelection] = useState<object>();
  const [pending, setPending] = useState(false);
  const ownerKey = JSON.stringify([
    sessionId,
    tab.info.path,
    tab.info.requested,
    tab.info.version,
    tab.offset,
    tab.line,
    revision,
    pendingJumpLine,
  ]);
  const [owner, setOwner] = useState(ownerKey);
  if (owner !== ownerKey) {
    setOwner(ownerKey);
    setError("");
    setStateError("");
    setSelection(undefined);
    setText(undefined);
    setBlob("");
    setPdf(undefined);
    setPending(false);
  }
  const quoteRequest = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      quoteRequest.current?.abort();
    },
    [active, pendingJumpLine, tab.source, tab.offset, tab.info.path, tab.info.version, revision],
  );
  const rendered = useRef<HTMLDivElement>(null);
  const latest = useRef(tab);
  useLayoutEffect(() => {
    latest.current = tab;
  }, [tab]);
  const updateTab = useEffectEvent(onUpdate);
  const changed = useEffectEvent(() => {
    if (selection || pending) setStateError("文件已变化。可明确引用旧选区，或重新读取文件。");
    else setRevision((value) => value + 1);
  });
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let url = "";
    void (async () => {
      const info =
        revision > 0
          ? await call<FileInfo>("info", { path: tab.info.requested }, sessionId, controller.signal)
          : tab.info;
      if (info.kind === "text" || info.kind === "markdown") {
        const readPage = (atLine?: number) =>
          call<NonNullable<typeof text>>(
            "text",
            {
              path: info.requested,
              ...(atLine !== undefined
                ? { atLine }
                : info.version === tab.info.version
                  ? { offset: tab.offset, line: tab.line }
                  : { atLine: 1 }),
              expected: info.version,
            },
            sessionId,
            controller.signal,
          );
        const relocated =
          info.version !== tab.info.version && pendingJumpLine === undefined && tab.line > 1;
        const page = await readPage(relocated ? tab.line : pendingJumpLine).catch((error) => {
          if (controller.signal.aborted || !relocated) throw error;
          setJumpError("原位置无法恢复，已尝试从第一行重新读取。");
          return readPage(1);
        });
        if (!controller.signal.aborted) {
          setText(page);
          if (pendingJumpLine !== undefined) {
            setPendingJumpLine(undefined);
            updateTab({ info, offset: page.offset, line: page.line, scroll: 0 });
          } else if (info.version !== tab.info.version) {
            updateTab({ info, offset: page.offset, line: page.line, scroll: 0 });
          }
        }
      } else if (info.kind === "image" || info.kind === "pdf") {
        const bytes = await readComplete(info, sessionId, "preview", controller.signal, call);
        if (!controller.signal.aborted) {
          if (info.kind === "pdf") {
            setPdf(bytes);
          } else {
            url = URL.createObjectURL(new Blob([bytes], { type: info.mimeType }));
            setBlob(url);
          }
          if (info.version !== tab.info.version) updateTab({ info });
        }
      } else if (info.version !== tab.info.version) {
        updateTab({ info });
      }
    })().catch((error) => {
      if (controller.signal.aborted) return;
      if (pendingJumpLine !== undefined) {
        setPendingJumpLine(undefined);
        setJumpError(messageOf(error));
      } else setError(messageOf(error));
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [
    active,
    sessionId,
    tab.info.requested,
    tab.info.path,
    tab.info.version,
    tab.offset,
    tab.line,
    revision,
    pendingJumpLine,
    call,
  ]);
  useEffect(() => {
    const controller = new AbortController();
    if (!active) return;
    let checking = false;
    const checkState = () => {
      if (checking || document.hidden || controller.signal.aborted) return;
      checking = true;
      void call<{ version: string }>(
        "state",
        { path: tab.info.requested },
        sessionId,
        controller.signal,
      )
        .then((state) => {
          if (controller.signal.aborted) return;
          if (state.version !== latest.current.info.version) changed();
          else setStateError("");
        })
        .catch((error) => {
          if (!controller.signal.aborted) setStateError(messageOf(error));
        })
        .finally(() => {
          checking = false;
        });
    };
    const onVisible = () => {
      if (!document.hidden) checkState();
    };
    checkState();
    const timer = window.setInterval(checkState, 5000);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", checkState);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", checkState);
      controller.abort();
    };
  }, [active, sessionId, tab.info.requested, call]);
  useLayoutEffect(() => {
    if (text) {
      if (rendered.current) rendered.current.scrollTop = tab.scroll;
    }
  }, [text, tab.scroll, tab.source]);
  const selectRendered = () => {
    const selected = window.getSelection();
    if (
      !selected?.anchorNode ||
      !selected.focusNode ||
      !rendered.current?.contains(selected.anchorNode) ||
      !rendered.current.contains(selected.focusNode) ||
      !selected.toString()
    ) {
      setSelection(undefined);
      return;
    }
    setSelection({
      path: tab.info.path,
      text: selected.toString(),
      selectionKind: "markdown",
    });
  };
  const quote = async (stale: boolean) => {
    if (!selection) return;
    const request = new AbortController();
    quoteRequest.current?.abort();
    quoteRequest.current = request;
    setPending(true);
    setError("");
    try {
      const value = await call<{ material: MaterialReference }>(
        "selection",
        { ...selection, path: tab.info.requested, expected: tab.info.version, stale },
        sessionId,
        request.signal,
      );
      if (request.signal.aborted) return;
      onMaterial(value.material);
      setSelection(undefined);
    } catch (error) {
      if (!request.signal.aborted) {
        setError(messageOf(error));
        try {
          const state = await call<{ version: string }>(
            "state",
            { path: tab.info.requested },
            sessionId,
            request.signal,
          );
          if (!request.signal.aborted && state.version !== tab.info.version)
            setStateError("来源已变化。");
        } catch {
          if (!request.signal.aborted) setStateError("无法核实选区来源。");
        }
      }
    } finally {
      if (quoteRequest.current === request) {
        quoteRequest.current = null;
        setPending(false);
      }
    }
  };
  return (
    <div className="file-body">
      <div className="file-body-toolbar">
        <span>
          {tab.info.name} · {tab.info.bytes.toLocaleString()} 字节
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setJumpError("");
            setRevision((value) => value + 1);
          }}
          aria-label="重新读取当前文件"
        >
          <RefreshCw />
        </Button>
        {tab.info.kind === "markdown" && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setSelection(undefined);
              onUpdate({ source: !tab.source });
            }}
          >
            {tab.source ? "渲染" : "源码"}
          </Button>
        )}
        {["text", "markdown", "pdf"].includes(tab.info.kind) && (
          <Button
            variant="outline"
            size="sm"
            disabled={!selection || pending}
            onClick={() => void quote(Boolean(stateError))}
          >
            <Quote />
            {stateError ? "引用旧选区" : "引用选区"}
          </Button>
        )}
      </div>
      {jumpError && (
        <p className="file-message" role="alert">
          {jumpError}
        </p>
      )}
      {stateError && (
        <p className="file-message" role="alert">
          {(text || blob || pdf) && "下方是上次读取的内容，可能已过期。"}
          {stateError}
        </p>
      )}
      {error && (
        <p className="file-message" role="alert">
          {error}
        </p>
      )}
      {text &&
        (tab.info.kind !== "markdown" || tab.source ? (
          <SourceViewer
            content={text.content}
            name={tab.info.name}
            line={text.line}
            scroll={tab.scroll}
            onScroll={(scroll) => onUpdate({ scroll })}
            onSelect={(selection) =>
              setSelection(
                selection
                  ? {
                      ...selection,
                      path: tab.info.path,
                      selectionKind: "source",
                    }
                  : undefined,
              )
            }
          />
        ) : (
          <div
            className="file-markdown"
            ref={rendered}
            onMouseUp={selectRendered}
            onKeyUp={selectRendered}
            onScroll={(event) => onUpdate({ scroll: event.currentTarget.scrollTop })}
          >
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{text.content}</ReactMarkdown>
          </div>
        ))}
      {text && (
        <div className="file-body-toolbar">
          <span className="text-xs text-muted-foreground">
            第 {text.line}–{text.endLine} 行{text.complete && tab.offset === 0 ? "（全文）" : ""}
          </span>
          <form
            className="flex items-center gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              setJumpError("");
              const parsed = /^\d+$/.test(jumpLine.trim()) ? Number(jumpLine) : NaN;
              if (Number.isSafeInteger(parsed) && parsed >= 1) {
                setPendingJumpLine(parsed);
                setJumpLine("");
              } else setJumpError("请输入有效的正整数行号。");
            }}
          >
            <Input
              value={jumpLine}
              onChange={(event) => setJumpLine(event.target.value)}
              placeholder="跳至行"
              inputMode="numeric"
              aria-label="跳转到指定行"
              className="h-7 w-16 px-2 text-xs"
            />
            <Button type="submit" variant="ghost" size="sm" disabled={!jumpLine.trim()}>
              跳转
            </Button>
          </form>
          <Button
            variant="ghost"
            size="sm"
            disabled={!tab.offset}
            onClick={() => onUpdate({ offset: 0, line: 1, scroll: 0 })}
          >
            回到开头
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={text.complete || text.limited}
            onClick={() => onUpdate({ offset: text.next, line: text.nextLine, scroll: 0 })}
          >
            {text.limited ? "已达32MiB上限" : "下一页"}
          </Button>
        </div>
      )}
      {blob && tab.info.kind === "image" && (
        <ImageBody
          key={blob}
          url={blob}
          name={tab.info.name}
          position={tab.media}
          onPosition={(media) => onUpdate({ media })}
        />
      )}
      {pdf && tab.info.kind === "pdf" && (
        <PdfBody
          data={pdf}
          onSelect={setSelection}
          position={tab.media}
          onPosition={(media) => onUpdate({ media })}
        />
      )}
      {tab.info.kind === "unsupported" && (
        <p className="file-message">此格式不提供内容预览，可下载原文件或在本机使用关联程序打开。</p>
      )}
      {!text && !blob && !pdf && !error && tab.info.kind !== "unsupported" && (
        <p className="file-message" role="status">
          正在读取当前文件…
        </p>
      )}
    </div>
  );
}
export function ImageBody({
  url,
  name,
  position,
  onPosition,
}: {
  url: string;
  name: string;
  position?: MediaPosition;
  onPosition: (position: MediaPosition) => void;
}) {
  const [zoom, setZoom] = useState(position?.zoom || 0);
  const [naturalWidth, setNaturalWidth] = useState(0);
  const [failed, setFailed] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const latestPosition = useRef(position);
  useLayoutEffect(() => {
    latestPosition.current = position;
  }, [position]);
  useLayoutEffect(() => {
    if (!naturalWidth || !viewport.current) return;
    viewport.current.scrollTop = latestPosition.current?.scrollTop || 0;
    viewport.current.scrollLeft = latestPosition.current?.scrollLeft || 0;
  }, [naturalWidth]);
  const changeZoom = (value: number) => {
    setZoom(value);
    onPosition({ zoom: value });
  };
  return (
    <div className="file-body">
      <div className="file-body-toolbar">
        <Button size="sm" variant="ghost" onClick={() => changeZoom(0)}>
          适应宽度
        </Button>
        <Button size="sm" variant="ghost" onClick={() => changeZoom(1)}>
          100%
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => changeZoom(Math.max(0.25, (zoom || 1) - 0.25))}
        >
          缩小
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => changeZoom(Math.min(4, (zoom || 1) + 0.25))}
        >
          放大
        </Button>
        <span>{zoom ? `${Math.round(zoom * 100)}%` : "适应宽度"}</span>
      </div>
      {failed ? (
        <p className="file-message" role="alert">
          图片无法解码，请下载原文件或在外部程序打开。
        </p>
      ) : (
        <div
          className="file-image"
          ref={viewport}
          onScroll={(event) =>
            onPosition({
              scrollTop: event.currentTarget.scrollTop,
              scrollLeft: event.currentTarget.scrollLeft,
            })
          }
        >
          <img
            src={url}
            alt={name}
            onLoad={(event) => setNaturalWidth(event.currentTarget.naturalWidth)}
            onError={() => setFailed(true)}
            style={
              zoom && naturalWidth ? { maxWidth: "none", width: naturalWidth * zoom } : undefined
            }
          />
        </div>
      )}
    </div>
  );
}
function useSessionFileService(props: PluginContext & { service?: FileWorkbenchService }) {
  const call = props.call;
  return useMemo(
    () =>
      props.service || {
        ...fileWorkbenchService,
        call: async <T,>(
          operation: string,
          input: object,
          _sessionId: string,
          signal?: AbortSignal,
        ) => (await call<{ value: T }>(operation, input, signal)).value,
      },
    [props.service, call],
  );
}

export function FileDirectory(props: PluginContext & { service?: FileWorkbenchService }) {
  const [refreshTick, setRefreshTick] = useState(0);
  const [collapseTick, setCollapseTick] = useState(0);
  const [filter, setFilter] = useState("");
  const active = useVisible(props.active);
  const [levels, setLevels] = useState(new Map<string, TreeState>());
  const report = useCallback((path: string, state?: TreeState) => {
    setLevels((previous) => {
      const next = new Map(previous);
      if (state) next.set(path, state);
      else next.delete(path);
      return next;
    });
  }, []);
  const noMatches =
    levels.get(props.cwd) === "none" &&
    [...levels.values()].every((state) => state === "none" || state === "empty");
  const rootName = nameOf(props.cwd) || props.cwd;
  return (
    <FileWorkbenchServiceContext value={useSessionFileService(props)}>
      <section className="file-rail" aria-label="工作区文件">
        <div className="file-body-toolbar">
          <span className="truncate font-medium text-foreground" title={props.cwd}>
            {rootName}
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="刷新目录"
            title="刷新目录"
            onClick={() => setRefreshTick((value) => value + 1)}
          >
            <RefreshCw className="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="收起全部目录"
            title="收起全部目录"
            onClick={() => setCollapseTick((value) => value + 1)}
          >
            <ChevronsDownUp className="size-3.5" />
          </Button>
        </div>
        <div className="border-b px-2 py-1.5">
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" />
            <Input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="筛选当前已展开文件名..."
              aria-label="筛选文件名"
              className="h-7 pl-7 pr-7 text-xs"
            />
            {filter && (
              <Button
                variant="ghost"
                size="icon-xs"
                className="absolute right-1"
                aria-label="清除筛选"
                onClick={() => setFilter("")}
              >
                <X className="size-3" />
              </Button>
            )}
          </div>
        </div>
        <nav className="file-directory" aria-label="目录树">
          {filter.trim() && noMatches && (
            <p className="file-message" role="status">
              已展开的目录中没有匹配的文件。可展开其他目录或清除筛选。
            </p>
          )}
          <Tree
            active={active}
            report={report}
            key={collapseTick}
            sessionId={props.sessionId}
            path={props.cwd}
            refreshTick={refreshTick}
            filter={filter.trim()}
            activePath={props.resource}
            onOpen={(path) => props.openTab("preview", { path })}
          />
        </nav>
      </section>
    </FileWorkbenchServiceContext>
  );
}
export function FileChanges(props: PluginContext & { service?: FileWorkbenchService }) {
  const payload = props.payload as { occurrenceId?: string } | undefined;
  const files = useSessionFileService(props);
  const active = useVisible(props.active);
  return (
    <FileWorkbenchServiceContext value={files}>
      <ChangesViewer
        active={active}
        key={JSON.stringify([props.sessionId, payload?.occurrenceId])}
        sessionId={props.sessionId}
        requested={payload?.occurrenceId}
        onOpen={async (path) => {
          props.openTab("preview", { path });
        }}
      />
    </FileWorkbenchServiceContext>
  );
}
export function FilePanel(props: PluginContext & { service?: FileWorkbenchService }) {
  return (
    <FileWorkbenchServiceContext value={useSessionFileService(props)}>
      <FilePanelContent {...props} />
    </FileWorkbenchServiceContext>
  );
}
function FilePanelContent({
  sessionId,
  resource,
  active,
  reference: referenceMaterial,
  payload,
}: PluginContext) {
  const { call, desktop } = useFileWorkbenchService();
  const [receipt, setReceipt] = useState<{ text: string }>();
  useEffect(() => {
    if (!receipt) return;
    const timer = window.setTimeout(() => setReceipt(undefined), 2000);
    return () => window.clearTimeout(timer);
  }, [receipt]);
  const onMaterial = useCallback<PluginContext["reference"]>(
    (material) => {
      const outcome = referenceMaterial(material);
      if (outcome !== "added" && outcome !== "existing")
        throw new Error("当前草稿未接收引用，请重新打开会话。");
      setReceipt({
        text:
          outcome === "existing"
            ? "草稿已有此引用"
            : material.type === "selection"
              ? "草稿已引用选区"
              : "草稿已引用文件路径",
      });
      return outcome;
    },
    [referenceMaterial],
  );
  const visibleConsumer = useVisible(active);
  const path = resource || (payload as { path?: string } | undefined)?.path || "";
  const cacheKey = JSON.stringify([sessionId, path]);
  const [layout, setLayout] = useState<Layout>(() => layouts.get(cacheKey) || {});
  const [editorPath, setEditorPath] = useState<string>();
  const [editorError, setEditorError] = useState("");
  const [editorRetry, setEditorRetry] = useState(0);
  useEffect(() => {
    if (!desktop || !visibleConsumer) return;
    let request: AbortController | undefined;
    const read = () => {
      request?.abort();
      const controller = (request = new AbortController());
      setEditorPath(undefined);
      setEditorError("");
      void desktop
        .editorPath(controller.signal)
        .then((path) => {
          if (!controller.signal.aborted) setEditorPath(path);
        })
        .catch((error) => {
          if (!controller.signal.aborted) setEditorError(messageOf(error));
        });
    };
    read();
    const unsubscribe = getSdk().host.onConfigurationChange(read);
    return () => {
      unsubscribe();
      request?.abort();
    };
  }, [desktop, visibleConsumer, editorRetry]);
  const [error, setError] = useState("");
  const [downloading, setDownloading] = useState(false);
  const downloadRequest = useRef<AbortController | null>(null);
  const reads = useRef(new Set<AbortController>());
  const mounted = useRef(true);
  const update = useCallback(
    (action: (previous: Layout) => Layout) => {
      setLayout((previous) => {
        const next = action(previous);
        setLayoutCache(cacheKey, next);
        return next;
      });
    },
    [cacheKey],
  );
  useEffect(() => {
    mounted.current = true;
    const owned = reads.current;
    return () => {
      mounted.current = false;
      for (const request of owned) request.abort();
      downloadRequest.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!visibleConsumer) {
      for (const request of reads.current) request.abort();
      downloadRequest.current?.abort();
    }
  }, [visibleConsumer]);
  useEffect(() => {
    if (!visibleConsumer || !path) return;
    const request = new AbortController();
    const owned = reads.current;
    owned.add(request);
    void call<FileInfo>("info", { path }, sessionId, request.signal)
      .then((info) => {
        if (request.signal.aborted) return;
        setError("");
        update((previous) => ({
          tab:
            previous.tab?.info.path === info.path
              ? {
                  ...previous.tab,
                  info: previous.tab.info.version === info.version ? info : previous.tab.info,
                }
              : { info, offset: 0, line: 1, scroll: 0, source: false },
        }));
      })
      .catch((error) => {
        if (!request.signal.aborted) setError(messageOf(error));
      })
      .finally(() => owned.delete(request));
    return () => request.abort();
  }, [path, sessionId, update, call, visibleConsumer]);
  const reference = useCallback(
    async (path: string) => {
      if (!active) return;
      const request = new AbortController();
      reads.current.add(request);
      try {
        const value = await call<{ material: MaterialReference }>(
          "reference",
          { path },
          sessionId,
          request.signal,
        );
        if (mounted.current && !request.signal.aborted) onMaterial(value.material);
      } finally {
        reads.current.delete(request);
      }
    },
    [sessionId, onMaterial, call, active],
  );
  const download = useCallback(
    async (path: string) => {
      if (!active) return;
      if (downloadRequest.current) throw new Error("已有文件正在读取，请完成或取消后再下载。");
      const request = new AbortController();
      downloadRequest.current = request;
      setDownloading(true);
      setError("");
      try {
        const info = await call<FileInfo>("info", { path }, sessionId, request.signal);
        if (desktop) {
          const result = await desktop.exportFile(info.requested, info.name);
          if (mounted.current) {
            notifyToast(result ? "原文件已另存。" : "已取消另存。", {
              tone: result ? "success" : undefined,
            });
          }
          return;
        }
        const bytes = await readComplete(info, sessionId, "download", request.signal, call);
        if (!mounted.current || request.signal.aborted) return;
        const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = info.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        notifyToast("原文件已开始下载。", { tone: "success" });
      } catch (error) {
        if (request.signal.aborted) {
          if (mounted.current) notifyToast("已取消下载。");
          return;
        }
        throw error;
      } finally {
        downloadRequest.current = null;
        if (mounted.current) setDownloading(false);
      }
    },
    [sessionId, call, desktop, active],
  );
  const tab = layout.tab;
  const needsEditor = tab && ["text", "markdown"].includes(tab.info.kind);
  return (
    <section className="file-rail" aria-label="文件预览">
      {error && (
        <p className="file-message" role="alert">
          {error}
        </p>
      )}
      {downloading && (
        <div className="file-body-toolbar">
          <span role="status">正在读取完整原文件…</span>
          <Button
            size="sm"
            variant="ghost"
            disabled={!!desktop}
            onClick={() => downloadRequest.current?.abort()}
          >
            取消读取
          </Button>
        </div>
      )}
      <div className="file-viewer">
        {tab ? (
          <>
            <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5">
              <span
                className="min-w-0 truncate font-mono text-xs text-muted-foreground"
                title={tab.info.path}
              >
                {tab.info.displayPath || tab.info.name}
              </span>
              {receipt && (
                <span role="status" className="ml-auto shrink-0 text-xs text-muted-foreground">
                  {receipt.text}
                </span>
              )}
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={
                  tab.info.displayPath && !/^(?:[a-z]:[/\\]|\/)/i.test(tab.info.displayPath)
                    ? "复制相对路径"
                    : "复制绝对路径"
                }
                title={tab.info.displayPath || tab.info.path}
                onClick={() => {
                  const text = tab.info.displayPath || tab.info.path;
                  void getSdk()
                    .host.files!.copyPath(text)
                    .then(() =>
                      notifyToast(
                        /^(?:[a-z]:[/\\]|\/)/i.test(text) ? "已复制绝对路径" : "已复制相对路径",
                        { tone: "success" },
                      ),
                    )
                    .catch(() => notifyToast("复制路径失败", { tone: "error" }));
                }}
              >
                <Copy className="size-3.5" />
              </Button>
            </div>
            {desktop && needsEditor && editorError && (
              <p role="alert" className="file-message">
                编辑器设置读取失败。{editorError}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setEditorRetry((value) => value + 1)}
                >
                  重试
                </Button>
              </p>
            )}
            <div className="file-actions">
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  void reference(tab.info.requested).catch((error) => setError(error.message))
                }
              >
                <Quote />
                引用文件路径
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  void download(tab.info.requested).catch((error) => setError(error.message))
                }
              >
                <Download />
                下载原文件
              </Button>
              {desktop && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={needsEditor && editorPath === undefined}
                  onClick={() =>
                    void desktop
                      .open(
                        tab.info.requested,
                        ["text", "markdown"].includes(tab.info.kind) ? editorPath || null : null,
                      )
                      .catch((failure) =>
                        setError(
                          typeof failure === "string"
                            ? failure
                            : failure instanceof Error
                              ? failure.message
                              : "外部程序未能打开，请重新选择程序或重试。",
                        ),
                      )
                  }
                >
                  {needsEditor && editorPath === undefined && !editorError
                    ? "正在读取设置…"
                    : "外部打开"}
                </Button>
              )}
            </div>
            <FileBody
              active={visibleConsumer}
              key={tab.info.path}
              tab={tab}
              sessionId={sessionId}
              onUpdate={(changes) =>
                update((previous) => ({
                  tab: previous.tab
                    ? {
                        ...previous.tab,
                        ...changes,
                        media: changes.media
                          ? { ...previous.tab.media, ...changes.media }
                          : previous.tab.media,
                      }
                    : previous.tab,
                }))
              }
              onMaterial={onMaterial}
            />
          </>
        ) : (
          <p className="file-message">从目录选择文件，或点击会话中的文件路径。</p>
        )}
      </div>
    </section>
  );
}

/** Nonvisual subscription, disposed by the host independently of tab mounting. */
function connectSession(context: PluginContext) {
  if (!context.active || !context.cwd) return;
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, context.signal]);
  let view: { token: string; generation: number; reading: boolean; notified: boolean } | undefined;
  const follow = async () => {
    const current = view;
    if (!current || current.reading || signal.aborted || document.hidden) return;
    current.reading = true;
    try {
      const { value } = await context.call<{
        value: { requests: { path: string; token: string }[] };
      }>("view", { token: current.token, generation: current.generation, active: true }, signal);
      if (!signal.aborted && !document.hidden && view === current)
        for (const request of value.requests)
          if (request.token === current.token) context.openTab("preview", { path: request.path });
    } catch {
      /* An inactive client must not replay an old open request. */
    } finally {
      current.reading = false;
      if (current.notified && view === current) {
        current.notified = false;
        void follow();
      }
    }
  };
  const release = () => {
    const current = view;
    view = undefined;
    if (current)
      void context
        .call(
          "view",
          {
            token: current.token,
            generation: current.generation,
            active: false,
          },
          new AbortController().signal,
        )
        .catch(() => {});
  };
  const visibilityChanged = () => {
    release();
    if (!document.hidden && !signal.aborted) {
      view = {
        token: crypto.randomUUID(),
        generation: ++viewGeneration,
        reading: false,
        notified: false,
      };
      void follow();
    }
  };
  const offEvent = context.onEvent?.("open-requested", (payload) => {
    const targetSession = (payload as { sessionId?: string } | undefined)?.sessionId;
    if (!view || (targetSession && targetSession !== context.sessionId)) return;
    if (view.reading) view.notified = true;
    else void follow();
  });
  visibilityChanged();
  // Desktop events wake the reader, but the host still requires a live lease.
  const timer = window.setInterval(
    () => void follow(),
    getSdk().host.isDesktop && offEvent ? 8000 : 4000,
  );
  document.addEventListener("visibilitychange", visibilityChanged);
  return () => {
    controller.abort();
    offEvent?.();
    clearInterval(timer);
    document.removeEventListener("visibilitychange", visibilityChanged);
    release();
  };
}
let viewGeneration = Date.now();
export function FileDelivery({ delivery, deliveries = [delivery], context }: PluginDeliveryProps) {
  const windows = /^[a-z]:[/\\]/i.test(context.cwd);
  const normalize = (path: string) => {
    const value = windows ? path.replaceAll("\\", "/") : path;
    const absolute = value.startsWith("/") || (windows && /^[a-z]:\//i.test(value));
    const parts = (
      absolute ? value : (windows ? context.cwd.replaceAll("\\", "/") : context.cwd) + "/" + value
    ).split("/");
    const result: string[] = [];
    for (const part of parts) {
      if (!part || part === ".") continue;
      if (part === "..") {
        if (result.length > (windows ? 1 : 0)) result.pop();
      } else result.push(part);
    }
    return (windows ? "" : "/") + result.join("/");
  };
  const keyOf = (path: string) => (windows ? path.toLowerCase() : path);
  const files = new Map<
    string,
    { records: (typeof delivery)[]; path: string; original: string; name: string }
  >();
  for (const record of deliveries) {
    const value = JSON.parse(record.payload) as { path: string; name?: string };
    if (typeof value.path !== "string") throw new Error("交付文件路径无效。");
    const path = normalize(value.path);
    const key = keyOf(path);
    const group = files.get(key);
    if (group) {
      group.records.push(record);
      continue;
    }
    files.set(key, {
      records: [record],
      original: value.path,
      path: windows ? path.replaceAll("/", "\\") : path,
      name: value.name || nameOf(value.path),
    });
  }
  const counts = new Map<string, number>();
  for (const { name } of files.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
  const root = normalize(context.cwd).replace(/\/$/, "");
  const changes = delivery.kind === "file-change";
  const action = changes ? "查看变更" : "打开文件";
  return (
    <section className="file-result-card">
      <strong>{changes ? "变更文件" : "交付文件"}</strong>
      {[...files.values()].map(({ records, path, name, original }) => {
        const inWorkspace = keyOf(normalize(path)).startsWith(keyOf(root) + "/");
        const label =
          counts.get(name) === 1 ? name : inWorkspace ? path.slice(root.length + 1) : path;
        const multiple = changes && records.length > 1;
        return (
          <div key={path} className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1" title={path}>
              {label}
              {multiple && " · " + records.length + " 次修改"}
            </span>
            {(changes ? records : records.slice(0, 1)).map((record, index) => (
              <Button
                key={index}
                variant="outline"
                size="sm"
                aria-label={[action, label, multiple ? "第" + (index + 1) + "次" : ""]
                  .join(" ")
                  .trim()}
                onClick={() =>
                  context.openTab(
                    changes ? "changes" : "preview",
                    changes ? { changes: true, occurrenceId: record.originId } : { path: original },
                  )
                }
              >
                {multiple ? "第" + (index + 1) + "次" : action}
              </Button>
            ))}
          </div>
        );
      })}
    </section>
  );
}
const plugin: PluginWebModule = {
  id,
  apiVersion: 1,
  ownsConfiguration: true,
  pages: [{ id: "editor", component: Page }],
  tabs: [
    {
      id: "files",
      component: FileDirectory,
      icon: Folder,
      description: "浏览工作区目录与文件",
    },
    {
      id: "preview",
      component: FilePanel,
      icon: File,
      resourceKey: (payload) => (payload as { path?: string } | undefined)?.path || "",
      title: (path) => nameOf(path),
    },
    {
      id: "changes",
      component: FileChanges,
      icon: FileDiff,
      description: "查看会话操作与 Git 差异",
    },
  ],
  deliveries: [
    { id: "file-link", version: 1, component: FileDelivery },
    { id: "file-change", version: 1, component: FileDelivery },
  ],
  connectSession,
};

export default function createPlugin(sdk: PluginWebSDK) {
  bindSdk(sdk);
  return plugin;
}
