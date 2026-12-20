import { useEffect, useRef, useState } from "react";
import { ChevronRight, Download, RefreshCw } from "lucide-react";
import type {
  DesktopControlAction,
  DesktopControlService,
  DesktopControlStatus,
  PermissionEntry,
} from "./types";
import type { PluginWebModule, PluginWebSDK } from "@moon/plugin-sdk";
import "./scope.css";

export default function createPlugin(sdk: PluginWebSDK): PluginWebModule {
  const {
    Alert,
    AlertDescription,
    AlertTitle,
    Badge,
    Button,
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
    Skeleton,
    Switch,
  } = sdk.ui;

  const id = "desktop-control";

  type DesktopControlConfig = {
    readOnly: boolean;
    allowHeaded: boolean;
    allowClipboard: boolean;
    allowAppLifecycle: boolean;
    cursorOverlay: boolean;
    recordTrace: boolean;
    recordScreenshots: boolean;
  };

  type DesktopControlConfigState = {
    revision: number;
    enabled: boolean;
    config: DesktopControlConfig;
  };

  const defaultConfig: DesktopControlConfig = {
    readOnly: false,
    allowHeaded: false,
    allowClipboard: false,
    allowAppLifecycle: true,
    cursorOverlay: true,
    recordTrace: true,
    recordScreenshots: false,
  };

  const normalizeConfig = (raw: unknown): DesktopControlConfig => {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Object.keys(defaultConfig).some((key) => typeof parsed[key] !== "boolean")
    )
      throw new Error("配置不完整，请刷新插件配置。");
    return parsed as DesktopControlConfig;
  };

  const readConfig = async (signal?: AbortSignal): Promise<DesktopControlConfigState> => {
    const item = await sdk.host.readConfiguration(signal);
    if (!item) throw new Error("无法读取插件权限。");
    return {
      revision: item.revision,
      enabled: item.enabled,
      config: normalizeConfig(item.configuration),
    };
  };

  const saveConfig = async (
    current: DesktopControlConfigState,
    patch: Partial<DesktopControlConfig>,
    signal?: AbortSignal,
  ): Promise<DesktopControlConfigState> => {
    const plugin = await sdk.host.configure(
      {
        revision: current.revision,
        enabled: current.enabled,
        configuration: JSON.stringify({
          ...current.config,
          ...patch,
        }),
      },
      signal,
    );
    sdk.host.refresh();
    return {
      revision: plugin.revision,
      enabled: plugin.enabled,
      config: normalizeConfig(plugin.configuration),
    };
  };

  const service: DesktopControlService = {
    read: async (signal) =>
      (await sdk.call<{ value: DesktopControlStatus }>("status", {}, undefined, signal)).value,
    manage: async (action) =>
      (
        await sdk.call<{
          value: Awaited<ReturnType<DesktopControlService["manage"]>>;
        }>(action, {})
      ).value,
    probeWindows: async () =>
      (
        await sdk.call<{
          value: Awaited<ReturnType<DesktopControlService["probeWindows"]>>;
        }>("probe-windows", {})
      ).value,
    requestPermissions: async () =>
      (
        await sdk.call<{
          value: Awaited<ReturnType<DesktopControlService["requestPermissions"]>>;
        }>("request-permissions", {})
      ).value,
    guidePermissions: async () =>
      (
        await sdk.call<{
          value: Awaited<ReturnType<DesktopControlService["guidePermissions"]>>;
        }>("guide-permissions", {})
      ).value,
    exportTrace: async (sessionId) =>
      (
        await sdk.call<{
          value: Awaited<ReturnType<DesktopControlService["exportTrace"]>>;
        }>("export-trace", sessionId ? { sessionId } : {})
      ).value,
    gcSessions: async () =>
      (
        await sdk.call<{
          value: Awaited<ReturnType<DesktopControlService["gcSessions"]>>;
        }>("gc-sessions", {})
      ).value,
  };

  const actionLabels: Record<DesktopControlAction, string> = {
    install: "安装",
    upgrade: "升级",
    uninstall: "卸载",
  };

  const errorText = (error: unknown) =>
    error instanceof Error
      ? error.message
      : typeof error === "string" && error.trim()
        ? error
        : "桌面控制操作未完成，请刷新后重试。";

  const platformName = (platform: string) => {
    if (platform === "win32" || platform === "windows") return "Windows";
    if (platform === "darwin" || platform === "macos") return "macOS";
    if (platform === "linux") return "Linux";
    return platform;
  };

  const permissionLabel = (entry?: PermissionEntry) => {
    if (!entry) return "未知";
    if (entry.state === "granted") return "已授权";
    if (entry.state === "denied") return "未授权";
    if (entry.state === "not_required") return "无需授权";
    return "未请求";
  };

  const permissionTone = (entry?: PermissionEntry): "ok" | "idle" | "error" => {
    if (!entry) return "idle";
    if (entry.state === "granted" || entry.state === "not_required") return "ok";
    if (entry.state === "denied") return "error";
    return "idle";
  };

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

  function PolicyRow({
    id: controlId,
    title,
    hint,
    checked,
    disabled,
    onCheckedChange,
  }: {
    id: string;
    title: string;
    hint?: string;
    checked: boolean;
    disabled: boolean;
    onCheckedChange: (checked: boolean) => void;
  }) {
    return (
      <div className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
        <div className="flex min-w-0 flex-col gap-0.5">
          <label
            htmlFor={controlId}
            className={`cursor-pointer text-sm font-medium select-none ${
              disabled ? "text-muted-foreground" : "text-foreground"
            }`}
          >
            {title}
          </label>
          {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
        </div>
        <Switch
          id={controlId}
          checked={checked}
          disabled={disabled}
          onCheckedChange={onCheckedChange}
        />
      </div>
    );
  }

  function Page({ service: source = service }: { service?: DesktopControlService }) {
    const [value, setValue] = useState<DesktopControlStatus>();
    const [configState, setConfigState] = useState<DesktopControlConfigState>();
    const [configError, setConfigError] = useState("");
    const [statusError, setStatusError] = useState("");
    const statusCall = useRef<AbortController | null>(null);
    const configCall = useRef<AbortController | null>(null);
    const [savingConfig, setSavingConfig] = useState(false);
    const [exportedPath, setExportedPath] = useState("");
    const [error, setError] = useState("");
    const [pending, setPending] = useState<
      DesktopControlAction | "status" | "probe" | "permissions" | "export" | "gc" | ""
    >("");
    const mounted = useRef(false);
    const syncStatus = async () => {
      if (!mounted.current) return;
      statusCall.current?.abort();
      const controller = (statusCall.current = new AbortController());
      try {
        const result = await source.read(controller.signal);
        if (!controller.signal.aborted) {
          setValue(result);
          setStatusError("");
        }
      } catch (reason) {
        if (!controller.signal.aborted) setStatusError(errorText(reason));
      }
    };
    const syncConfig = async () => {
      if (!mounted.current) return;
      configCall.current?.abort();
      const controller = (configCall.current = new AbortController());
      try {
        const cfg = await readConfig(controller.signal);
        if (!controller.signal.aborted) {
          setConfigState((prev) => (prev && prev.revision > cfg.revision ? prev : cfg));
          setConfigError("");
        }
      } catch (reason) {
        if (!controller.signal.aborted) {
          setConfigState(undefined);
          setConfigError(errorText(reason));
        }
      }
    };
    useEffect(() => {
      mounted.current = true;
      void syncStatus();
      void syncConfig();
      const stop = sdk.onEvent("status-changed", () => void syncStatus());
      const stopConfig = sdk.host.onConfigurationChange(() => void syncConfig());
      return () => {
        mounted.current = false;
        statusCall.current?.abort();
        configCall.current?.abort();
        stop();
        stopConfig();
      };
    }, [source]);

    const running = value?.operation?.state === "running";
    useEffect(() => {
      if (!running) return;
      let stopped = false;
      const poll = async () => {
        await syncStatus();
        if (!stopped) timer = window.setTimeout(poll, 1500);
      };
      let timer = window.setTimeout(poll, 1500);
      return () => {
        stopped = true;
        window.clearTimeout(timer);
      };
    }, [running, source]);
    const refresh = async () => {
      setError("");
      setPending("status");
      await Promise.all([syncStatus(), syncConfig()]);
      if (mounted.current) setPending("");
    };
    const updateConfig = async (patch: Partial<DesktopControlConfig>) => {
      if (!configState || savingConfig || running || pending) return;
      setSavingConfig(true);
      setError("");
      try {
        const saved = await saveConfig(configState, patch);
        if (mounted.current) {
          setConfigState((prev) => (prev && prev.revision > saved.revision ? prev : saved));
          sdk.host.notify("配置已保存", { tone: "success" });
        }
      } catch (reason) {
        if (mounted.current) {
          setError(errorText(reason) + " 请核对最新权限后重试。");
          await syncConfig();
        }
      } finally {
        if (mounted.current) setSavingConfig(false);
      }
    };

    const manage = async (action: DesktopControlAction) => {
      if (pending || value?.operation?.state === "running") return;
      setPending(action);
      setError("");
      try {
        const res = await source.manage(action);
        if (!mounted.current) return;
        setValue((prev) =>
          prev && (prev.operation?.id !== res.operation.id || prev.operation.state === "running")
            ? { ...prev, operation: res.operation }
            : prev,
        );
        await syncStatus();
      } catch (reason) {
        if (mounted.current) setError(errorText(reason));
      } finally {
        if (mounted.current) setPending("");
      }
    };

    const probeWindows = async () => {
      if (pending) return;
      setPending("probe");
      setError("");
      try {
        const res = await source.probeWindows();
        if (!mounted.current) return;
        if (res.ok) {
          sdk.host.notify(`已连通无障碍树：${res.windowCount} 个窗口 · ${res.appCount} 个应用`, {
            tone: "success",
          });
        } else {
          setError(res.issue || "未能读取桌面窗口。");
        }
      } catch (reason) {
        if (mounted.current) setError(errorText(reason));
      } finally {
        if (mounted.current) setPending("");
      }
    };

    const runPermissionAction = async (kind: "request" | "guide") => {
      if (pending) return;
      setPending("permissions");
      setError("");
      try {
        if (kind === "request") {
          await source.requestPermissions();
          sdk.host.notify("已刷新系统权限状态", { tone: "success" });
        } else {
          await source.guidePermissions();
          sdk.host.notify("已打开系统权限设置引导", { tone: "success" });
        }
        if (mounted.current) await syncStatus();
      } catch (reason) {
        if (mounted.current) setError(errorText(reason));
      } finally {
        if (mounted.current) setPending("");
      }
    };

    const handleExportTrace = async () => {
      if (pending) return;
      setPending("export");
      setError("");
      try {
        if (!value?.sessions.latestSessionId) return;
        const res = await source.exportTrace(value.sessions.latestSessionId);
        if (mounted.current) {
          setExportedPath(res.path);
          sdk.host.notify("已导出追踪报告", { tone: "success" });
        }
      } catch (reason) {
        if (mounted.current) setError(errorText(reason));
      } finally {
        if (mounted.current) setPending("");
      }
    };

    const handleGcSessions = async () => {
      if (pending) return;
      setPending("gc");
      setError("");
      try {
        const res = await source.gcSessions();
        if (mounted.current) {
          await syncStatus();
          if (!mounted.current) return;
          sdk.host.notify(`已清理 ${res.removedCount} 个已结束会话`, {
            tone: "success",
          });
        }
      } catch (reason) {
        if (mounted.current) setError(errorText(reason));
      } finally {
        if (mounted.current) setPending("");
      }
    };

    const installation = value?.installation;
    const busy = !!pending || running || !value || savingConfig;
    const installed = installation?.state === "installed";
    const usable = Boolean(installation?.usable);
    const operation = value?.operation;
    const env = value?.environment;
    const isMac = env?.platform === "darwin" || env?.platform === "macos";
    const macMissingPerm =
      isMac &&
      Boolean(
        env?.permissions &&
        (env.permissions.accessibility.state === "denied" ||
          env.permissions.accessibility.state === "unknown" ||
          env.permissions.screen_recording.state === "denied"),
      );

    const statusTone: "ok" | "idle" | "error" = !usable
      ? installation?.state !== "not-installed"
        ? "error"
        : "idle"
      : env?.partial || running
        ? "idle"
        : env?.ok
          ? "ok"
          : "error";

    const statusLabel = !usable
      ? installed
        ? "CLI 不可用"
        : installation?.state === "unavailable"
          ? "环境不可用"
          : "未安装 CLI"
      : running
        ? "维护中"
        : env?.partial
          ? "部分可用"
          : env?.ok
            ? "已就绪"
            : macMissingPerm
              ? "缺少系统权限"
              : "环境异常";

    const statusMeta = [
      installation?.version ? `v${installation.version}` : "",
      env?.platform ? platformName(env.platform) : "",
      configState?.config.readOnly ? "只读" : "",
    ]
      .filter(Boolean)
      .join(" · ");

    return (
      <div className="flex min-w-0 flex-col gap-4" aria-label="桌面控制配置">
        {configError && (
          <Alert>
            <AlertTitle>无法读取权限</AlertTitle>
            <AlertDescription>{configError}</AlertDescription>
            <Button variant="outline" onClick={() => void syncConfig()}>
              重新读取权限
            </Button>
          </Alert>
        )}
        {statusError && (
          <Alert>
            <AlertTitle>状态刷新失败</AlertTitle>
            <AlertDescription>{statusError}</AlertDescription>
          </Alert>
        )}
        {value?.warning && (
          <Alert>
            <AlertDescription>{value.warning}</AlertDescription>
          </Alert>
        )}
        {error && (
          <Alert>
            <AlertTitle>操作未完成</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {!value && (statusError || error) ? (
          <Button
            variant="outline"
            className="w-fit"
            disabled={!!pending}
            onClick={() => void refresh()}
          >
            {pending === "status" ? "重试中…" : "重试"}
          </Button>
        ) : !value ? (
          <div className="flex flex-col gap-4" aria-label="正在读取桌面控制状态">
            <Skeleton className="h-64 w-full rounded-xl" />
            <Skeleton className="h-12 w-full rounded-xl" />
          </div>
        ) : (
          <>
            <section className="flex flex-col gap-4 rounded-xl border bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <StatusDot tone={statusTone} />
                  <span className="text-sm font-medium">{statusLabel}</span>
                  {statusMeta && (
                    <span className="text-xs text-muted-foreground">{statusMeta}</span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    className="h-8 text-xs"
                    disabled={!!pending}
                    onClick={() => void refresh()}
                  >
                    <RefreshCw className="size-3.5" />
                    {pending === "status" ? "刷新中…" : "刷新"}
                  </Button>
                  {!installed ? (
                    <Button
                      className="h-8 text-xs"
                      disabled={busy || installation?.state === "unavailable"}
                      onClick={() => void manage("install")}
                    >
                      <Download className="size-3.5" />
                      安装 CLI
                    </Button>
                  ) : (
                    <>
                      <Button
                        variant="outline"
                        className="h-8 text-xs"
                        disabled={busy || !usable}
                        onClick={() => void probeWindows()}
                      >
                        {pending === "probe" ? "检测中…" : "检测窗口"}
                      </Button>
                      {macMissingPerm && (
                        <>
                          <Button
                            className="h-8 text-xs"
                            disabled={busy}
                            onClick={() => void runPermissionAction("request")}
                          >
                            请求权限
                          </Button>
                          <Button
                            variant="outline"
                            className="h-8 text-xs"
                            disabled={busy}
                            onClick={() => void runPermissionAction("guide")}
                          >
                            系统引导
                          </Button>
                        </>
                      )}
                    </>
                  )}
                </div>
              </div>

              {usable && env?.permissions && isMac && (
                <div className="flex flex-wrap items-center gap-4 border-t pt-3 text-xs">
                  <div className="flex items-center gap-1.5">
                    <StatusDot tone={permissionTone(env.permissions.accessibility)} />
                    <span className="text-muted-foreground">辅助功能</span>
                    <span>{permissionLabel(env.permissions.accessibility)}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <StatusDot tone={permissionTone(env.permissions.screen_recording)} />
                    <span className="text-muted-foreground">屏幕录制</span>
                    <span>{permissionLabel(env.permissions.screen_recording)}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <StatusDot tone={permissionTone(env.permissions.automation)} />
                    <span className="text-muted-foreground">自动化</span>
                    <span>{permissionLabel(env.permissions.automation)}</span>
                  </div>
                </div>
              )}

              {env?.supportedSurfaces.length ? (
                <p className="text-xs wrap-anywhere text-muted-foreground">
                  可用表面 {env.supportedSurfaces.join(" / ")}
                </p>
              ) : null}

              {usable && env?.issue && (
                <Alert>
                  <AlertDescription>{env.issue}</AlertDescription>
                </Alert>
              )}

              {!usable && installation?.issue && (
                <Alert>
                  <AlertDescription>{installation.issue}</AlertDescription>
                </Alert>
              )}

              {installation?.launcherFallback && (
                <Alert>
                  <AlertDescription>
                    正在使用 npm 包内的原生程序。通过 npm 重新安装或升级可恢复官方命令入口。
                  </AlertDescription>
                </Alert>
              )}

              {!configState ? (
                <Skeleton className="h-32 w-full" />
              ) : (
                <div className="divide-y border-t pt-4">
                  <PolicyRow
                    id="desktop-read-only"
                    title="只读模式"
                    hint="禁止交互，仍可读取窗口文本、通知和屏幕内容"
                    checked={configState?.config.readOnly ?? false}
                    disabled={!configState || busy}
                    onCheckedChange={(readOnly) => void updateConfig({ readOnly })}
                  />
                  <PolicyRow
                    id="desktop-allow-headed"
                    title="物理键鼠输入"
                    hint="允许物理按键、移动指针与切换前景焦点"
                    checked={configState?.config.allowHeaded ?? false}
                    disabled={!configState || busy}
                    onCheckedChange={(allowHeaded) => void updateConfig({ allowHeaded })}
                  />
                  <PolicyRow
                    id="desktop-allow-clipboard"
                    title="剪贴板访问"
                    hint="允许工具直接读取、写入与清空系统剪贴板"
                    checked={configState?.config.allowClipboard ?? false}
                    disabled={!configState || busy}
                    onCheckedChange={(allowClipboard) => void updateConfig({ allowClipboard })}
                  />
                  <PolicyRow
                    id="desktop-allow-app-lifecycle"
                    title="应用启停"
                    hint="允许启动或关闭桌面应用（禁止强杀）"
                    checked={configState?.config.allowAppLifecycle ?? false}
                    disabled={!configState || busy}
                    onCheckedChange={(allowAppLifecycle) =>
                      void updateConfig({ allowAppLifecycle })
                    }
                  />
                </div>
              )}
            </section>

            {(operation ||
              (pending &&
                (pending === "install" || pending === "upgrade" || pending === "uninstall"))) && (
              <div
                role="status"
                aria-live="polite"
                aria-busy={running}
                className="flex flex-col gap-1.5 rounded-xl border bg-muted/30 p-4 text-xs"
              >
                {operation && (
                  <>
                    <div className="flex items-center gap-2 font-medium">
                      <span>{actionLabels[operation.action]}</span>
                      <Badge
                        variant={
                          operation.state === "failed"
                            ? "destructive"
                            : operation.state === "succeeded"
                              ? "secondary"
                              : "outline"
                        }
                        className="font-normal"
                      >
                        {operation.state === "running"
                          ? "进行中"
                          : operation.state === "succeeded"
                            ? "已完成"
                            : operation.state === "failed"
                              ? "失败"
                              : "待核对"}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground">{operation.phase}</p>
                    {operation.beforeVersion && (
                      <p className="font-mono text-muted-foreground">
                        {operation.beforeVersion}
                        {operation.targetVersion ? ` → ${operation.targetVersion}` : ""}
                      </p>
                    )}
                    {operation.error && (
                      <p role="alert" className="text-destructive">
                        {operation.error}
                      </p>
                    )}
                  </>
                )}
              </div>
            )}

            <details className="group rounded-xl border bg-card px-4 py-3 text-sm">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-foreground select-none [&::-webkit-details-marker]:hidden">
                <span className="flex items-center gap-2">
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
                  <span>高级与维护</span>
                </span>
                <span className="font-mono text-xs font-normal text-muted-foreground tabular-nums">
                  会话 {value.sessions.activeCount + value.sessions.endedCount}
                </span>
              </summary>

              <div className="mt-3 flex flex-col gap-4 border-t pt-3">
                <div className="divide-y">
                  {!configState ? (
                    <Skeleton className="h-24 w-full" />
                  ) : (
                    <>
                      <PolicyRow
                        id="desktop-cursor-overlay"
                        title="操作光标提示"
                        hint="headless 操作时在目标控件绘制指示光标"
                        checked={configState?.config.cursorOverlay ?? false}
                        disabled={!configState || busy}
                        onCheckedChange={(cursorOverlay) => void updateConfig({ cursorOverlay })}
                      />
                      <PolicyRow
                        id="desktop-record-trace"
                        title="操作追踪"
                        hint="记录自动脱敏的事件时间线"
                        checked={configState?.config.recordTrace ?? false}
                        disabled={!configState || busy}
                        onCheckedChange={(recordTrace) =>
                          void updateConfig({
                            recordTrace,
                            ...(recordTrace ? {} : { recordScreenshots: false }),
                          })
                        }
                      />
                      {configState?.config.recordTrace && (
                        <PolicyRow
                          id="desktop-record-screenshots"
                          title="追踪附带截图"
                          hint="保存未脱敏 PNG，追踪报告可能包含敏感画面"
                          checked={configState?.config.recordScreenshots ?? false}
                          disabled={!configState || busy}
                          onCheckedChange={(recordScreenshots) =>
                            void updateConfig({ recordScreenshots })
                          }
                        />
                      )}
                    </>
                  )}
                </div>

                {installation?.latestIssue && (
                  <Alert>
                    <AlertDescription>{installation.latestIssue}</AlertDescription>
                  </Alert>
                )}

                <div className="grid gap-x-4 gap-y-3 border-t pt-3 sm:grid-cols-[72px_minmax(0,1fr)] sm:items-center">
                  {installation?.latestVersion && (
                    <>
                      <span className="text-xs font-medium text-muted-foreground">官方版本</span>
                      <span className="font-mono text-xs">v{installation.latestVersion}</span>
                    </>
                  )}
                  <span className="text-xs font-medium whitespace-nowrap text-muted-foreground">
                    托管会话
                  </span>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">
                      活跃 {value.sessions.activeCount} · 已结束 {value.sessions.endedCount}
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="outline"
                        className="h-8 text-xs"
                        disabled={busy || !value.sessions.latestTraceAvailable}
                        onClick={() => void handleExportTrace()}
                      >
                        {pending === "export" ? "导出中…" : "导出追踪"}
                      </Button>
                      <Dialog>
                        <DialogTrigger
                          render={
                            <Button
                              variant="outline"
                              className="h-8 text-xs"
                              disabled={busy || !usable || !value.sessions.endedCount}
                            >
                              清理已结束会话
                            </Button>
                          }
                        />
                        <DialogContent>
                          <DialogHeader>
                            <DialogTitle>清理所有已结束会话？</DialogTitle>
                            <DialogDescription>
                              当前有 {value.sessions.endedCount}{" "}
                              个已结束会话。执行时将删除所有已结束且未被占用的会话、快照、追踪和内置报告。已单独导出的
                              HTML 报告会保留。此操作无法撤销。
                            </DialogDescription>
                          </DialogHeader>
                          <DialogFooter>
                            <DialogClose render={<Button variant="outline">取消</Button>} />
                            <DialogClose
                              render={
                                <Button
                                  variant="destructive"
                                  disabled={busy}
                                  onClick={() => void handleGcSessions()}
                                >
                                  确认清理
                                </Button>
                              }
                            />
                          </DialogFooter>
                        </DialogContent>
                      </Dialog>
                      {value.sessions.latestTraceAvailable && (
                        <p className="w-full break-all text-xs text-muted-foreground">
                          待导出会话 {value.sessions.latestSessionId} ·{" "}
                          {new Date(value.sessions.latestCreatedAt ?? 0).toLocaleString()}
                          。报告可能含敏感信息，请妥善保管。
                        </p>
                      )}
                    </div>
                  </div>

                  {exportedPath && (
                    <>
                      <span className="text-xs font-medium text-muted-foreground">导出报告</span>
                      <div className="min-w-0 rounded-lg bg-muted/60 px-3 py-2 font-mono text-xs break-all select-all">
                        {exportedPath}
                      </div>
                    </>
                  )}

                  {installation?.path && (
                    <>
                      <span className="text-xs font-medium text-muted-foreground">安装目录</span>
                      <div className="min-w-0 rounded-lg bg-muted/60 px-3 py-2 font-mono text-xs break-all select-all">
                        {installation.path}
                      </div>
                    </>
                  )}

                  {installation?.cliPath && (
                    <>
                      <span className="text-xs font-medium whitespace-nowrap text-muted-foreground">
                        程序入口
                      </span>
                      <div
                        title={installation.cliPath}
                        className="min-w-0 rounded-lg bg-muted/60 px-3 py-2 font-mono text-xs break-all text-foreground"
                      >
                        <span className="select-all">{installation.cliPath}</span>
                      </div>
                    </>
                  )}

                  {env?.stateRoot && (
                    <>
                      <span className="text-xs font-medium whitespace-nowrap text-muted-foreground">
                        数据目录
                      </span>
                      <div
                        title={env.stateRoot}
                        className="min-w-0 rounded-lg bg-muted/60 px-3 py-2 font-mono text-xs break-all text-foreground"
                      >
                        <span className="select-all">{env.stateRoot}</span>
                      </div>
                    </>
                  )}

                  {installed && installation?.source === "npm" && (
                    <>
                      <span className="text-xs font-medium whitespace-nowrap text-muted-foreground">
                        CLI 维护
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="outline"
                          className="h-8 text-xs"
                          disabled={busy}
                          onClick={() => void manage("upgrade")}
                        >
                          升级
                        </Button>
                        <Dialog>
                          <DialogTrigger
                            render={
                              <Button variant="destructive" className="h-8 text-xs" disabled={busy}>
                                卸载
                              </Button>
                            }
                          />
                          <DialogContent>
                            <DialogHeader>
                              <DialogTitle>卸载全局 agent-desktop</DialogTitle>
                              <DialogDescription>
                                此操作会影响使用这份全局安装的其他程序。
                              </DialogDescription>
                            </DialogHeader>
                            <DialogFooter>
                              <DialogClose render={<Button variant="outline">取消</Button>} />
                              <DialogClose
                                render={
                                  <Button
                                    variant="destructive"
                                    onClick={() => void manage("uninstall")}
                                  >
                                    确认卸载
                                  </Button>
                                }
                              />
                            </DialogFooter>
                          </DialogContent>
                        </Dialog>
                      </div>
                    </>
                  )}
                </div>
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
    pages: [{ id: "desktop", component: () => <Page /> }],
  };
  return plugin;
}
