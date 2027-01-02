import { useCallback, useEffect, useRef, useState } from "react";
import type { PluginOpenResult, PluginWebModule, PluginWebSDK } from "@moon/plugin-sdk";
import { Check, ChevronRight, Copy, ExternalLink, RefreshCw } from "lucide-react";
import "./scope.css";

type BoardState = "missing" | "running" | "external" | "stopped" | "occupied";
type TaskInfo = {
  action: "install" | "upgrade" | "uninstall";
  state: "running" | "succeeded" | "failed";
  phase: string;
  error: string;
};
type Status = {
  version: string;
  latest: string;
  directory: string;
  origin: string;
  inspector: boolean;
  state: BoardState;
  detail: string;
  task: TaskInfo | null;
};
type Settings = {
  boardName: string;
  defaultChannel: string;
  defaultActor: string;
  port: number;
  external: boolean;
};
type ConfigBaseline = {
  revision: number;
  enabled: boolean;
  settings: Settings;
};

const stateMeta: Record<BoardState, { label: string; tone: "ok" | "idle" | "error" }> = {
  running: { label: "运行中", tone: "ok" },
  external: { label: "外部服务", tone: "ok" },
  stopped: { label: "已停止", tone: "idle" },
  missing: { label: "未安装", tone: "idle" },
  occupied: { label: "端口不可用", tone: "error" },
};

const confirmCopy = {
  uninstall: {
    title: "卸载全局 @vercel/board？",
    description: "本机其他依赖此全局 npm 包的工具也会受到影响。看板数据和附件会保留。",
    confirmLabel: "确认卸载",
    destructive: true,
  },
  upgrade: {
    title: "更新全局 @vercel/board？",
    description: "将通过本机 npm 更新到最新稳定版。请确认没有其他进程占用全局包。",
    confirmLabel: "确认更新",
    destructive: false,
  },
} as const;
type ConfirmAction = keyof typeof confirmCopy;

