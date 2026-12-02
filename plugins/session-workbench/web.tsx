import { useEffect, useRef, useState } from "react";
import { ExternalLink, RefreshCw, RotateCw } from "lucide-react";
import type { PluginWebFactory } from "@moon/plugin-sdk";
import "./scope.css";

const factory: PluginWebFactory = (sdk) => {
  const { Alert, AlertTitle, AlertDescription, Button, Skeleton } = sdk.ui;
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

  function Page() {
    const [status, setStatus] = useState<WorkbenchStatus>();
    const [error, setError] = useState("");
    const [reading, setReading] = useState(true);
    const [action, setAction] = useState("");
    const [revision, refresh] = useState(0);
    const lifetime = useRef<AbortController | null>(null);

    useEffect(() => {
      const controller = new AbortController();
      lifetime.current = controller;
      let timer: ReturnType<typeof setTimeout>;
      let delay = 1000;
      async function read() {
        setReading(true);
        try {
          const next = await invoke<WorkbenchStatus>("status", {}, controller.signal);
          if (controller.signal.aborted) return;
          setStatus(next);
          setError("");
          if (next.running) return;
        } catch (reason) {
          if (controller.signal.aborted) return;
          setError(message(reason));
          setStatus(undefined);
        } finally {
          if (!controller.signal.aborted) setReading(false);
        }
        timer = setTimeout(read, delay);
        delay = Math.min(delay * 2, 15000);
      }
      void read();
      return () => {
        controller.abort();
        clearTimeout(timer);
      };
    }, [revision]);

    async function act(name: "open" | "reload") {
      const signal = lifetime.current?.signal;
      if (!signal || signal.aborted || action) return;
      setAction(name);
      setError("");
      try {
        if (name === "reload") {
          await invoke("reload", {}, signal);
          if (!signal.aborted) refresh((v) => v + 1);
        } else if (status?.running) {
          await sdk.host.openLocalUrl(status.url);
        }
      } catch (reason) {
        if (!signal.aborted) setError(message(reason));
      } finally {
        if (!signal.aborted) setAction("");
      }
    }
    const restart = (
      <Button variant="outline" disabled={!!action} onClick={() => void act("reload")}>
        <RotateCw />
        {action === "reload" ? "正在重连…" : status?.running ? "重连共享服务" : "恢复服务"}
      </Button>
    );
    return (
      <section
        aria-label="会话工作台服务"
        className="mx-auto grid w-full max-w-3xl min-w-0 gap-6 py-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="grid gap-2">
            <h2 className="text-lg font-semibold tracking-tight">会话工作台</h2>
            {status ? (
              <span className="flex items-center gap-2 text-sm font-medium">
                <span
                  aria-hidden
                  className={
                    status.running
                      ? "size-2 rounded-full bg-[var(--status-success)]"
                      : "size-2 rounded-full bg-muted-foreground"
                  }
                />
                {status.running ? "已连接" : "服务未连接"}
              </span>
            ) : error ? (
              <span>连接状态未知</span>
            ) : (
              <Skeleton aria-label="正在读取连接状态" className="h-5 w-24" />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              title={reading ? "正在读取状态" : "刷新状态"}
              aria-label={reading ? "正在读取状态" : "刷新状态"}
              disabled={!!action || reading}
              onClick={() => refresh((v) => v + 1)}
            >
              <RefreshCw className={reading ? "motion-safe:animate-spin" : undefined} />
            </Button>
            {status?.running ? (
              <Button disabled={!!action || sdk.host.isRemote} onClick={() => void act("open")}>
                <ExternalLink />
                打开会话工作台
              </Button>
            ) : (
              (status || error) && restart
            )}
          </div>
        </div>
        {(error || status?.issue || status?.logIssue) && (
          <Alert>
            <AlertTitle>服务需要处理</AlertTitle>
            <AlertDescription className="break-all">
              {error || status?.issue || status?.logIssue}
            </AlertDescription>
          </Alert>
        )}
        {status && (
          <section className="grid gap-3 border-t pt-5">
            <h3 className="text-sm font-semibold">本机服务</h3>
            <div className="flex flex-wrap items-center justify-between gap-4 py-2">
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">工作台地址</p>
                <p className="mt-1 font-mono text-sm break-all select-all">{status.url}</p>
              </div>
              {status.running && restart}
            </div>
          </section>
        )}
      </section>
    );
  }

  return {
    id: "session-workbench",
    apiVersion: 1,
    pages: [{ id: "workbench", component: Page }],
  };
};

export default factory;
