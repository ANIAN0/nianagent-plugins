import { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, Copy, Eye, EyeOff, RefreshCw } from "lucide-react";
import type { PluginWebModule, PluginWebSDK } from "@moon/plugin-sdk";
import "./scope.css";

export default function createPlugin(sdk: PluginWebSDK): PluginWebModule {
  const {
    Alert,
    AlertDescription,
    AlertTitle,
    Button,
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
    Input,
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
    Skeleton,
    Switch,
    Textarea,
  } = sdk.ui;

  const id = "memos";

  type Visibility = "PRIVATE" | "PROTECTED" | "PUBLIC";

  type MemosConfig = {
    instanceUrl: string;
    defaultVisibility: Visibility;
    defaultPageSize: number;
    timeoutSeconds: number;
    readOnly: boolean;
  };

  type MemosStatus = {
    configured: boolean;
    hasCredentials: boolean;
    accessToken: string;
    credentialRevision: string;
    credentialSummary: string;
    instanceUrl: string;
    readOnly: boolean;
    connection: {
      state: "unconfigured" | "unknown" | "connected" | "error";
      user: string | null;
      checkedAt: string | null;
      error: string;
    };
  };

  type CliAction = "status" | "install" | "upgrade" | "uninstall";
  type CliStatus = {
    installed: boolean;
    version: string;
    available: string;
    canUpgrade: boolean;
    onPath: boolean;
    conflict: string;
    executable: string;
  };

  const requestCli = async (action: CliAction, signal: AbortSignal) =>
    (await sdk.call<{ value: CliStatus }>("manageCli", { action }, undefined, signal)).value;

  type TestResult = {
    ok: boolean;
    user: string | null;
    latencyMs: number;
    error: string;
  };

  const defaultConfig: MemosConfig = {
    instanceUrl: "",
    defaultVisibility: "PRIVATE",
    defaultPageSize: 20,
    timeoutSeconds: 30,
    readOnly: false,
  };

  const normalizeConfig = (raw: unknown): MemosConfig => {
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
    const visibility =
      record.defaultVisibility === "PROTECTED" || record.defaultVisibility === "PUBLIC"
        ? record.defaultVisibility
        : "PRIVATE";
    return {
      instanceUrl: typeof record.instanceUrl === "string" ? record.instanceUrl : "",
      defaultVisibility: visibility,
      defaultPageSize:
        typeof record.defaultPageSize === "number" &&
        record.defaultPageSize >= 1 &&
        record.defaultPageSize <= 100
          ? Math.trunc(record.defaultPageSize)
          : 20,
      timeoutSeconds:
        typeof record.timeoutSeconds === "number" &&
        record.timeoutSeconds >= 5 &&
        record.timeoutSeconds <= 120
          ? Math.trunc(record.timeoutSeconds)
          : 30,
      readOnly: Boolean(record.readOnly),
    };
  };

  const normalizedAddress = (url: URL) => url.origin + url.pathname.replace(/\/+$/, "");

  const isValidHttpUrl = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return true;
    try {
      const parsed = new URL(trimmed);
      return (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        !parsed.username &&
        !parsed.password &&
        !/[?#]/.test(trimmed)
      );
    } catch {
      return false;
    }
  };

  const errorText = (error: unknown) =>
    error instanceof Error && error.message.trim() ? error.message : "操作未确认，请重新读取。";

  function Page() {
    const [status, setStatus] = useState<MemosStatus>();
    const [cli, setCli] = useState<CliStatus>();
    const [cliError, setCliError] = useState("");
    const [cliNotice, setCliNotice] = useState("");
    const [savedConfig, setSavedConfig] = useState<MemosConfig>(defaultConfig);
    const [instanceUrl, setInstanceUrl] = useState("");
    const [defaultVisibility, setDefaultVisibility] = useState<Visibility>("PRIVATE");
    const [defaultPageSize, setDefaultPageSize] = useState("20");
    const [timeoutSeconds, setTimeoutSeconds] = useState("30");
    const [readOnly, setReadOnly] = useState(false);
    const [tokenInput, setTokenInput] = useState("");
    const [reuseToken, setReuseToken] = useState(false);
    const [showToken, setShowToken] = useState(false);
    const [error, setError] = useState("");
    const [copied, setCopied] = useState(false);
    const [actionName, setActionName] = useState("");

    const [refreshing, setRefreshing] = useState(true);
    const pending = refreshing || Boolean(actionName);
    const [retry, setRetry] = useState(0);
    const [conflict, setConflict] = useState(false);
    const [partial, setPartial] = useState(false);
    const baseline = useRef<{ revision: number; enabled: boolean } | null>(null);
    const credentialRef = useRef("");
    const dirtyRef = useRef(false);
    const sequence = useRef(0);
    const [reload, setReload] = useState(false);
    const lifetime = useRef<AbortController | null>(null);
    const busy = useRef(false);

    const applyDraft = ({ cfg, status: nextStatus, entry }: Snapshot) => {
      baseline.current = entry;
      setConflict(false);
      setPartial(false);
      setReload(false);
      setCopied(false);
      setSavedConfig(cfg);
      setReuseToken(false);
      setInstanceUrl(cfg.instanceUrl);
      setDefaultVisibility(cfg.defaultVisibility);
      setDefaultPageSize(String(cfg.defaultPageSize));
      setTimeoutSeconds(String(cfg.timeoutSeconds));
      setReadOnly(cfg.readOnly);
      if (credentialRef.current !== nextStatus.credentialRevision) setShowToken(false);
      credentialRef.current = nextStatus.credentialRevision;
      setTokenInput(nextStatus.accessToken || "");
      setStatus(nextStatus);
    };

    const fetchAll = async (signal: AbortSignal) => {
      const [configuration, statusRes] = await Promise.all([
        sdk.host.readConfiguration(signal),
        sdk.call<{ value: MemosStatus }>("status", {}, undefined, signal),
      ]);
      const entry = configuration;
      if (!entry) throw new Error("Memos 配置不可用，请重新加载。");
      return {
        entry,
        cfg: { ...normalizeConfig(entry.configuration), instanceUrl: statusRes.value.instanceUrl },
        status: statusRes.value,
      };
    };

    type Snapshot = Awaited<ReturnType<typeof fetchAll>>;
    useEffect(() => {
      const controller = new AbortController();
      lifetime.current = controller;
      const load = (force = false) => {
        if (busy.current) return;
        const ticket = ++sequence.current;
        void fetchAll(controller.signal)
          .then((fresh) => {
            if (controller.signal.aborted || ticket !== sequence.current) return;
            if (!force && dirtyRef.current) {
              setStatus((old) => {
                if (
                  !old ||
                  old.instanceUrl !== fresh.status.instanceUrl ||
                  old.accessToken !== fresh.status.accessToken
                )
                  return old;
                return { ...old, connection: fresh.status.connection };
              });
              if (
                fresh.entry.revision !== baseline.current?.revision ||
                fresh.status.credentialRevision !== credentialRef.current
              )
                setConflict(true);
              return;
            }
            applyDraft(fresh);
            setError("");
          })
          .catch((reason) => {
            if (!controller.signal.aborted && ticket === sequence.current)
              setError(errorText(reason));
          })
          .finally(() => {
            if (!controller.signal.aborted && ticket === sequence.current) setRefreshing(false);
          });
      };
      load(true);
      void requestCli("status", controller.signal)
        .then((value) => {
          if (controller.signal.aborted) return;
          setCli(value);
          setCliError("");
        })
        .catch((reason) => {
          if (!controller.signal.aborted) setCliError(errorText(reason));
        });
      const off = sdk.onEvent("status-changed", () => load());
      const unsubscribe = sdk.host.onConfigurationChange(() => load());
      return () => {
        controller.abort();
        lifetime.current = null;
        off();
        unsubscribe();
      };
    }, [retry]);

    const run = async (name: string, action: (signal: AbortSignal) => Promise<void>) => {
      const controller = lifetime.current;
      if (!controller || controller.signal.aborted || busy.current) return;
      busy.current = true;
      sequence.current++;
      setActionName(name);
      if (name !== "copy" && !name.startsWith("cli-")) setError("");
      try {
        await action(controller.signal);
      } catch (reason) {
        if (!controller.signal.aborted) setError(errorText(reason));
      } finally {
        busy.current = false;
        if (!controller.signal.aborted) setActionName("");
      }
    };

    const manageCli = (action: CliAction) => {
      void run("cli-" + action, async (signal) => {
        setCliError("");
        try {
          const value = await requestCli(action, signal);
          if (signal.aborted) return;
          setCli(value);
          if (action !== "status" || (cli && cli.version !== value.version)) {
            setCliNotice("已打开的终端或应用可能需要重新启动才能识别 PATH 变化。");
            setStatus((old) => old && ({
              ...old,
              connection: { state: old.configured ? "unknown" : "unconfigured", user: null, checkedAt: null, error: "" },
            }));
          }
          if (action !== "status") {
            sdk.host.notify(action === "uninstall" ? "已卸载 CLI，连接配置已保留" : "已更新 memos-cli", {
              tone: "success",
            });
          }
        } catch (reason) {
          if (signal.aborted) return;
          setCli(undefined);
          setCliError(errorText(reason));
        }
      });
    };

    const invalidUrl = !isValidHttpUrl(instanceUrl);
    const invalidPageSize =
      !/^\d+$/.test(defaultPageSize) ||
      Number(defaultPageSize) < 1 ||
      Number(defaultPageSize) > 100;
    const invalidTimeout =
      !/^\d+$/.test(timeoutSeconds) || Number(timeoutSeconds) < 5 || Number(timeoutSeconds) > 120;
    const invalidAdvanced = [
      invalidPageSize && "默认每页条数",
      invalidTimeout && "请求超时",
    ].filter(Boolean);
    const invalidToken = tokenInput.trim().length > 4096 || /[\r\n]/.test(tokenInput.trim());
    const missingAddress = !instanceUrl.trim() && Boolean(tokenInput.trim());
    const hasInvalid = invalidUrl || invalidToken || missingAddress || invalidAdvanced.length > 0;

    const nextConfig: MemosConfig = {
      instanceUrl:
        instanceUrl.trim() && !invalidUrl
          ? normalizedAddress(new URL(instanceUrl.trim()))
          : instanceUrl.trim(),
      defaultVisibility,
      defaultPageSize: Number(defaultPageSize) || savedConfig.defaultPageSize,
      timeoutSeconds: Number(timeoutSeconds) || savedConfig.timeoutSeconds,
      readOnly,
    };

    const configDirty =
      nextConfig.defaultVisibility !== savedConfig.defaultVisibility ||
      nextConfig.defaultPageSize !== savedConfig.defaultPageSize ||
      nextConfig.timeoutSeconds !== savedConfig.timeoutSeconds ||
      nextConfig.readOnly !== savedConfig.readOnly;
    const savedToken = status?.accessToken || "";
    const trimmedToken = tokenInput.trim();
    const addressChanged = nextConfig.instanceUrl !== savedConfig.instanceUrl;
    const needsConsent =
      Boolean(nextConfig.instanceUrl) &&
      addressChanged &&
      Boolean(savedToken) &&
      trimmedToken === savedToken;
    const blocked = needsConsent && !reuseToken;
    const tokenDirty = partial || trimmedToken !== savedToken || addressChanged;
    const canTest = Boolean(nextConfig.instanceUrl && trimmedToken && cli?.installed);
    const dirty = configDirty || tokenDirty || hasInvalid;
    dirtyRef.current = dirty;

    const persistChanges = async (signal: AbortSignal) => {
      const before = await fetchAll(signal);
      if (
        !baseline.current ||
        before.entry.revision !== baseline.current.revision ||
        before.status.credentialRevision !== credentialRef.current
      ) {
        setConflict(true);
        throw new Error("配置或凭据已被修改，已保留当前输入。");
      }
      let configured = false;
      if (configDirty) {
        const saved = await sdk.host
          .configure(
            {
              revision: baseline.current.revision,
              enabled: baseline.current.enabled,
              // The native CLI file owns the URL and token together.
              configuration: JSON.stringify({ ...nextConfig, instanceUrl: undefined }),
            },
            signal,
          )
          .catch(async (reason) => {
            signal.throwIfAborted();
            const fresh = await fetchAll(signal).catch(() => null);
            if (!fresh || fresh.entry.revision !== baseline.current?.revision) setConflict(true);
            throw reason;
          });
        baseline.current = saved;
        configured = true;
        setSavedConfig({ ...nextConfig, instanceUrl: savedConfig.instanceUrl });
      }
      try {
        if (tokenDirty) {
          const input = {
            instanceUrl: nextConfig.instanceUrl,
            credentialRevision: credentialRef.current,
          };
          if (trimmedToken) {
            await sdk.call(
              "setCredentials",
              { ...input, accessToken: trimmedToken },
              undefined,
              signal,
            );
          } else {
            await sdk.call("clearCredentials", input, undefined, signal);
          }
        }
        const fresh = await fetchAll(signal);
        signal.throwIfAborted();
        if (
          fresh.entry.revision !== baseline.current.revision ||
          fresh.status.instanceUrl !== nextConfig.instanceUrl ||
          fresh.status.accessToken !== trimmedToken
        ) {
          setConflict(true);
          throw new Error("保存期间配置或凭据发生变化，请重新加载。");
        }
        applyDraft(fresh);
      } catch (reason) {
        signal.throwIfAborted();
        const fresh = await fetchAll(signal).catch(() => null);
        if (fresh && fresh.entry.revision === baseline.current.revision) {
          const connectionChanged =
            fresh.status.instanceUrl !== nextConfig.instanceUrl ||
            fresh.status.accessToken !== trimmedToken;
          if (fresh.status.credentialRevision !== credentialRef.current && connectionChanged)
            setConflict(true);
          else credentialRef.current = fresh.status.credentialRevision;
          setStatus(fresh.status);
          setPartial(tokenDirty && connectionChanged);
        } else setConflict(true);
        throw new Error(
          (configured ? "配置已保存，凭据或回读未确认。请核对后重试。" : "") + errorText(reason),
        );
      } finally {
        sdk.host.refresh();
      }
    };

    const saveAndOptionallyTest = (testAfter: boolean) => {
      void run(testAfter ? "test" : "save", async (signal) => {
        if (dirty) await persistChanges(signal);
        if (!testAfter) {
          sdk.host.notify("Memos 配置已保存", { tone: "success" });
          return;
        }
        const res = await sdk.call<{ value: TestResult }>("testConnection", {}, undefined, signal);
        const fresh = await fetchAll(signal);
        if (!signal.aborted) applyDraft(fresh);
        sdk.host.refresh();
        if (res.value.ok) {
          sdk.host.notify(
            `连接成功${res.value.user ? `（${res.value.user}）` : ""} · ${res.value.latencyMs}ms`,
            { tone: "success" },
          );
        } else {
          sdk.host.notify(res.value.error || "连接失败", { tone: "error" });
        }
      });
    };

    const copyAddress = () => {
      const url = instanceUrl.trim();
      if (!url) return;
      void run("copy", async (signal) => {
        await navigator.clipboard.writeText(url);
        if (!signal.aborted) {
          setCopied(true);
          sdk.host.notify("服务地址已复制", { tone: "success" });
          window.setTimeout(() => setCopied(false), 1600);
        }
      });
    };

    const conn = status?.connection;
    const connectionDirty = addressChanged || tokenDirty;
    const dotClass = connectionDirty
      ? "size-2 rounded-full bg-muted-foreground/40"
      : conn?.state === "connected"
        ? "size-2 rounded-full bg-emerald-500"
        : conn?.state === "error"
          ? "size-2 rounded-full bg-destructive"
          : "size-2 rounded-full bg-muted-foreground/40";
    const stateLabel = connectionDirty
      ? "连接信息未保存"
      : conn?.state === "connected"
        ? "已连接"
        : conn?.state === "error"
          ? "连接失败"
          : status?.configured
            ? "待测试"
            : "未配置";
    const stateMeta = connectionDirty ? "" : conn?.user;

    return (
      <div className="flex min-w-0 flex-col gap-4" aria-label="Memos 服务配置">
        <section
          className="flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-4"
          aria-label="memos-cli"
          aria-busy={actionName.startsWith("cli-") || (!cli && !cliError)}
        >
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              <span className="font-medium">memos-cli</span>
              {cli ? (
                <span className="text-muted-foreground">{cli.installed ? "v" + cli.version : "未安装"}</span>
              ) : !cliError ? <Skeleton className="h-4 w-16" /> : null}
              <Button
                variant="ghost"
                size="icon"
                aria-label="刷新 CLI 状态"
                className="size-7"
                disabled={pending || (!cli && !cliError)}
                onClick={() => manageCli("status")}
              >
                <RefreshCw className={actionName === "cli-status" ? "animate-spin" : ""} />
              </Button>
            </div>
            {cli && (
              <div className="flex flex-wrap items-center gap-2">
                {(!cli.installed || cli.canUpgrade || !cli.onPath) && (
                  <Button
                    size="sm"
                    disabled={pending}
                    onClick={() => manageCli(cli.canUpgrade ? "upgrade" : "install")}
                  >
                    {actionName === "cli-install" || actionName === "cli-upgrade"
                      ? "处理中…"
                      : !cli.installed
                        ? "安装 v" + cli.available
                        : cli.canUpgrade ? "升级至 v" + cli.available : "加入 PATH"}
                  </Button>
                )}
                {cli.installed && (
                  <Dialog>
                    <DialogTrigger
                      render={
                        <Button size="sm" variant="outline" disabled={pending}>
                          {actionName === "cli-uninstall" ? "卸载中…" : "卸载 CLI"}
                        </Button>
                      }
                    />
                    <DialogContent>
                      <DialogHeader>
                        <DialogTitle>卸载 memos-cli？</DialogTitle>
                        <DialogDescription>
                          将移除本机程序和安装脚本添加的 PATH 项，保留服务地址和 Token。
                          其他使用该程序的工具也将无法调用它。
                        </DialogDescription>
                      </DialogHeader>
                      <DialogFooter>
                        <DialogClose render={<Button variant="outline">取消</Button>} />
                        <DialogClose
                          render={
                            <Button variant="destructive" disabled={pending} onClick={() => manageCli("uninstall")}>
                              确认卸载
                            </Button>
                          }
                        />
                      </DialogFooter>
                    </DialogContent>
                  </Dialog>
                )}
              </div>
            )}
          </div>
          {cliError && <p role="alert" className="text-sm break-all text-destructive">{cliError}</p>}
          {cli && (
            <p className="break-all font-mono text-xs text-muted-foreground">{cli.executable}</p>
          )}
          {cli?.conflict && (
            <p role="alert" className="text-sm break-all text-destructive">
              PATH 优先指向 {cli.conflict} 中的同名程序，请核对后再调用。
            </p>
          )}
          {cliNotice && <p role="status" className="text-xs text-muted-foreground">{cliNotice}</p>}
        </section>
        {error && (
          <Alert>
            <AlertTitle>操作未完成</AlertTitle>
            <AlertDescription className="break-all">{error}</AlertDescription>
          </Alert>
        )}
        {conflict && (
          <Alert>
            <AlertTitle>配置或凭据已变化</AlertTitle>
            <AlertDescription>输入已保留，请复制需要保留的内容再重新加载。</AlertDescription>
          </Alert>
        )}
        {(error || conflict) && (
          <Button
            variant="outline"
            className="self-start"
            disabled={pending}
            onClick={() => {
              if (dirty && !reload) {
                setReload(true);
                return;
              }
              setError("");
              setRefreshing(true);
              setRetry((value) => value + 1);
            }}
          >
            {!status ? "重试" : dirty && reload ? "放弃当前输入并重新加载" : "重新加载"}
          </Button>
        )}
        {!status ? (
          error ? null : (
            <Skeleton className="h-44 w-full rounded-xl" />
          )
        ) : (
          <fieldset
            disabled={pending}
            aria-busy={pending}
            className="flex min-w-0 flex-col gap-4 border-0 p-0"
          >
            <section className="@container flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-4">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span aria-hidden="true" className={dotClass} />
                  <span className="text-sm font-medium">{stateLabel}</span>
                  {stateMeta && (
                    <span className="truncate text-xs text-muted-foreground">{stateMeta}</span>
                  )}
                </div>
                {!connectionDirty && conn?.checkedAt && (
                  <span className="text-xs text-muted-foreground">
                    最近检测 {new Date(conn.checkedAt).toLocaleString()}
                  </span>
                )}
              </div>
              {!connectionDirty && conn?.state === "error" && conn.error && (
                <p role="alert" className="text-sm break-all text-destructive">
                  {conn.error}
                </p>
              )}
              <div className="grid min-w-0 gap-2">
                <label htmlFor="memos-instance-url" className="text-sm font-medium">
                  服务地址
                </label>
                <div className="flex min-w-0 items-center gap-2">
                  <Input
                    id="memos-instance-url"
                    className="min-w-0 flex-1"
                    value={instanceUrl}
                    placeholder="http://localhost:5230"
                    aria-invalid={invalidUrl || missingAddress}
                    onChange={(e) => {
                      setReuseToken(false);
                      setCopied(false);
                      setInstanceUrl(e.target.value);
                    }}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!instanceUrl.trim() || pending}
                    aria-label="复制服务地址"
                    title="复制服务地址"
                    onClick={copyAddress}
                  >
                    {copied ? <Check /> : <Copy />}
                  </Button>
                </div>
                {(invalidUrl || missingAddress) && (
                  <span className="text-xs text-destructive">
                    请输入完整的 HTTP(S) 服务地址，不含账号、密码、查询参数或片段
                  </span>
                )}
              </div>

              <div className="grid min-w-0 gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="memos-token" className="text-sm font-medium">
                    Access Token
                  </label>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={pending || (!tokenInput && !showToken)}
                      aria-controls="memos-token"
                      aria-pressed={showToken}
                      onClick={() => setShowToken((prev) => !prev)}
                    >
                      {showToken ? <EyeOff /> : <Eye />}
                      {showToken ? "隐藏" : "显示"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label="复制 Access Token"
                      disabled={!trimmedToken || pending}
                      onClick={() =>
                        void run("copy", async () => {
                          await navigator.clipboard.writeText(trimmedToken);
                          sdk.host.notify("Access Token 已复制", { tone: "success" });
                        })
                      }
                    >
                      <Copy /> 复制
                    </Button>
                  </div>
                </div>
                {showToken ? (
                  <Textarea
                    id="memos-token"
                    value={tokenInput}
                    autoComplete="off"
                    spellCheck={false}
                    className="max-h-48 min-w-0 break-all"
                    aria-invalid={invalidToken}
                    placeholder="粘贴 Access Token"
                    onChange={(e) => setTokenInput(e.target.value)}
                  />
                ) : (
                  <Input
                    id="memos-token"
                    type="password"
                    autoComplete="off"
                    value={tokenInput}
                    aria-invalid={invalidToken}
                    placeholder="粘贴 Access Token"
                    onChange={(e) => setTokenInput(e.target.value)}
                  />
                )}
                {invalidToken && (
                  <span className="col-span-full text-xs text-destructive">
                    Token 不能换行或超过 4096 个字符
                  </span>
                )}

                {needsConsent && (
                  <label className="col-span-full flex items-center gap-2 text-xs break-all">
                    <Switch
                      className="shrink-0"
                      checked={reuseToken}
                      onCheckedChange={setReuseToken}
                    />
                    <span className="min-w-0 break-all">
                      允许将原有 Access Token 用于 {nextConfig.instanceUrl}
                    </span>
                  </label>
                )}
              </div>
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="memos-read-only" className="text-sm font-medium">
                  Moon 只读模式
                </label>
                <Switch id="memos-read-only" checked={readOnly} onCheckedChange={setReadOnly} />
              </div>
              <p className="text-xs text-muted-foreground">
                直接调用 memos-cli 的权限由 Token 决定。连接信息保存在当前用户的 memos-cli/config.yaml 中。
              </p>
              <details className="group min-w-0 text-sm">
                <summary className="flex cursor-pointer list-none items-center gap-2 font-medium select-none [&::-webkit-details-marker]:hidden">
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
                  <span className="shrink-0">高级设置</span>
                  {invalidAdvanced.length > 0 && (
                    <span className="text-destructive group-open:hidden">
                      请检查{invalidAdvanced.join("、")}
                    </span>
                  )}
                </summary>
                <div className="mt-3 grid gap-x-4 gap-y-3 @sm:grid-cols-[100px_minmax(0,1fr)] @sm:items-center">
                  <span className="text-xs font-medium whitespace-nowrap text-muted-foreground">
                    默认可见性
                  </span>
                  <Select
                    disabled={pending}
                    value={defaultVisibility}
                    onValueChange={(value) => setDefaultVisibility(value as Visibility)}
                  >
                    <SelectTrigger aria-label="默认可见性" className="h-8 w-full max-w-44 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="PRIVATE">仅自己（PRIVATE）</SelectItem>
                      <SelectItem value="PROTECTED">登录用户（PROTECTED）</SelectItem>
                      <SelectItem value="PUBLIC">公开（PUBLIC）</SelectItem>
                    </SelectContent>
                  </Select>

                  <label
                    htmlFor="memos-page-size"
                    className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                  >
                    默认每页条数
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      id="memos-page-size"
                      type="number"
                      min={1}
                      max={100}
                      className="h-8 w-28 font-mono text-xs"
                      value={defaultPageSize}
                      aria-invalid={invalidPageSize}
                      onChange={(e) => setDefaultPageSize(e.target.value)}
                    />
                    {invalidPageSize && (
                      <span className="text-xs text-destructive">请输入 1–100 之间的整数</span>
                    )}
                  </div>

                  <label
                    htmlFor="memos-timeout"
                    className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                  >
                    请求超时
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      id="memos-timeout"
                      type="number"
                      min={5}
                      max={120}
                      className="h-8 w-28 font-mono text-xs"
                      value={timeoutSeconds}
                      aria-invalid={invalidTimeout}
                      onChange={(e) => setTimeoutSeconds(e.target.value)}
                    />
                    <span className="text-xs text-muted-foreground">秒</span>
                    {invalidTimeout && (
                      <span className="text-xs text-destructive">请输入 5–120 之间的整数</span>
                    )}
                  </div>
                </div>
              </details>
              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
                {dirty && (
                  <span className="mr-auto text-xs text-muted-foreground">
                    {savedToken && !trimmedToken ? "保存后将清除 Token" : "有未保存的修改"}
                  </span>
                )}
                <Button
                  variant="outline"
                  disabled={pending || conflict || blocked || hasInvalid || !canTest}
                  onClick={() => saveAndOptionallyTest(true)}
                >
                  <RefreshCw className={actionName === "test" ? "animate-spin" : ""} />
                  {actionName === "test" ? "测试中…" : dirty ? "保存并测试" : "测试连接"}
                </Button>
                <Button
                  disabled={pending || conflict || blocked || !dirty || hasInvalid}
                  onClick={() => saveAndOptionallyTest(false)}
                >
                  {actionName === "save" ? "保存中…" : "保存"}
                </Button>
              </div>
            </section>
          </fieldset>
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
