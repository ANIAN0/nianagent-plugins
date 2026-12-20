import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ExternalLink, RefreshCw } from "lucide-react";
import type { OpenCliAction, OpenCliService, OpenCliStatus } from "./types";
import type { PluginWebModule, PluginWebSDK } from "@moon/plugin-sdk";
import "./scope.css";

export default function createPlugin(sdk: PluginWebSDK): PluginWebModule {
  const { Button, Input, Badge, Switch, Alert, AlertDescription, AlertTitle, Skeleton } = sdk.ui;

  const id = "opencli";

  type OpenCliConfig = {
    profile: string;
    background: boolean;
  };

  type OpenCliConfigState = {
    revision: number;
    enabled: boolean;
    config: OpenCliConfig;
  };

  const defaultConfig: OpenCliConfig = {
    profile: "",
    background: false,
  };

  const normalizeConfig = (raw: unknown): OpenCliConfig => {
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
    return {
      profile: typeof record.profile === "string" ? record.profile : "",
      background: Boolean(record.background),
    };
  };

  const readConfig = async (signal?: AbortSignal): Promise<OpenCliConfigState> => {
    const item = await sdk.host.readConfiguration(signal);
    if (!item) throw new Error("OpenCLI 插件当前不可用，请刷新后重试。");
    return {
      revision: item.revision,
      enabled: item.enabled,
      config: normalizeConfig(item.configuration),
    };
  };

  const saveConfig = async (
    current: OpenCliConfigState,
    next: OpenCliConfig,
  ): Promise<OpenCliConfigState> => {
    const plugin = await sdk.host.configure({
      revision: current.revision,
      enabled: current.enabled,
      configuration: JSON.stringify(next),
    });
    sdk.host.refresh();
    return {
      revision: plugin.revision,
      enabled: plugin.enabled,
      config: normalizeConfig(plugin.configuration),
    };
  };

  const service: OpenCliService = {
    read: async (signal) =>
      (await sdk.call<{ value: OpenCliStatus }>("status", {}, undefined, signal)).value,
    manage: async (action, input) =>
      (
        await sdk.call<{
          value: Awaited<ReturnType<OpenCliService["manage"]>>;
        }>(action, input)
      ).value,
  };

  const names: Record<OpenCliAction, string> = {
    install: "安装",
    uninstall: "卸载",
    upgrade: "升级",
    start: "启动",
    stop: "停止",
  };

  const errorText = (error: unknown) =>
    error instanceof Error
      ? error.message
      : typeof error === "string" && error.trim()
        ? error
        : "OpenCLI 操作未确认，请重新读取。";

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

  function Page({ service: source = service }: { service?: OpenCliService }) {
    const [value, setValue] = useState<OpenCliStatus>();
    const [configState, setConfigState] = useState<OpenCliConfigState>();
    const [savingConfig, setSavingConfig] = useState(false);
    const [error, setError] = useState("");
    const [pending, setPending] = useState<OpenCliAction | "status" | "">("");
    const mounted = useRef(false);
    const accepting = useRef(false);

    const statusRequest = useRef(0);
    const configRequest = useRef(0);
    const [configurationError, setConfigurationError] = useState("");
    const [statusError, setStatusError] = useState("");
    const syncStatus = useCallback(
      async (signal?: AbortSignal) => {
        const request = ++statusRequest.current;
        try {
          const result = await source.read(signal);
          if (!mounted.current || signal?.aborted || request !== statusRequest.current)
            return false;
          setValue(result);
          setStatusError("");
          return true;
        } catch (reason) {
          if (mounted.current && !signal?.aborted && request === statusRequest.current)
            setStatusError(errorText(reason));
          return false;
        }
      },
      [source],
    );
    const syncConfig = useCallback(async (signal?: AbortSignal) => {
      const request = ++configRequest.current;
      try {
        const cfg = await readConfig(signal);
        if (!mounted.current || signal?.aborted || request !== configRequest.current) return false;
        setConfigState((old) => (old && old.revision > cfg.revision ? old : cfg));
        setConfigurationError("");
        return true;
      } catch (reason) {
        if (mounted.current && !signal?.aborted && request === configRequest.current)
          setConfigurationError("读取配置失败，请刷新重试。" + errorText(reason));
        return false;
      }
    }, []);
    useEffect(() => {
      mounted.current = true;
      const controller = new AbortController();
      const status = () => {
        void syncStatus(controller.signal);
      };
      const config = () => {
        void syncConfig(controller.signal);
      };
      const unsubscribe = sdk.onEvent("status-changed", status);
      const unsubscribeConfig = sdk.host.onConfigurationChange(() => {
        config();
        status();
      });
      config();
      status();
      return () => {
        mounted.current = false;
        controller.abort();
        statusRequest.current++;
        configRequest.current++;
        unsubscribe();
        unsubscribeConfig();
      };
    }, [syncStatus, syncConfig]);
    const running = value?.operation?.state === "running";
    useEffect(() => {
      if (!running) return;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout>;
      const poll = async () => {
        await syncStatus(controller.signal);
        if (!controller.signal.aborted) timer = setTimeout(poll, 1500);
      };
      timer = setTimeout(poll, 1500);
      return () => {
        controller.abort();
        clearTimeout(timer);
      };
    }, [running, syncStatus]);
    const read = async () => {
      if (accepting.current || pending || savingConfig) return;
      setPending("status");
      setError("");
      try {
        const results = await Promise.all([syncStatus(), syncConfig()]);
        if (mounted.current && results.every(Boolean))
          sdk.host.notify("状态已刷新", { tone: "success" });
      } finally {
        if (mounted.current) setPending("");
      }
    };

    const updateConfig = async (patch: Partial<OpenCliConfig>) => {
      if (
        !configState ||
        configurationError ||
        savingConfig ||
        accepting.current ||
        running ||
        pending
      )
        return;
      const next = { ...configState.config, ...patch };
      const restartingNeeded = value?.daemon.owned;
      setSavingConfig(true);
      setError("");
      try {
        const saved = await saveConfig(configState, next);
        if (mounted.current) {
          setConfigState((old) => (old && old.revision > saved.revision ? old : saved));
          void syncConfig();
          void syncStatus();
          const message =
            "profile" in patch
              ? patch.profile
                ? "默认连接已更新"
                : "已清除默认连接"
              : "后台窗口模式已更新";
          sdk.host.notify(restartingNeeded ? message + "，请重新启动 OpenCLI 后台。" : message, {
            tone: "success",
          });
        }
      } catch (reason) {
        if (mounted.current) {
          setError(errorText(reason));
          void syncConfig();
        }
      } finally {
        if (mounted.current) setSavingConfig(false);
      }
    };

    const manage = async (action: OpenCliAction) => {
      if (accepting.current || running || pending || savingConfig || !value) return;
      accepting.current = true;
      ++statusRequest.current;
      setPending(action);
      setError("");
      try {
        const result = await source.manage(
          action,
          value.daemon.pid && value.daemon.version
            ? {
                expectedDaemonPid: value.daemon.pid,
                expectedDaemonVersion: value.daemon.version,
              }
            : {},
        );
        if (!mounted.current) return;
        setValue((previous) =>
          previous ? { ...previous, operation: result.operation } : previous,
        );
        await syncStatus();
      } catch (reason) {
        if (mounted.current) setError(errorText(reason));
      } finally {
        accepting.current = false;
        if (mounted.current) setPending("");
      }
    };

    return (
      <OpenCliConnectionView
        value={value}
        config={configState?.config}
        configurationReady={!!configState && !configurationError}
        savingConfig={savingConfig}
        error={[error, statusError, configurationError].filter(Boolean).join(" ")}
        pending={pending}
        onRead={() => void read()}
        onAction={(action) => void manage(action)}
        onConfigure={(patch) => void updateConfig(patch)}
      />
    );
  }

  function ManualProfileForm({
    currentProfile,
    savingConfig,
    onSave,
  }: {
    currentProfile: string;
    savingConfig: boolean;
    onSave: (profile: string) => void;
  }) {
    const [edit, setEdit] = useState<{ base: string; value: string }>();
    const draft = edit?.value ?? currentProfile;
    const dirty = draft.trim() !== currentProfile;
    const conflict = edit && dirty && edit.base !== currentProfile;
    useEffect(() => {
      if (edit && !dirty && edit.base !== currentProfile) setEdit(undefined);
    }, [edit, currentProfile, dirty]);
    return (
      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        <Input
          aria-label="默认连接 ID 或别名"
          className="min-w-[180px] flex-1 font-mono text-xs"
          placeholder="手动输入连接 ID 或别名（可选）"
          value={draft}
          disabled={savingConfig}
          onChange={(event) =>
            setEdit({ base: edit?.base ?? currentProfile, value: event.target.value })
          }
        />
        <Button
          variant="outline"
          className="text-xs"
          disabled={savingConfig || !dirty || !!conflict}
          onClick={() => onSave(draft.trim())}
        >
          保存
        </Button>
        {conflict && (
          <div className="flex w-full min-w-0 flex-wrap items-center gap-2 text-xs">
            <span className="break-all">
              默认连接已更新为 {currentProfile || "自动选择"}，输入内容已保留。
            </span>
            <Button variant="outline" disabled={savingConfig} onClick={() => setEdit(undefined)}>
              使用最新配置
            </Button>
            <Button
              variant="outline"
              disabled={savingConfig}
              onClick={() => setEdit({ base: currentProfile, value: draft })}
            >
              继续编辑
            </Button>
          </div>
        )}
        {currentProfile && (
          <Button
            variant="outline"
            className="text-xs"
            disabled={savingConfig}
            onClick={() => {
              onSave("");
            }}
          >
            清除默认
          </Button>
        )}
      </div>
    );
  }

  function OpenCliConnectionView({
    value,
    config = defaultConfig,
    configurationReady = true,
    savingConfig = false,
    error,
    pending = "",
    onRead,
    onAction,
    onConfigure,
  }: {
    value?: OpenCliStatus;
    config?: OpenCliConfig;
    configurationReady?: boolean;
    savingConfig?: boolean;
    error: string;
    pending?: OpenCliAction | "status" | "";
    onRead: () => void;
    onAction: (action: OpenCliAction) => void;
    onConfigure?: (patch: Partial<OpenCliConfig>) => void;
  }) {
    const installation = value?.installation;
    const running = value?.operation?.state === "running";
    const disabled = !!pending || running || savingConfig || !value;
    const configurationDisabled = disabled || !configurationReady;
    const installed = installation?.state === "installed";
    const external = installation?.source === "external";
    const operation = value?.operation;
    const version = operation?.targetVersion || installation?.latestVersion;

    return (
      <div className="flex min-w-0 flex-col gap-4 text-sm">
        {error && (
          <Alert>
            <AlertTitle>操作未完成</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
            {(!value || !configurationReady) && (
              <Button
                variant="outline"
                size="sm"
                className="col-start-1 mt-2 justify-self-start"
                disabled={!!pending || savingConfig}
                onClick={onRead}
              >
                {pending === "status" ? "刷新中…" : "重试"}
              </Button>
            )}
          </Alert>
        )}
        {!value ? (
          !error && (
            <div className="flex flex-col gap-4" aria-label="正在读取 OpenCLI 状态">
              <Skeleton className="h-32 w-full rounded-xl" />
              <Skeleton className="h-28 w-full rounded-xl" />
              <Skeleton className="h-32 w-full rounded-xl" />
            </div>
          )
        ) : (
          <>
            {value.browserSupport?.supported === false && (
              <Alert>
                <AlertDescription>{value.browserSupport.issue}</AlertDescription>
              </Alert>
            )}
            {installation?.latestIssue && (
              <Alert>
                <AlertDescription>{installation.latestIssue}</AlertDescription>
              </Alert>
            )}

            <section
              className="flex flex-col gap-3 rounded-xl border bg-card p-4"
              aria-label="Browser Bridge 连接"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusDot tone={value.bridge.connected ? "ok" : "idle"} />
                  <h3 className="text-sm font-medium">Browser Bridge</h3>
                  <span className="text-xs text-muted-foreground">
                    {value.browserSupport?.supported && value.daemon.state === "running"
                      ? "可执行"
                      : value.bridge.connected
                        ? "已连接，待核对"
                        : "未连接"}
                  </span>
                </div>
                <Button
                  variant="outline"
                  className="text-xs"
                  render={
                    <a
                      href="https://github.com/jackwener/OpenCLI/releases"
                      target="_blank"
                      rel="noreferrer"
                    >
                      官方扩展
                      <ExternalLink className="size-3.5" />
                    </a>
                  }
                />
              </div>
              {value.bridge.profileRequired && !config.profile && (
                <Alert>
                  <AlertDescription>
                    存在多个浏览器连接，请在下方选择一个设为默认。
                  </AlertDescription>
                </Alert>
              )}
              {value.bridge.profiles.length > 0 ? (
                <div className="flex flex-col gap-2">
                  {value.bridge.profiles.map((profile) => {
                    const isDefault =
                      config.profile === profile.contextId ||
                      Boolean(config.profile && profile.aliases?.includes(config.profile));
                    return (
                      <div
                        key={profile.contextId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="font-mono font-medium break-all">
                            {profile.contextId}
                          </span>
                          {profile.aliases?.length ? (
                            <Badge variant="outline" className="font-normal">
                              {profile.aliases.join(" / ")}
                            </Badge>
                          ) : null}
                          <span className="text-muted-foreground">
                            v{profile.extensionVersion || "未知"}
                          </span>
                        </div>
                        {isDefault ? (
                          <Badge variant="secondary" className="gap-1 font-normal">
                            <Check className="size-3" />
                            默认
                          </Badge>
                        ) : (
                          onConfigure && (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={configurationDisabled}
                              onClick={() => onConfigure({ profile: profile.contextId })}
                            >
                              设为默认
                            </Button>
                          )
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  在 Chrome / Edge 中启用 Browser Bridge 扩展后自动连接。
                </p>
              )}
              {onConfigure && (
                <ManualProfileForm
                  currentProfile={config.profile}
                  savingConfig={configurationDisabled}
                  onSave={(profile) => onConfigure({ profile })}
                />
              )}
            </section>

            <section
              className="flex flex-col gap-3 rounded-xl border bg-card p-4"
              aria-label="OpenCLI 后台"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusDot
                    tone={
                      value.daemon.state === "running"
                        ? "ok"
                        : value.daemon.state === "unknown"
                          ? "error"
                          : "idle"
                    }
                  />
                  <h3 className="text-sm font-medium">OpenCLI 后台</h3>
                  <span className="text-xs text-muted-foreground">
                    {value.daemon.state === "running"
                      ? "运行中"
                      : value.daemon.state === "stopped"
                        ? "已停止"
                        : "占用未确认"}
                  </span>
                  {value.daemon.pid && (
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">
                      PID {value.daemon.pid} · v{value.daemon.version || "—"}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    className="text-xs"
                    disabled={!!pending || savingConfig}
                    onClick={onRead}
                  >
                    <RefreshCw className="size-3.5" />
                    {pending === "status" ? "刷新中…" : "刷新"}
                  </Button>
                  <Button
                    variant="outline"
                    className="text-xs"
                    disabled={disabled || !installation?.usable || value.daemon.state === "unknown"}
                    onClick={() => onAction("start")}
                  >
                    {value.daemon.state === "running" ? "检查后台" : "启动"}
                  </Button>
                  <Button
                    variant="outline"
                    className="text-xs"
                    disabled={disabled || !installation?.usable || value.daemon.state !== "running"}
                    onClick={() => onAction("stop")}
                  >
                    停止
                  </Button>
                </div>
              </div>
              {!!installation?.version &&
                !!value.daemon.version &&
                installation.version !== value.daemon.version && (
                  <Alert>
                    <AlertDescription>后台版本与当前安装不同，请停止后重新启动。</AlertDescription>
                  </Alert>
                )}
              {value.issue && <p className="text-xs text-muted-foreground">{value.issue}</p>}
              {onConfigure && (
                <div className="flex items-center justify-between gap-3 border-t pt-3">
                  <label
                    htmlFor="opencli-background-mode"
                    className="cursor-pointer text-xs text-muted-foreground select-none"
                  >
                    使用上游后台窗口模式
                  </label>
                  <Switch
                    id="opencli-background-mode"
                    checked={config.background}
                    disabled={configurationDisabled}
                    onCheckedChange={(checked) => onConfigure({ background: checked })}
                  />
                </div>
              )}
            </section>

            <section
              className="flex flex-col gap-3 rounded-xl border bg-card p-4"
              aria-label="官方全局安装"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusDot tone={installed ? "ok" : "idle"} />
                  <h3 className="text-sm font-medium">官方全局安装</h3>
                  <Badge
                    variant={installed ? "secondary" : "outline"}
                    className="font-mono font-normal"
                  >
                    {installation?.version
                      ? `v${installation.version}`
                      : installation?.state === "not-installed"
                        ? "未安装"
                        : "未读取"}
                  </Badge>
                  {installation?.license && (
                    <span className="text-xs text-muted-foreground">{installation.license}</span>
                  )}
                  {external && (
                    <Badge variant="outline" className="font-normal">
                      外部引用
                    </Badge>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    className="text-xs"
                    disabled={disabled || installed || installation?.state === "unavailable"}
                    onClick={() => onAction("install")}
                  >
                    安装
                  </Button>
                  <Button
                    variant="outline"
                    className="text-xs"
                    disabled={disabled || !installed || external}
                    onClick={() => onAction("upgrade")}
                  >
                    升级
                  </Button>
                  <Button
                    variant="destructive"
                    className="text-xs"
                    disabled={disabled || !installed || external}
                    onClick={() => onAction("uninstall")}
                  >
                    卸载
                  </Button>
                </div>
              </div>
              <div className="grid gap-x-6 gap-y-1.5 border-t pt-3 text-xs sm:grid-cols-[72px_minmax(0,1fr)]">
                <span className="text-muted-foreground">目标版本</span>
                <span className="font-mono">{version || "安装或升级时查询"}</span>
                {installation?.path && (
                  <>
                    <span className="text-muted-foreground">安装目录</span>
                    <span className="font-mono break-all">{installation.path}</span>
                  </>
                )}
                {installation?.cliPath && (
                  <>
                    <span className="text-muted-foreground">程序入口</span>
                    <span className="font-mono break-all">{installation.cliPath}</span>
                  </>
                )}
              </div>
            </section>

            {(operation || (pending && pending !== "status")) && (
              <div
                role="status"
                aria-live="polite"
                aria-busy={running}
                className="flex flex-col gap-1.5 rounded-xl border bg-muted/30 p-4 text-xs"
              >
                {operation && (
                  <>
                    <div className="flex items-center gap-2 font-medium">
                      <span>{names[operation.action]}</span>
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
                {pending && pending !== "status" && (
                  <p className="text-muted-foreground">正在提交{names[pending]}操作…</p>
                )}
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  const plugin: PluginWebModule = {
    id,
    apiVersion: 1,
    ownsConfiguration: true,
    pages: [{ id: "browser", component: () => <Page /> }],
  };
  return plugin;
}
