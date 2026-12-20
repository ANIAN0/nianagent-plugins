import { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, Copy, RefreshCw } from "lucide-react";
import type { PluginWebModule, PluginWebSDK } from "@moon/plugin-sdk";
import "./scope.css";

export default function createPlugin(sdk: PluginWebSDK): PluginWebModule {
  const { Alert, AlertDescription, AlertTitle, Badge, Button, Input, Skeleton, Switch } = sdk.ui;

  const id = "keydex";

  type KeydexConfig = {
    installDir: string;
    baseUrl: string;
    timeoutSeconds: number;
    readOnly: boolean;
  };

  type KeydexToolItem = {
    name: string;
    description: string;
    effect: "read" | "write";
    destructive: boolean;
    enabled: boolean;
    commands: { name: string; description: string }[];
  };

  type KeydexProjectSummary = {
    key: string;
    name: string;
  };

  type KeydexStatus = {
    installDir: string;
    baseUrl: string;
    timeoutSeconds: number;
    readOnly: boolean;
    connection: {
      state: "unknown" | "connected" | "error";
      baseUrl: string;
      source: "none" | "configured" | "discovered";
      pid: number | null;
      identityUser: string | null;
      pmState: string;
      pmUser: string | null;
      projectCount: number;
      projects: KeydexProjectSummary[];
      checkedAt: string | null;
      error: string;
    };
    tools: KeydexToolItem[];
  };

  type TestResult = {
    ok: boolean;
    baseUrl: string;
    identityUser: string | null;
    pmState: string;
    pmUser: string | null;
    projectCount: number;
    latencyMs: number;
    error: string;
  };

  const pmLabels = new Map([
    ["SIGNED_OUT", "PM 未登录"],
    ["SIGNED_IN", "PM 已登录"],
    ["RESTORING", "正在恢复 PM 登录"],
    ["BROWSER_AUTH", "等待浏览器授权"],
    ["SIGNING_IN", "PM 登录中"],
    ["RETRYABLE_ERROR", "PM 登录失败，可重试"],
    ["DISABLED", "PM 已停用"],
    ["ERROR", "PM 状态获取失败"],
    ["UNKNOWN", "PM 状态未知"],
  ]);
  const pmLabel = (state: string) => pmLabels.get(state) ?? `PM: ${state}`;
  const connectionError = (message: string) =>
    message === "fetch failed"
      ? "无法连接 Keydex。请确认服务已启动、地址正确，再点「探测连接」。"
      : message || "连接失败";

  const defaultConfig: KeydexConfig = {
    installDir: "D:\\tool\\Keydex",
    baseUrl: "",
    timeoutSeconds: 30,
    readOnly: false,
  };

  const normalizeConfig = (raw: unknown): KeydexConfig => {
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
      installDir:
        typeof record.installDir === "string" ? record.installDir : defaultConfig.installDir,
      baseUrl: typeof record.baseUrl === "string" ? record.baseUrl : "",
      timeoutSeconds:
        typeof record.timeoutSeconds === "number" &&
        record.timeoutSeconds >= 5 &&
        record.timeoutSeconds <= 120
          ? Math.trunc(record.timeoutSeconds)
          : 30,
      readOnly: Boolean(record.readOnly),
    };
  };

  const isValidLoopbackUrl = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return true;
    try {
      if (!/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/?$/i.test(trimmed))
        return false;
      const parsed = new URL(trimmed);
      if (parsed.port === "0") return false;
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
      const host = parsed.hostname.toLowerCase();
      return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
    } catch {
      return false;
    }
  };

  const errorText = (error: unknown) =>
    error instanceof Error && error.message.trim() ? error.message : "操作未确认，请重新读取。";

  function Page() {
    const [status, setStatus] = useState<KeydexStatus>();
    const [savedConfig, setSavedConfig] = useState<KeydexConfig>(defaultConfig);
    const [installDir, setInstallDir] = useState(defaultConfig.installDir);
    const [baseUrl, setBaseUrl] = useState("");
    const [timeoutSeconds, setTimeoutSeconds] = useState("30");
    const [readOnly, setReadOnly] = useState(false);
    const [error, setError] = useState("");
    const [copied, setCopied] = useState(false);
    const [pending, setPending] = useState(false);
    const lifetime = useRef<AbortController | null>(null);
    const busy = useRef(false);

    const baseline = useRef<{ revision: number; enabled: boolean } | null>(null);
    const dirtyRef = useRef(false);
    const sequence = useRef(0);
    const [conflict, setConflict] = useState(false);
    const applyDraft = ({
      cfg,
      status: nextStatus,
      entry,
    }: Awaited<ReturnType<typeof fetchAll>>) => {
      baseline.current = entry;
      setConflict(false);
      dirtyRef.current = false;
      setSavedConfig(cfg);
      setInstallDir(cfg.installDir);
      setBaseUrl(cfg.baseUrl);
      setTimeoutSeconds(String(cfg.timeoutSeconds));
      setReadOnly(cfg.readOnly);
      setStatus(nextStatus);
    };

    const fetchAll = async (signal: AbortSignal) => {
      const [configuration, statusRes] = await Promise.all([
        sdk.host.readConfiguration(signal),
        sdk.call<{ value: KeydexStatus }>("status", {}, undefined, signal),
      ]);
      if (!configuration) throw new Error("插件配置不可用，请重新读取。");
      const entry = configuration;
      return { entry, cfg: normalizeConfig(entry?.configuration), status: statusRes.value };
    };

    useEffect(() => {
      const controller = new AbortController();
      lifetime.current = controller;
      const load = () => {
        if (busy.current) return;
        const ticket = ++sequence.current;
        void fetchAll(controller.signal)
          .then((fresh) => {
            if (controller.signal.aborted || ticket !== sequence.current) return;
            if (dirtyRef.current) {
              if (baseline.current?.revision !== fresh.entry.revision) setConflict(true);
              else setStatus(fresh.status);
              return;
            }
            applyDraft(fresh);
            setError("");
          })
          .catch((reason) => {
            if (!controller.signal.aborted && ticket === sequence.current)
              setError(errorText(reason));
          });
      };
      load();
      const off = sdk.onEvent("status-changed", load);
      const unsubscribe = sdk.host.onConfigurationChange(load);
      return () => {
        controller.abort();
        lifetime.current = null;
        off();
        unsubscribe();
      };
    }, []);

    const run = async (action: (signal: AbortSignal) => Promise<void>) => {
      const controller = lifetime.current;
      if (!controller || controller.signal.aborted || busy.current) return;
      ++sequence.current;
      busy.current = true;
      setPending(true);
      setError("");
      try {
        await action(controller.signal);
      } catch (reason) {
        if (!controller.signal.aborted) setError(errorText(reason));
      } finally {
        busy.current = false;
        if (!controller.signal.aborted) setPending(false);
      }
    };

    const invalidUrl = !isValidLoopbackUrl(baseUrl);
    const invalidTimeout =
      !/^\d+$/.test(timeoutSeconds) || Number(timeoutSeconds) < 5 || Number(timeoutSeconds) > 120;
    const hasInvalid = invalidUrl || invalidTimeout;

    const nextConfig: KeydexConfig = {
      installDir: installDir.trim(),
      baseUrl: baseUrl.trim(),
      timeoutSeconds: Number(timeoutSeconds) || savedConfig.timeoutSeconds,
      readOnly,
    };

    const dirty =
      nextConfig.installDir !== savedConfig.installDir ||
      nextConfig.baseUrl !== savedConfig.baseUrl ||
      nextConfig.timeoutSeconds !== savedConfig.timeoutSeconds ||
      nextConfig.readOnly !== savedConfig.readOnly;

    dirtyRef.current = dirty;
    const reload = () =>
      void run(async (signal) => {
        const fresh = await fetchAll(signal);
        if (!signal.aborted) applyDraft(fresh);
      });
    const saveAndOptionallyTest = (testAfter: boolean) => {
      void run(async (signal) => {
        const initial = baseline.current;
        const current = await sdk.host.readConfiguration(signal);
        if (
          !initial ||
          !current ||
          current.revision !== initial.revision ||
          initial.enabled !== current.enabled
        ) {
          setConflict(true);
          return;
        }
        if (dirty) {
          try {
            baseline.current = await sdk.host.configure(
              {
                revision: initial.revision,
                enabled: initial.enabled,
                configuration: JSON.stringify(nextConfig),
              },
              signal,
            );
          } catch (reason) {
            const latest = await sdk.host.readConfiguration(signal).catch(() => null);
            if (!signal.aborted && latest?.revision !== initial.revision) setConflict(true);
            throw reason;
          }
          if (signal.aborted) return;
          setSavedConfig(nextConfig);
          sdk.host.refresh();
          sdk.host.notify("Keydex 配置已保存", { tone: "success" });
        }
        const refreshStatus = async () => {
          const fresh = await fetchAll(signal);
          if (signal.aborted) return false;
          if (fresh.entry.revision !== baseline.current?.revision) {
            setConflict(true);
            return false;
          }
          applyDraft(fresh);
          return true;
        };
        if (dirty && !(await refreshStatus())) return;
        if (!testAfter) return;
        const res = await sdk.call<{ value: TestResult }>("testConnection", {}, undefined, signal);
        if (!(await refreshStatus())) return;
        sdk.host.refresh();
        if (res.value.ok) {
          const { pmState, pmUser, identityUser, projectCount, latencyMs } = res.value;
          const user = pmUser || identityUser;
          const projects = pmState === "SIGNED_IN" ? ` · ${projectCount} 个项目` : "";
          sdk.host.notify(
            `${res.value.error ? "服务部分可用" : "服务已连接"}${user ? `（${user}）` : ""} · ${pmLabel(pmState)}${projects} · ${latencyMs}ms`,
            { tone: "success" },
          );
        } else {
          sdk.host.notify(connectionError(res.value.error), { tone: "error" });
        }
      });
    };

    const activeAddress = (status?.connection.baseUrl || baseUrl).trim();

    const copyAddress = () => {
      if (!activeAddress) return;
      void run(async (signal) => {
        await navigator.clipboard.writeText(activeAddress);
        if (!signal.aborted) {
          setCopied(true);
          sdk.host.notify("服务地址已复制", { tone: "success" });
          window.setTimeout(() => setCopied(false), 1600);
        }
      });
    };

    const conn = status?.connection;
    const dotClass =
      conn?.state === "connected"
        ? "size-2 rounded-full bg-emerald-500"
        : conn?.state === "error"
          ? "size-2 rounded-full bg-destructive"
          : "size-2 rounded-full bg-muted-foreground/40";
    const stateLabel =
      conn?.state === "connected"
        ? conn.error
          ? "服务部分可用"
          : "服务已连接"
        : conn?.state === "error"
          ? "连接失败"
          : "待探测";
    const stateMeta = [
      conn?.state === "connected" ? pmLabel(conn.pmState) : "",
      status?.readOnly ? "只读" : "",
      conn?.pmUser || conn?.identityUser,
      conn?.baseUrl,
    ]
      .filter(Boolean)
      .join(" · ");

    return (
      <div className="flex min-w-0 flex-col gap-4" aria-label="Keydex 服务配置">
        {error && (
          <Alert>
            <AlertTitle>操作未完成</AlertTitle>
            <AlertDescription className="wrap-anywhere">{error}</AlertDescription>
          </Alert>
        )}
        {(conflict || error) && (
          <div className="flex flex-wrap items-center gap-2">
            {conflict && (
              <span className="text-sm text-destructive">
                配置已变化，已保留当前输入。请先复制需要保留的内容。
              </span>
            )}
            <Button variant="outline" disabled={pending} onClick={reload}>
              {dirty ? "放弃草稿并重新读取" : "重新读取"}
            </Button>
          </div>
        )}
        {conn?.error && (
          <Alert>
            <AlertTitle>
              {conn.state === "connected" ? "部分接口不可用或版本不匹配" : "连接探测失败"}
            </AlertTitle>
            <AlertDescription className="wrap-anywhere">
              {connectionError(conn.error)}
            </AlertDescription>
          </Alert>
        )}
        {!status ? (
          error || conflict ? null : (
            <Skeleton className="h-44 w-full rounded-xl" />
          )
        ) : (
          <>
            <section className="flex flex-col gap-4 rounded-xl border bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span aria-hidden="true" className={dotClass} />
                  <span className="text-sm font-medium">{stateLabel}</span>
                  {stateMeta && (
                    <span className="wrap-anywhere text-xs text-muted-foreground">{stateMeta}</span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {activeAddress && (
                    <Button
                      variant="outline"
                      className="h-8 text-xs"
                      disabled={pending}
                      onClick={copyAddress}
                    >
                      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                      {copied ? "已复制" : "复制地址"}
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    className="h-8 text-xs"
                    disabled={pending || hasInvalid || conflict}
                    onClick={() => saveAndOptionallyTest(true)}
                  >
                    <RefreshCw className="size-3.5" />
                    {dirty ? "保存并探测" : "探测连接"}
                  </Button>
                  {dirty && (
                    <Button
                      className="h-8 text-xs"
                      disabled={pending || hasInvalid || conflict}
                      onClick={() => saveAndOptionallyTest(false)}
                    >
                      保存配置
                    </Button>
                  )}
                </div>
              </div>

              <div className="grid gap-x-4 gap-y-3 border-t pt-4 sm:grid-cols-[100px_minmax(0,1fr)] sm:items-center">
                <label
                  htmlFor="keydex-install-dir"
                  className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                >
                  安装目录
                </label>
                <Input
                  id="keydex-install-dir"
                  disabled={pending}
                  className="h-8 font-mono text-xs"
                  value={installDir}
                  placeholder="D:\tool\Keydex"
                  onChange={(e) => setInstallDir(e.target.value)}
                />

                <label
                  htmlFor="keydex-base-url"
                  className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                >
                  固定地址
                </label>
                <div className="flex flex-col gap-1">
                  <Input
                    id="keydex-base-url"
                    disabled={pending}
                    className="h-8 font-mono text-xs"
                    value={baseUrl}
                    placeholder="留空自动发现运行中的 Keydex 端口"
                    aria-invalid={invalidUrl}
                    aria-describedby={invalidUrl ? "keydex-url-error" : undefined}
                    onChange={(e) => setBaseUrl(e.target.value)}
                  />
                  {invalidUrl && (
                    <span id="keydex-url-error" className="text-xs text-destructive">
                      仅允许留空或填写本机回环地址（http://127.0.0.1:端口）
                    </span>
                  )}
                </div>

                <label
                  htmlFor="keydex-readonly"
                  className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                >
                  只读模式
                </label>
                <div className="flex items-center gap-2">
                  <Switch
                    id="keydex-readonly"
                    disabled={pending}
                    checked={readOnly}
                    onCheckedChange={setReadOnly}
                  />
                  <span className="text-xs text-muted-foreground">
                    开启后拒绝创建、修改、状态流转和评论等写入操作
                  </span>
                </div>

                <label
                  htmlFor="keydex-timeout"
                  className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                >
                  请求超时
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    id="keydex-timeout"
                    disabled={pending}
                    type="number"
                    min={5}
                    max={120}
                    className="h-8 w-28 font-mono text-xs"
                    value={timeoutSeconds}
                    aria-invalid={invalidTimeout}
                    aria-describedby={invalidTimeout ? "keydex-timeout-error" : undefined}
                    onChange={(e) => setTimeoutSeconds(e.target.value)}
                  />
                  <span className="text-xs text-muted-foreground">秒</span>
                  {invalidTimeout && (
                    <span id="keydex-timeout-error" className="text-xs text-destructive">
                      请输入 5–120 之间的整数
                    </span>
                  )}
                </div>
              </div>
            </section>

            {conn && conn.projects.length > 0 && (
              <section className="flex flex-col gap-2 rounded-xl border bg-card p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-muted-foreground">
                    可见 PM 项目（共 {conn.projectCount} 个
                    {conn.projectCount > conn.projects.length
                      ? "，仅展示前 " + conn.projects.length + " 个"
                      : ""}
                    ）
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {conn.projects.map((project) => (
                    <Badge
                      key={project.key}
                      variant="secondary"
                      className="font-normal whitespace-normal max-w-full wrap-anywhere"
                    >
                      {project.name}
                      <span className="ml-1 font-mono text-[11px] opacity-70">{project.key}</span>
                    </Badge>
                  ))}
                </div>
              </section>
            )}

            <details className="group rounded-xl border bg-card">
              <summary className="flex cursor-pointer items-center justify-between px-4 py-3 text-xs font-medium text-muted-foreground select-none">
                <span>
                  当前模式允许的工具入口（{status.tools.filter((tool) => tool.enabled).length}/
                  {status.tools.length}）
                </span>
                <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" />
              </summary>
              <div className="flex flex-col divide-y border-t px-4">
                <p className="text-xs text-muted-foreground py-2">
                  实际可用性取决于服务和登录状态。对外授权请查看 Moon 的 MCP 共享设置。
                </p>
                {status.tools.map((tool) => (
                  <div key={tool.name} className="flex items-start justify-between gap-3 py-2.5">
                    <div className="min-w-0">
                      <div className="font-mono text-xs font-medium wrap-anywhere">{tool.name}</div>
                      <div className="text-xs text-muted-foreground wrap-anywhere">
                        {tool.description}
                      </div>
                      {tool.commands.length > 0 && (
                        <details className="text-xs wrap-anywhere mt-1">
                          <summary className="cursor-pointer">
                            包含 {tool.commands.length} 项操作
                          </summary>
                          {tool.commands.map((command) => (
                            <p key={command.name} className="mt-1">
                              <code>{command.name}</code> · {command.description}
                            </p>
                          ))}
                        </details>
                      )}
                    </div>
                    <Badge
                      variant={tool.enabled ? "secondary" : "outline"}
                      className="shrink-0 text-[11px]"
                    >
                      {tool.effect === "read"
                        ? "只读"
                        : tool.enabled
                          ? tool.destructive
                            ? "可删除"
                            : "写入"
                          : "只读模式禁用"}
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
    pages: [{ id: "service", component: () => <Page /> }],
  };

  return plugin;
}