const boardNamePattern = /^(?!.*\.\.)(?!\.$)[^\\/\x00<>:"|?*]+$/;
const channelPattern =
  /^(?!([0-9]+|msg_[0-9a-f-]{36}_[1-9][0-9]*|thr_[0-9a-f-]{36})$)[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*$/;
const actorPattern =
  /^[a-zA-Z][a-zA-Z0-9-]*(?:\/[a-zA-Z0-9](?:[a-zA-Z0-9_-]*[a-zA-Z0-9])?)*$/;

function StatusDot({ tone }: { tone: "ok" | "idle" | "error" }) {
  return (
    <span
      aria-hidden="true"
      className={
        tone === "ok"
          ? "size-2 shrink-0 rounded-full bg-emerald-500"
          : tone === "error"
            ? "size-2 shrink-0 rounded-full bg-destructive"
            : "size-2 shrink-0 rounded-full bg-muted-foreground/40"
      }
    />
  );
}

function errorText(error: unknown) {
  return error instanceof Error && error.message.trim()
    ? error.message
    : "操作未确认，请刷新状态后重试。";
}

export default function createPlugin(sdk: PluginWebSDK): PluginWebModule {
  const {
    Alert,
    AlertDescription,
    AlertTitle,
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    Badge,
    Button,
    Input,
    Skeleton,
    Switch,
  } = sdk.ui;

  function Page() {
    const [status, setStatus] = useState<Status>();
    const [baseline, setBaseline] = useState<ConfigBaseline>();
    const [boardName, setBoardName] = useState("moon");
    const [defaultChannel, setDefaultChannel] = useState("general");
    const [defaultActor, setDefaultActor] = useState("moon");
    const [portText, setPortText] = useState("4100");
    const [external, setExternal] = useState(false);

    const [action, setAction] = useState("status");
    const [error, setError] = useState("");
    const [conflict, setConflict] = useState(false);
    const [confirm, setConfirm] = useState<{ action: ConfirmAction; status: Status }>();
    const [copiedKey, setCopiedKey] = useState<"" | "api" | "cmd">("");

    const mounted = useRef(false);
    const busyRef = useRef(false);
    const dirtyRef = useRef(false);
    const baselineRevRef = useRef<number | null>(null);
    const lifetime = useRef<AbortController | null>(null);

    const applySnapshot = useCallback((nextBaseline: ConfigBaseline, nextStatus: Status) => {
      baselineRevRef.current = nextBaseline.revision;
      setBaseline(nextBaseline);
      setBoardName(nextBaseline.settings.boardName);
      setDefaultChannel(nextBaseline.settings.defaultChannel);
      setDefaultActor(nextBaseline.settings.defaultActor);
      setPortText(String(nextBaseline.settings.port));
      setExternal(nextBaseline.settings.external);
      setStatus(nextStatus);
      setConflict(false);
    }, []);

    const fetchStatus = useCallback(async (signal: AbortSignal) => {
      const [item, res] = await Promise.all([
        sdk.host.readConfiguration(signal),
        sdk.call<{ value: Status; settings: Settings }>("status", {}, undefined, signal),
      ]);
      if (!item) throw new Error("无法读取 Board 插件配置。");
      return {
        baseline: {
          revision: item.revision,
          enabled: item.enabled,
          settings: res.settings,
        },
        status: res.value,
      };
    }, []);

    const sync = useCallback(
      async (force = false) => {
        const controller = lifetime.current;
        if (!controller || controller.signal.aborted || busyRef.current) return;
        try {
          const fresh = await fetchStatus(controller.signal);
          if (!mounted.current || controller.signal.aborted) return;
          if (!force && dirtyRef.current) {
            setStatus(fresh.status);
            if (
              baselineRevRef.current !== null &&
              fresh.baseline.revision !== baselineRevRef.current
            ) {
              setConflict(true);
            }
            return;
          }
          applySnapshot(fresh.baseline, fresh.status);
          setError("");
        } catch (reason) {
          if (mounted.current && !controller.signal.aborted) {
            setError(errorText(reason));
          }
        }
      },
      [applySnapshot, fetchStatus],
    );

    useEffect(() => {
      mounted.current = true;
      const controller = new AbortController();
      lifetime.current = controller;
      setAction("status");
      void sync(true).finally(() => {
        if (mounted.current && !controller.signal.aborted) setAction("");
      });
      const offStatus = sdk.onEvent("status-changed", () => void sync(false));
      const offConfig = sdk.host.onConfigurationChange(() => void sync(false));
      return () => {
        mounted.current = false;
        controller.abort();
        lifetime.current = null;
        offStatus();
        offConfig();
      };
    }, [sync]);

    const runAction = async (
      name: string,
      work: (signal: AbortSignal) => Promise<void>,
    ) => {
      const controller = lifetime.current;
      if (!controller || controller.signal.aborted || busyRef.current) return;
      busyRef.current = true;
      setAction(name);
      setError("");
      try {
        await work(controller.signal);
      } catch (reason) {
        if (mounted.current && !controller.signal.aborted) {
          setError(errorText(reason));
        }
      } finally {
        busyRef.current = false;
        if (mounted.current && !controller.signal.aborted) setAction("");
      }
    };

    const trimmedName = boardName.trim();
    const trimmedChannel = defaultChannel.trim();
    const trimmedActor = defaultActor.trim().toLowerCase();
    const parsedPort = /^\d+$/.test(portText.trim()) ? Number(portText.trim()) : NaN;

    const invalidName =
      !external &&
      (trimmedName.length === 0 || trimmedName.length > 64 || !boardNamePattern.test(trimmedName));
    const invalidChannel =
      trimmedChannel.length === 0 ||
      trimmedChannel.length > 2048 ||
      !channelPattern.test(trimmedChannel);
    const invalidActor =
      trimmedActor.length === 0 || trimmedActor.length > 128 || !actorPattern.test(trimmedActor);
    const invalidPort = !Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535;
    const hasInvalid = invalidName || invalidChannel || invalidActor || invalidPort;

    const nextSettings: Settings = {
      boardName: trimmedName || baseline?.settings.boardName || "moon",
      defaultChannel: trimmedChannel,
      defaultActor: trimmedActor,
      port: Number.isInteger(parsedPort) ? parsedPort : (baseline?.settings.port ?? 4100),
      external,
    };

    const dirty = Boolean(
      baseline &&
        (nextSettings.boardName !== baseline.settings.boardName ||
          nextSettings.defaultChannel !== baseline.settings.defaultChannel ||
          nextSettings.defaultActor !== baseline.settings.defaultActor ||
          nextSettings.port !== baseline.settings.port ||
          nextSettings.external !== baseline.settings.external),
    );
    dirtyRef.current = dirty;

    const busy = Boolean(action) || status?.task?.state === "running";
    const running = status?.state === "running";
    const processLocked = running;
    const canReplace = status?.state === "stopped";
    const canOpen =
      Boolean(status?.inspector) || (status?.state === "stopped" && !baseline?.settings.external);

    const handleRefresh = () =>
      void runAction("status", async (signal) => {
        const fresh = await fetchStatus(signal);
        if (!mounted.current || signal.aborted) return;
        if (dirtyRef.current) {
          setStatus(fresh.status);
          if (fresh.baseline.revision !== baselineRevRef.current) setConflict(true);
        } else {
          applySnapshot(fresh.baseline, fresh.status);
        }
        sdk.host.notify("状态已刷新", { tone: "success" });
      });

    const handleSave = () => {
      if (!baseline || hasInvalid || conflict) return;
      void runAction("save", async (signal) => {
        const current = await sdk.host.readConfiguration(signal);
        if (!current || current.revision !== baseline.revision) {
          setConflict(true);
          throw new Error("配置已被外部修改，已保留当前输入。");
        }
        const saved = await sdk.host.configure(
          {
            revision: baseline.revision,
            enabled: baseline.enabled,
            configuration: JSON.stringify(nextSettings),
          },
          signal,
        );
        sdk.host.refresh();
        const res = await sdk.call<{ value: Status; settings: Settings }>(
          "status",
          {},
          undefined,
          signal,
        );
        if (!mounted.current || signal.aborted) return;
        applySnapshot(
          { revision: saved.revision, enabled: saved.enabled, settings: res.settings },
          res.value,
        );
        sdk.host.notify("Board 配置已保存", { tone: "success" });
      });
    };

    const handleService = (op: "open" | "start" | "stop" | "restart" | "checkUpdate" | "install" | "upgrade" | "uninstall", expected?: Status) =>
      void runAction(op, async (signal) => {
        const input =
          op === "upgrade"
            ? { version: expected?.version ?? "", latest: expected?.latest ?? "" }
            : op === "uninstall"
              ? { version: expected?.version ?? "" }
              : {};
        if (op === "open") {
          const res = await sdk.call<PluginOpenResult>("open", {}, undefined, signal);
          if (!mounted.current || signal.aborted) return;
          if (res.kind === "url") await sdk.host.openLocalUrl(res.url);
          else setError(res.message || "Inspector 不可用，请检查 Board 服务状态。");
          const refreshed = await sdk.call<{ value: Status }>("status", {}, undefined, signal);
          if (mounted.current && !signal.aborted) setStatus(refreshed.value);
          return;
        }
        const res = await sdk.call<{ value: Status }>(op, input, undefined, signal);
        if (!mounted.current || signal.aborted) return;
        setStatus(res.value);
        const notices: Partial<Record<typeof op, string>> = {
          start: baseline?.settings.external ? "已连接外部 Board 服务" : "Board 服务已启动",
          stop: "Board 服务已停止",
          restart: "Board 服务已重启",
          install: `已安装 @vercel/board v${res.value.version}`,
          upgrade: `已更新至 @vercel/board v${res.value.version}`,
          uninstall: "已卸载全局 @vercel/board",
          checkUpdate:
            res.value.latest && res.value.latest !== res.value.version
              ? `发现新版本 v${res.value.latest}`
              : "当前已是最新版本",
        };
        if (notices[op]) sdk.host.notify(notices[op]!, { tone: "success" });
      });

    const copyText = (key: "api" | "cmd", value: string, label: string) => {
      void navigator.clipboard
        .writeText(value)
        .then(() => {
          if (!mounted.current) return;
          setCopiedKey(key);
          sdk.host.notify(`已复制${label}`, { tone: "success" });
          window.setTimeout(() => {
            if (mounted.current) setCopiedKey((curr) => (curr === key ? "" : curr));
          }, 1600);
        })
        .catch(() => {
          if (mounted.current) setError(`无法访问剪贴板，请手动复制${label}。`);
        });
    };

    const standaloneCmd =
      status?.directory && baseline
        ? `vb serve --dir "${status.directory}" --port ${baseline.settings.port}`
        : "";
    const meta = status ? stateMeta[status.state] : undefined;
    const hasUpdate = Boolean(status?.version && status?.latest && status.version !== status.latest);

    return (
      <div className="flex min-w-0 flex-col gap-4 text-sm" aria-busy={busy}>
        {error && (
          <Alert variant="destructive" role="alert">
            <AlertTitle>操作未完成</AlertTitle>
            <AlertDescription className="flex flex-col gap-2 break-words">
              <span>{error}</span>
              {!status && (
                <Button
                  variant="outline"
                  size="sm"
                  className="self-start"
                  disabled={busy}
                  onClick={handleRefresh}
                >
                  重试
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}

        {conflict && (
          <Alert>
            <AlertTitle>配置已被外部更新</AlertTitle>
            <AlertDescription className="flex flex-col gap-2">
              <span>当前输入已保留。请重新加载最新配置后再保存。</span>
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                disabled={busy}
                onClick={() => void runAction("status", async (signal) => {
                  const fresh = await fetchStatus(signal);
                  if (mounted.current && !signal.aborted) applySnapshot(fresh.baseline, fresh.status);
                })}
              >
                放弃草稿并重新加载
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {!status ? (
          !error && (
            <div className="flex flex-col gap-4" aria-label="正在读取 Board 状态">
              <Skeleton className="h-32 w-full rounded-xl" />
              <Skeleton className="h-44 w-full rounded-xl" />
              <Skeleton className="h-28 w-full rounded-xl" />
            </div>
          )
        ) : (
          <>
            {/* Card 1 · 服务与 Inspector */}
            <section className="flex flex-col gap-3 rounded-xl border bg-card p-4" aria-label="服务与 Inspector">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <StatusDot tone={meta!.tone} />
                  <h3 className="text-sm font-medium">服务与 Inspector</h3>
                  <Badge
                    variant={
                      meta!.tone === "error"
                        ? "destructive"
                        : meta!.tone === "ok"
                          ? "secondary"
                          : "outline"
                    }
                    className="font-normal"
                  >
                    {meta!.label}
                  </Badge>
                  {status.state !== "missing" && (
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">
                      端口 {baseline?.settings.port}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" size="sm" disabled={busy} onClick={handleRefresh}>
                    <RefreshCw className={action === "status" ? "size-3.5 animate-spin" : "size-3.5"} />
                    {action === "status" ? "刷新中…" : "刷新"}
                  </Button>
                  {status.state === "missing" ? (
                    <Button size="sm" disabled={busy} onClick={() => handleService("install")}>
                      {action === "install" ? "安装中…" : "安装官方 Board"}
                    </Button>
                  ) : (
                    <>
                      {canOpen && (
                        <Button size="sm" disabled={busy} onClick={() => handleService("open")}>
                          <ExternalLink className="size-3.5" />
                          {action === "open" ? "打开中…" : "打开 Inspector"}
                        </Button>
                      )}
                      {status.state === "stopped" && (
                        <Button variant="outline" size="sm" disabled={busy} onClick={() => handleService("start")}>
                          {action === "start"
                            ? baseline?.settings.external ? "检测中…" : "启动中…"
                            : baseline?.settings.external ? "检测连接" : "启动服务"}
                        </Button>
                      )}
                      {running && (
                        <>
                          <Button variant="outline" size="sm" disabled={busy} onClick={() => handleService("restart")}>
                            {action === "restart" ? "重启中…" : "重启"}
                          </Button>
                          <Button variant="outline" size="sm" disabled={busy} onClick={() => handleService("stop")}>
                            {action === "stop" ? "停止中…" : "停止"}
                          </Button>
                        </>
                      )}
                    </>
                  )}
                </div>
              </div>

              {status.state === "missing" && (
                <p className="text-xs text-muted-foreground">
                  尚未安装官方 <code className="font-mono">@vercel/board</code>。安装后可从插件列表直接点击打开 Inspector。
                </p>
              )}

              {status.detail && (
                <p
                  role={status.state === "occupied" ? "alert" : "status"}
                  className={
                    status.state === "occupied"
                      ? "text-xs text-destructive"
                      : "text-xs text-muted-foreground"
                  }
                >
                  {status.detail}
                </p>
              )}

              {status.state !== "missing" && (
                <div className="flex flex-col gap-2 border-t pt-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 text-muted-foreground">API</span>
                      <code className="min-w-0 select-all break-all font-mono">
                        {status.origin}/api/board
                      </code>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 shrink-0 px-2 text-xs"
                      onClick={() => copyText("api", `${status.origin}/api/board`, " API 地址")}
                    >
                      {copiedKey === "api" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                      {copiedKey === "api" ? "已复制" : "复制"}
                    </Button>
                  </div>

                  {standaloneCmd && (
                    <details className="group">
                      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
                        <ChevronRight className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
                        <span>独立终端启动命令</span>
                      </summary>
                      <div className="mt-2 flex items-start justify-between gap-2 rounded-lg border bg-muted/30 p-2.5">
                        <code className="min-w-0 select-all break-all font-mono text-xs">
                          {standaloneCmd}
                        </code>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 shrink-0 px-2 text-xs"
                          onClick={() => copyText("cmd", standaloneCmd, "启动命令")}
                        >
                          {copiedKey === "cmd" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                          {copiedKey === "cmd" ? "已复制" : "复制"}
                        </Button>
                      </div>
                    </details>
                  )}
                </div>
              )}
            </section>

            {/* Card 2 · 服务配置 */}
            {baseline && (
              <section className="flex flex-col gap-4 rounded-xl border bg-card p-4" aria-label="服务配置">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-medium">服务配置</h3>
                  {dirty && (
                    <span className="text-xs text-muted-foreground" role="status">
                      有未保存的修改
                    </span>
                  )}
                </div>

                <div className="grid gap-x-4 gap-y-3 border-t pt-4 sm:grid-cols-[112px_minmax(0,1fr)] sm:items-center">
                  <label
                    htmlFor="board-external"
                    className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                  >
                    连接外部服务
                  </label>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs text-muted-foreground">
                      {processLocked
                        ? "停止托管服务后可切换连接模式"
                        : "连接已手动启动的本机 vb serve，Moon 不会接管其启停"}
                    </span>
                    <Switch
                      id="board-external"
                      checked={external}
                      disabled={busy || processLocked}
                      onCheckedChange={setExternal}
                    />
                  </div>

                  {!external && (
                    <>
                      <label
                        htmlFor="board-name"
                        className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                      >
                        看板名称
                      </label>
                      <div className="flex flex-col gap-1">
                        <Input
                          id="board-name"
                          className="h-8 text-xs"
                          placeholder="moon"
                          maxLength={64}
                          disabled={busy || processLocked}
                          aria-invalid={invalidName}
                          value={boardName}
                          onChange={(e) => setBoardName(e.target.value)}
                        />
                        {invalidName && (
                          <span className="text-xs text-destructive">
                            请输入 1–64 个字符，不能包含路径分隔符或特殊符号
                          </span>
                        )}
                      </div>
                    </>
                  )}

                  <label
                    htmlFor="board-port"
                    className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                  >
                    本机端口
                  </label>
                  <div className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        id="board-port"
                        type="number"
                        min={1024}
                        max={65535}
                        placeholder="4100"
                        className="h-8 w-28 font-mono text-xs"
                        disabled={busy || processLocked}
                        aria-invalid={invalidPort}
                        value={portText}
                        onChange={(e) => setPortText(e.target.value)}
                      />
                      {processLocked && (
                        <span className="text-xs text-muted-foreground">
                          运行中不可修改端口和看板目录
                        </span>
                      )}
                    </div>
                    {invalidPort && (
                      <span className="text-xs text-destructive">
                        请输入 1024–65535 之间的整数端口
                      </span>
                    )}
                  </div>

                  <label
                    htmlFor="board-channel"
                    className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                  >
                    默认频道
                  </label>
                  <div className="flex flex-col gap-1">
                    <Input
                      id="board-channel"
                      className="h-8 font-mono text-xs"
                      placeholder="general"
                      maxLength={2048}
                      disabled={busy}
                      aria-invalid={invalidChannel}
                      value={defaultChannel}
                      onChange={(e) => setDefaultChannel(e.target.value)}
                    />
                    {invalidChannel && (
                      <span className="text-xs text-destructive">
                        仅支持小写字母、数字、连字符和 / 分隔路径（不能为纯数字或消息 ID）
                      </span>
                    )}
                  </div>

                  <label
                    htmlFor="board-actor"
                    className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                  >
                    默认 Agent 身份
                  </label>
                  <div className="flex flex-col gap-1">
                    <Input
                      id="board-actor"
                      className="h-8 font-mono text-xs"
                      placeholder="moon"
                      maxLength={128}
                      disabled={busy}
                      aria-invalid={invalidActor}
                      value={defaultActor}
                      onChange={(e) => setDefaultActor(e.target.value)}
                    />
                    {invalidActor && (
                      <span className="text-xs text-destructive">
                        以字母开头，仅支持字母、数字、连字符及 / 子身份
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
                  {dirty && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        setBoardName(baseline.settings.boardName);
                        setDefaultChannel(baseline.settings.defaultChannel);
                        setDefaultActor(baseline.settings.defaultActor);
                        setPortText(String(baseline.settings.port));
                        setExternal(baseline.settings.external);
                        setError("");
                      }}
                    >
                      放弃修改
                    </Button>
                  )}
                  <Button
                    size="sm"
                    disabled={busy || !dirty || hasInvalid || conflict}
                    onClick={handleSave}
                  >
                    {action === "save" ? "保存中…" : "保存配置"}
                  </Button>
                </div>
              </section>
            )}

            {/* Card 3 · 全局程序管理 */}
            <section className="flex flex-col gap-3 rounded-xl border bg-card p-4" aria-label="全局程序管理">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <StatusDot tone={status.version ? "ok" : "idle"} />
                  <h3 className="text-sm font-medium">全局 @vercel/board</h3>
                  <Badge variant={status.version ? "secondary" : "outline"} className="font-mono font-normal">
                    {status.version ? `v${status.version}` : "未安装"}
                  </Badge>
                  {status.latest && status.version === status.latest && (
                    <span className="text-xs text-muted-foreground">已是最新</span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!status.version ? (
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => handleService("install")}>
                      {action === "install" ? "安装中…" : "安装"}
                    </Button>
                  ) : (
                    <>
                      <Button variant="outline" size="sm" disabled={busy} onClick={() => handleService("checkUpdate")}>
                        {action === "checkUpdate" ? "检查中…" : "检查更新"}
                      </Button>
                      {hasUpdate && (
                        <Button
                          size="sm"
                          disabled={busy || !canReplace}
                          onClick={() => setConfirm({ action: "upgrade", status })}
                        >
                          {action === "upgrade" ? "更新中…" : `更新至 v${status.latest}`}
                        </Button>
                      )}
                      <Button
                        variant="destructive"
                        size="sm"
                        disabled={busy || !canReplace}
                        onClick={() => setConfirm({ action: "uninstall", status })}
                      >
                        {action === "uninstall" ? "卸载中…" : "卸载"}
                      </Button>
                    </>
                  )}
                </div>
              </div>

              {status.version && !canReplace && (
                <p className="text-xs text-muted-foreground">
                  更新或卸载全局程序前，请先停止运行中的 Board 服务。
                </p>
              )}

              {status.task && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex flex-col gap-1 rounded-lg border bg-muted/30 px-3 py-2 text-xs"
                >
                  <div className="flex items-center gap-2 font-medium">
                    <span>{status.task.phase}</span>
                    <Badge
                      variant={
                        status.task.state === "failed"
                          ? "destructive"
                          : status.task.state === "succeeded"
                            ? "secondary"
                            : "outline"
                      }
                      className="font-normal"
                    >
                      {status.task.state === "running"
                        ? "进行中"
                        : status.task.state === "succeeded"
                          ? "已完成"
                          : "失败"}
                    </Badge>
                  </div>
                  {status.task.error && (
                    <p role="alert" className="text-destructive break-words">
                      {status.task.error}
                    </p>
                  )}
                </div>
              )}
            </section>
          </>
        )}

        <AlertDialog open={Boolean(confirm)} onOpenChange={(open: boolean) => { if (!open) setConfirm(undefined); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{confirm && confirmCopy[confirm.action].title}</AlertDialogTitle>
              <AlertDialogDescription>
                {confirm && confirmCopy[confirm.action].description}
                {confirm && (
                  <span className="mt-2 block break-all font-mono">
                    {confirm.action === "upgrade"
                      ? `v${confirm.status.version} → v${confirm.status.latest}`
                      : `@vercel/board@${confirm.status.version}`}
                  </span>
                )}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction
                disabled={busy}
                onClick={() => {
                  if (!confirm) return;
                  const target = confirm;
                  setConfirm(undefined);
                  handleService(target.action, target.status);
                }}
              >
                {confirm && confirmCopy[confirm.action].confirmLabel}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    );
  }

  return {
    id: "board",
    apiVersion: 1,
    ownsConfiguration: true,
    pages: [{ id: "service", component: Page }],
  };
}
