import { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, Copy, ExternalLink, RefreshCw, RotateCw } from "lucide-react";
import type { PluginWebFactory } from "@moon/plugin-sdk";
import "./scope.css";

const factory: PluginWebFactory = (sdk) => {
  const { Alert, AlertTitle, AlertDescription, Button, Input, Skeleton } = sdk.ui;
  type WorkbenchStatus = {
    running: boolean;
    url: string;
    port: number;
    revision: number;
    issue: string;
    logIssue: string;
  };

  const invoke = async <T,>(name: string, input: object, signal?: AbortSignal) =>
    (await sdk.call<{ value: T }>(name, input, undefined, signal)).value;

  const message = (error: unknown) => {
    if (error instanceof Error && error.message.trim()) return error.message;
    if (typeof error === "string" && error.trim()) return error;
    return "操作未确认，请重新读取。";
  };

  const actionTitles = {
    status: "读取状态失败",
    open: "打开工作台失败",
    restart: "重启共享服务失败",
    save: "保存端口失败",
    copy: "复制地址失败",
  };

  type Action = keyof typeof actionTitles;

  function Page() {
    const [value, setValue] = useState<WorkbenchStatus>();
    const [portDraft, setPortDraft] = useState<string>();
    const [error, setError] = useState<{ action: Action; message: string }>();
    const [copied, setCopied] = useState(false);
    const [activeAction, setActiveAction] = useState<Action>();
    const pending = activeAction !== undefined;
    const copyTimer = useRef<number | undefined>(undefined);
    const lifetime = useRef<AbortController | null>(null);
    const busy = useRef(false);

    const readStatus = async (signal: AbortSignal) => {
      const next = await invoke<WorkbenchStatus>("status", {}, signal);
      if (!signal.aborted) setValue(next);
    };

    useEffect(() => {
      const controller = new AbortController();
      lifetime.current = controller;
      void invoke<WorkbenchStatus>("status", {}, controller.signal)
        .then((next) => {
          if (!controller.signal.aborted) setValue(next);
        })
        .catch((reason) => {
          if (!controller.signal.aborted) setError({ action: "status", message: message(reason) });
        });
      return () => {
        controller.abort();
        window.clearTimeout(copyTimer.current);
        lifetime.current = null;
      };
    }, []);

    const run = async (name: Action, action: (signal: AbortSignal) => Promise<void>) => {
      const controller = lifetime.current;
      if (!controller || controller.signal.aborted || busy.current) return;
      busy.current = true;
      setActiveAction(name);
      setError(undefined);
      try {
        await action(controller.signal);
      } catch (reason) {
        if (!controller.signal.aborted) setError({ action: name, message: message(reason) });
      } finally {
        busy.current = false;
        if (!controller.signal.aborted) setActiveAction(undefined);
      }
    };

    const copy = async (text: string, signal: AbortSignal) => {
      await navigator.clipboard.writeText(text);
      if (!signal.aborted) {
        setCopied(true);
        window.clearTimeout(copyTimer.current);
        copyTimer.current = window.setTimeout(() => {
          setCopied(false);
        }, 1600);
      }
    };

    const port = portDraft ?? String(value?.port ?? "");
    const invalidPort = !/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535;
    const dirty = value && Number(port) !== value.port;

    const restartButton = (
      <Button
        variant="outline"
        className="self-start text-xs"
        disabled={pending}
        onClick={() =>
          void run("restart", async (signal) => {
            await invoke("reload", {}, signal);
            await readStatus(signal);
          })
        }
      >
        <RotateCw className="size-3.5" />
        {activeAction === "restart" ? "重启中…" : value?.running ? "重启共享服务" : "恢复服务"}
      </Button>
    );

    return (
      <div className="flex min-w-0 flex-col gap-4" aria-label="Moon Skill 工作台">
        {error && (
          <Alert>
            <AlertTitle>{actionTitles[error.action]}</AlertTitle>
            <AlertDescription>
              {error.message}
              {!value && (
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() => void run("status", readStatus)}
                >
                  重新读取状态
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}
        {(value?.issue || value?.logIssue) && (
          <Alert>
            <AlertTitle>服务需要处理</AlertTitle>
            <AlertDescription>{value.issue || value.logIssue}</AlertDescription>
          </Alert>
        )}
        {!value ? (
          error ? null : (
            <div role="status" className="grid gap-4 rounded-xl border bg-card px-5 py-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-sm text-muted-foreground">正在连接本机工作台…</span>
                <div aria-hidden="true" className="flex gap-2">
                  <Skeleton className="h-8 w-20" />
                  <Skeleton className="h-8 w-24" />
                </div>
              </div>
              <div aria-hidden="true" className="border-t pt-3">
                <Skeleton className="h-5 w-20" />
              </div>
            </div>
          )
        ) : (
          <section
            className="flex flex-col gap-4 rounded-xl border bg-card px-5 py-4"
            aria-label="Skill 工作台服务与入口"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  aria-hidden="true"
                  className={
                    value.running
                      ? "size-2 rounded-full bg-emerald-500"
                      : "size-2 rounded-full bg-muted-foreground/40"
                  }
                />
                <span className="text-sm font-medium">
                  {value.running ? "本机监听中" : "未监听"}
                </span>
                <span className="text-xs text-muted-foreground">仅本机 127.0.0.1</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  className="text-xs"
                  disabled={pending}
                  onClick={() => void run("status", readStatus)}
                >
                  <RefreshCw className="size-3.5" />
                  {activeAction === "status" ? "刷新中…" : "刷新状态"}
                </Button>
                {value.running ? (
                  <Button
                    className="text-xs"
                    disabled={pending || !value.running || sdk.host.isRemote}
                    onClick={() =>
                      void run("open", async (signal) => {
                        if (signal.aborted) return;
                        await sdk.host.openLocalUrl(value.url);
                      })
                    }
                  >
                    <ExternalLink className="size-3.5" />
                    打开工作台
                  </Button>
                ) : (
                  restartButton
                )}
              </div>
            </div>

            <details className="group border-t pt-3">
              <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 rounded-md text-sm font-medium text-foreground select-none focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                <ChevronRight
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
                />
                服务设置
              </summary>
              <div className="mt-3 flex flex-col gap-3">
                <p className="text-xs text-muted-foreground">
                  重启或更改端口会短暂中断共享工作台。
                </p>
                {value.running && restartButton}
                <div className="grid gap-x-4 gap-y-3 border-t pt-4 sm:grid-cols-[64px_minmax(0,1fr)] sm:items-center">
                  <label
                    htmlFor="skill-workbench-port"
                    className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                  >
                    共享监听端口
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      id="skill-workbench-port"
                      type="number"
                      min={1024}
                      max={65535}
                      className="h-8 w-28 font-mono text-xs"
                      value={port}
                      aria-describedby={invalidPort ? "skill-port-error" : undefined}
                      aria-invalid={invalidPort}
                      onChange={(event) =>
                        setPortDraft(
                          event.target.value === String(value.port)
                            ? undefined
                            : event.target.value,
                        )
                      }
                      disabled={pending || sdk.host.isRemote}
                    />
                    <Button
                      variant="outline"
                      className="text-xs"
                      disabled={pending || invalidPort || !dirty || sdk.host.isRemote}
                      onClick={() =>
                        void run("save", async (signal) => {
                          const next = await invoke<WorkbenchStatus>(
                            "save",
                            { revision: value.revision, port: Number(port) },
                            signal,
                          );
                          if (!signal.aborted) {
                            setValue(next);
                            setPortDraft(undefined);
                            sdk.host.refresh();
                            sdk.host.notify("端口已保存", { tone: "success" });
                          }
                        })
                      }
                    >
                      {activeAction === "save" ? "保存中…" : "保存端口"}
                    </Button>
                    {invalidPort && (
                      <span id="skill-port-error" className="text-xs text-destructive">
                        请输入 1024–65535 之间的端口
                      </span>
                    )}
                  </div>

                  <span className="text-xs font-medium whitespace-nowrap text-muted-foreground">
                    工作台地址
                  </span>
                  <div className="flex min-w-0 items-center gap-2">
                    <div
                      aria-label="工作台地址"
                      className="flex h-8 min-w-0 flex-1 items-center rounded-lg bg-muted/60 px-3 font-mono text-xs text-foreground"
                    >
                      <span className="truncate select-all" title={value.url}>
                        {value.url}
                      </span>
                    </div>
                    <Button
                      variant="outline"
                      className="text-xs"
                      disabled={pending}
                      onClick={() => void run("copy", (signal) => copy(value.url, signal))}
                    >
                      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                      {copied ? "已复制" : "复制"}
                    </Button>
                  </div>
                </div>
              </div>
            </details>
          </section>
        )}
      </div>
    );
  }

  return {
    id: "skill-workbench",
    apiVersion: 1,
    pages: [{ id: "workbench", component: Page }],
  };
};

export default factory;
