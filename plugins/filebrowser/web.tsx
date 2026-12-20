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
    Input,
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
    Skeleton,
    Switch,
  } = sdk.ui;

  const id = "filebrowser";

  type ShareUnit = "seconds" | "minutes" | "hours" | "days";

  type FileBrowserConfig = {
    instanceUrl: string;
    rootPrefix: string;
    defaultShareExpires: number;
    defaultShareUnit: ShareUnit;
    timeoutSeconds: number;
    readOnly: boolean;
  };

  type FileBrowserStatus = {
    configured: boolean;
    hasCredentials: boolean;
    username: string;
    password: string;
    credentialSummary: string;
    bound: boolean;
    credentialRevision: string;
    instanceUrl: string;
    rootPrefix: string;
    readOnly: boolean;
    connection: {
      state: "unconfigured" | "unknown" | "connected" | "error";
      user: string | null;
      checkedAt: string | null;
      error: string;
    };
  };

  type TestResult = {
    ok: boolean;
    user: string | null;
    latencyMs: number;
    error: string;
  };

  const defaultConfig: FileBrowserConfig = {
    instanceUrl: "",
    rootPrefix: "/",
    defaultShareExpires: 24,
    defaultShareUnit: "hours",
    timeoutSeconds: 60,
    readOnly: false,
  };

  const normalizeConfig = (raw: unknown): FileBrowserConfig => {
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
    const unit =
      record.defaultShareUnit === "seconds" ||
      record.defaultShareUnit === "minutes" ||
      record.defaultShareUnit === "days"
        ? record.defaultShareUnit
        : "hours";
    return {
      instanceUrl: typeof record.instanceUrl === "string" ? record.instanceUrl : "",
      rootPrefix:
        typeof record.rootPrefix === "string" && record.rootPrefix.trim() ? record.rootPrefix : "/",
      defaultShareExpires:
        typeof record.defaultShareExpires === "number" &&
        record.defaultShareExpires >= 1 &&
        record.defaultShareExpires <= 3650
          ? Math.trunc(record.defaultShareExpires)
          : 24,
      defaultShareUnit: unit,
      timeoutSeconds:
        typeof record.timeoutSeconds === "number" &&
        record.timeoutSeconds >= 5 &&
        record.timeoutSeconds <= 300
          ? Math.trunc(record.timeoutSeconds)
          : 60,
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
    const [status, setStatus] = useState<FileBrowserStatus>();
    const [savedConfig, setSavedConfig] = useState<FileBrowserConfig>(defaultConfig);
    const [instanceUrl, setInstanceUrl] = useState("");
    const [rootPrefix, setRootPrefix] = useState("/");
    const [defaultShareExpires, setDefaultShareExpires] = useState("24");
    const [defaultShareUnit, setDefaultShareUnit] = useState<ShareUnit>("hours");
    const [timeoutSeconds, setTimeoutSeconds] = useState("60");
    const [readOnly, setReadOnly] = useState(false);
    const [usernameInput, setUsernameInput] = useState("");
    const [passwordInput, setPasswordInput] = useState("");
    const [reusePassword, setReusePassword] = useState(false);
    const [showPassword, setShowPassword] = useState(false);
    const [error, setError] = useState("");
    const [copied, setCopied] = useState(false);
    const [actionName, setActionName] = useState("");

    const [refreshing, setRefreshing] = useState(false);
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
      credentialRef.current = nextStatus.credentialRevision;
      setConflict(false);
      setPartial(false);
      setReload(false);
      setCopied(false);
      setShowPassword(false);
      setSavedConfig(cfg);
      setReusePassword(false);
      setInstanceUrl(cfg.instanceUrl);
      setRootPrefix(cfg.rootPrefix);
      setDefaultShareExpires(String(cfg.defaultShareExpires));
      setDefaultShareUnit(cfg.defaultShareUnit);
      setTimeoutSeconds(String(cfg.timeoutSeconds));
      setReadOnly(cfg.readOnly);
      setUsernameInput(nextStatus.username || "");
      setPasswordInput(nextStatus.password || "");
      setStatus(nextStatus);
    };

    const fetchAll = async (signal: AbortSignal) => {
      const [configuration, statusRes] = await Promise.all([
        sdk.host.readConfiguration(signal),
        sdk.call<{ value: FileBrowserStatus }>("status", {}, undefined, signal),
      ]);
      const entry = configuration;
      if (!entry) throw new Error("FileBrowser 配置不可用，请重新加载。");
      if (normalizeConfig(entry.configuration).instanceUrl.trim() !== statusRes.value.instanceUrl)
        throw new Error("服务配置正在变化，请重新加载。");
      return {
        entry,
        cfg: normalizeConfig(entry.configuration),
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
                  old.credentialRevision !== fresh.status.credentialRevision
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
      if (name !== "copy") setError("");
      try {
        await action(controller.signal);
      } catch (reason) {
        if (!controller.signal.aborted) setError(errorText(reason));
      } finally {
        busy.current = false;
        if (!controller.signal.aborted) setActionName("");
      }
    };

    const invalidUrl = !isValidHttpUrl(instanceUrl);
    const invalidExpires =
      !/^\d+$/.test(defaultShareExpires) ||
      Number(defaultShareExpires) < 1 ||
      Number(defaultShareExpires) > 3650;
    const invalidTimeout =
      !/^\d+$/.test(timeoutSeconds) || Number(timeoutSeconds) < 5 || Number(timeoutSeconds) > 300;
    const partialCreds = usernameInput.trim().length > 0 !== passwordInput.length > 0;
    const segments = rootPrefix
      .trim()
      .replaceAll("\\", "/")
      .split("/")
      .filter((x) => x && x !== ".");
    const invalidRoot =
      (!segments.length && rootPrefix.trim() !== "/") ||
      segments.includes("..") ||
      /[\0-\x1f]/.test(rootPrefix);
    const effectiveRoot = "/" + segments.join("/");
    const invalidAdvanced = [
      invalidRoot && "远程根路径",
      invalidExpires && "默认分享时长",
      invalidTimeout && "请求超时",
    ].filter(Boolean);
    const invalidLength = usernameInput.trim().length > 256 || passwordInput.length > 4096;
    const missingAddress = !instanceUrl.trim() && Boolean(usernameInput.trim() || passwordInput);
    const hasInvalid =
      invalidUrl || invalidAdvanced.length > 0 || partialCreds || invalidLength || missingAddress;

    const nextConfig: FileBrowserConfig = {
      instanceUrl:
        instanceUrl.trim() && !invalidUrl
          ? normalizedAddress(new URL(instanceUrl.trim()))
          : instanceUrl.trim(),
      rootPrefix: effectiveRoot,
      defaultShareExpires: Number(defaultShareExpires) || savedConfig.defaultShareExpires,
      defaultShareUnit,
      timeoutSeconds: Number(timeoutSeconds) || savedConfig.timeoutSeconds,
      readOnly,
    };

    const configDirty =
      nextConfig.instanceUrl !== savedConfig.instanceUrl ||
      nextConfig.rootPrefix !== savedConfig.rootPrefix ||
      nextConfig.defaultShareExpires !== savedConfig.defaultShareExpires ||
      nextConfig.defaultShareUnit !== savedConfig.defaultShareUnit ||
      nextConfig.timeoutSeconds !== savedConfig.timeoutSeconds ||
      nextConfig.readOnly !== savedConfig.readOnly;
    const savedUsername = status?.username || "";
    const savedPassword = status?.password || "";
    const trimmedUsername = usernameInput.trim();
    const needsConsent = Boolean(
      nextConfig.instanceUrl &&
      savedPassword &&
      savedPassword === passwordInput &&
      (!status?.bound || nextConfig.instanceUrl !== savedConfig.instanceUrl),
    );
    const blocked = needsConsent && !reusePassword;
    const credsDirty =
      partial ||
      needsConsent ||
      trimmedUsername !== savedUsername ||
      passwordInput !== savedPassword;
    const dirty = configDirty || credsDirty || hasInvalid;
    const canTest = Boolean(nextConfig.instanceUrl && trimmedUsername && passwordInput);
    dirtyRef.current = dirty;
    const matches = (value: FileBrowserStatus) =>
      value.username === trimmedUsername &&
      value.password === passwordInput &&
      (!passwordInput || value.bound);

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
              configuration: JSON.stringify(nextConfig),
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
        setSavedConfig(nextConfig);
      }
      try {
        if (credsDirty) {
          const input = {
            instanceUrl: nextConfig.instanceUrl,
            credentialRevision: credentialRef.current,
          };
          if (trimmedUsername && passwordInput) {
            await sdk.call(
              "setCredentials",
              { ...input, username: trimmedUsername, password: passwordInput },
              undefined,
              signal,
            );
          } else {
            await sdk.call("clearCredentials", input, undefined, signal);
          }
        }
        const fresh = await fetchAll(signal);
        signal.throwIfAborted();
        if (fresh.entry.revision !== baseline.current.revision || !matches(fresh.status)) {
          setConflict(true);
          throw new Error("保存期间配置或凭据发生变化，请重新加载。");
        }
        applyDraft(fresh);
      } catch (reason) {
        signal.throwIfAborted();
        const fresh = await fetchAll(signal).catch(() => null);
        if (fresh && fresh.entry.revision === baseline.current.revision) {
          if (fresh.status.credentialRevision !== credentialRef.current && !matches(fresh.status))
            setConflict(true);
          else credentialRef.current = fresh.status.credentialRevision;
          setStatus(fresh.status);
          setPartial(credsDirty && !matches(fresh.status));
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
          sdk.host.notify("FileBrowser 配置已保存", { tone: "success" });
          return;
        }
        const res = await sdk.call<{ value: TestResult }>("testConnection", {}, undefined, signal);
        const fresh = await fetchAll(signal);
        if (!signal.aborted) applyDraft(fresh);
        sdk.host.refresh();
        if (res.value.ok) {
          sdk.host.notify(
            `登录及根目录检查成功${res.value.user ? `（${res.value.user}）` : ""} · ${res.value.latencyMs}ms`,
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
    const dotClass =
      conn?.state === "connected"
        ? "size-2 rounded-full bg-emerald-500"
        : conn?.state === "error"
          ? "size-2 rounded-full bg-destructive"
          : "size-2 rounded-full bg-muted-foreground/40";
    const stateLabel =
      conn?.state === "connected"
        ? "已连接"
        : conn?.state === "error"
          ? "连接失败"
          : status?.configured
            ? "待测试"
            : status?.hasCredentials
              ? "待确认凭据"
              : "未配置";
    const stateMeta = [conn?.user, status?.readOnly ? "只读" : ""].filter(Boolean).join(" · ");

    return (
      <div className="flex min-w-0 flex-col gap-4" aria-label="FileBrowser 服务配置">
        {error && (
          <Alert>
            <AlertTitle>操作未完成</AlertTitle>
            <AlertDescription className="break-all">{error}</AlertDescription>
          </Alert>
        )}
        {conn?.state === "error" && conn.error && (
          <Alert>
            <AlertTitle>连接探测失败</AlertTitle>
            <AlertDescription className="break-all">{conn.error}</AlertDescription>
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
            <section className="flex flex-col gap-4 rounded-xl border bg-card p-4">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span aria-hidden="true" className={dotClass} />
                  <span className="text-sm font-medium">{stateLabel}</span>
                  {stateMeta && (
                    <span className="truncate text-xs text-muted-foreground">{stateMeta}</span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {instanceUrl.trim() && (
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
                    disabled={pending || conflict || blocked || hasInvalid || !canTest}
                    onClick={() => saveAndOptionallyTest(true)}
                  >
                    <RefreshCw className="size-3.5" />
                    {actionName === "test" ? "测试中…" : dirty ? "保存并测试" : "测试连接"}
                  </Button>
                </div>
              </div>

              {conn?.checkedAt && (
                <span className="text-xs text-muted-foreground">
                  最近检测 {new Date(conn.checkedAt).toLocaleString()}
                </span>
              )}
              <div className="grid gap-x-4 gap-y-3 border-t pt-4 sm:grid-cols-[84px_minmax(0,1fr)] sm:items-center">
                <label
                  htmlFor="fb-instance-url"
                  className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                >
                  服务地址
                </label>
                <div className="flex flex-col gap-1">
                  <Input
                    id="fb-instance-url"
                    className="h-8 font-mono text-xs"
                    value={instanceUrl}
                    placeholder="https://files.example.com"
                    aria-invalid={invalidUrl || missingAddress}
                    onChange={(e) => {
                      setReusePassword(false);
                      setCopied(false);
                      setInstanceUrl(e.target.value);
                    }}
                  />
                  {(invalidUrl || missingAddress) && (
                    <span className="text-xs text-destructive">
                      请输入完整的 HTTP(S) 服务地址，不含账号、密码、查询参数或片段
                    </span>
                  )}
                </div>

                <label
                  htmlFor="fb-username"
                  className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                >
                  登录凭据
                </label>
                <div className="flex flex-col gap-1">
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_auto]">
                    <Input
                      id="fb-username"
                      className="col-span-full h-8 min-w-0 text-xs sm:col-span-1"
                      value={usernameInput}
                      placeholder="用户名"
                      aria-label="用户名"
                      aria-describedby={
                        partialCreds || invalidLength ? "fb-credentials-error" : undefined
                      }
                      aria-invalid={partialCreds || invalidLength}
                      onChange={(e) => {
                        setReusePassword(false);
                        setUsernameInput(e.target.value);
                      }}
                    />
                    <Input
                      id="fb-password"
                      type={showPassword ? "text" : "password"}
                      className="h-8 min-w-0 font-mono text-xs"
                      value={passwordInput}
                      placeholder="密码"
                      aria-label="密码"
                      aria-describedby={
                        partialCreds || invalidLength ? "fb-credentials-error" : undefined
                      }
                      aria-invalid={partialCreds || invalidLength}
                      onChange={(e) => {
                        setReusePassword(false);
                        setPasswordInput(e.target.value);
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      className="h-8 w-8 shrink-0 px-0"
                      aria-label={showPassword ? "隐藏密码" : "显示密码"}
                      onClick={() => setShowPassword((prev) => !prev)}
                    >
                      {showPassword ? (
                        <EyeOff className="size-3.5" />
                      ) : (
                        <Eye className="size-3.5" />
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-8 w-8 shrink-0 px-0"
                      aria-label="复制密码"
                      disabled={!passwordInput || pending}
                      onClick={() =>
                        void run("copy", async () => {
                          await navigator.clipboard.writeText(passwordInput);
                          sdk.host.notify("密码已复制", { tone: "success" });
                        })
                      }
                    >
                      <Copy className="size-3.5" />
                    </Button>
                  </div>
                  {(partialCreds || invalidLength) && (
                    <span id="fb-credentials-error" className="text-xs text-destructive">
                      {partialCreds
                        ? "请同时填写用户名和密码"
                        : "用户名最多 256 个字符，密码最多 4096 个字符"}
                    </span>
                  )}
                </div>

                {needsConsent && (
                  <label className="col-span-full flex min-w-0 items-center gap-2 text-xs">
                    <Switch
                      className="shrink-0"
                      checked={reusePassword}
                      onCheckedChange={setReusePassword}
                    />
                    <span className="min-w-0 break-all">
                      确认将已保存的密码用于 {trimmedUsername} @ {nextConfig.instanceUrl}
                    </span>
                  </label>
                )}
                <span className="text-xs font-medium whitespace-nowrap text-muted-foreground">
                  只读模式
                </span>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-muted-foreground">
                    开启后拒绝所有创建、修改、删除、上传、下载和分享写入
                  </span>
                  <Switch aria-label="只读模式" checked={readOnly} onCheckedChange={setReadOnly} />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 border-t pt-3">
                {dirty && (
                  <span className="mr-auto text-xs text-muted-foreground">有未保存的修改</span>
                )}
                <Button
                  className="h-8 text-xs"
                  disabled={pending || conflict || blocked || !dirty || hasInvalid}
                  onClick={() => saveAndOptionallyTest(false)}
                >
                  {actionName === "save" ? "保存中…" : "保存"}
                </Button>
              </div>
            </section>

            <details className="group rounded-xl border bg-card px-4 py-3 text-sm">
              <summary className="flex cursor-pointer list-none items-center gap-2 text-xs font-medium text-foreground select-none [&::-webkit-details-marker]:hidden">
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
                <span className="shrink-0">高级参数</span>
                {invalidAdvanced.length > 0 && (
                  <span className="text-destructive group-open:hidden">
                    请检查{invalidAdvanced.join("、")}
                  </span>
                )}
              </summary>
              <div className="mt-3 grid gap-x-4 gap-y-3 border-t pt-3 sm:grid-cols-[84px_minmax(0,1fr)] sm:items-center">
                <label
                  htmlFor="fb-root-prefix"
                  className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                >
                  远程根路径
                </label>
                <div className="min-w-0">
                  <Input
                    aria-invalid={invalidRoot}
                    id="fb-root-prefix"
                    className="h-8 font-mono text-xs"
                    value={rootPrefix}
                    placeholder="/"
                    onChange={(e) => setRootPrefix(e.target.value)}
                  />
                  <span
                    className={
                      invalidRoot
                        ? "text-xs text-destructive"
                        : "break-all text-xs text-muted-foreground"
                    }
                  >
                    {invalidRoot
                      ? "填写 / 或明确的目录路径，不能包含 .. 跳转或控制字符"
                      : "允许访问 " + effectiveRoot + " 及其子目录"}
                  </span>
                </div>

                <label
                  htmlFor="fb-share-expires"
                  className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                >
                  默认分享时长
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    id="fb-share-expires"
                    type="number"
                    min={1}
                    max={3650}
                    className="h-8 w-28 font-mono text-xs"
                    value={defaultShareExpires}
                    aria-invalid={invalidExpires}
                    onChange={(e) => setDefaultShareExpires(e.target.value)}
                  />
                  <Select
                    disabled={pending}
                    value={defaultShareUnit}
                    onValueChange={(value) => setDefaultShareUnit(value as ShareUnit)}
                  >
                    <SelectTrigger aria-label="分享时长单位" className="h-8 w-24 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="seconds">秒</SelectItem>
                      <SelectItem value="minutes">分钟</SelectItem>
                      <SelectItem value="hours">小时</SelectItem>
                      <SelectItem value="days">天</SelectItem>
                    </SelectContent>
                  </Select>
                  {invalidExpires && (
                    <span className="text-xs text-destructive">请输入 1–3650 之间的整数</span>
                  )}
                </div>

                <label
                  htmlFor="fb-timeout"
                  className="text-xs font-medium whitespace-nowrap text-muted-foreground"
                >
                  请求超时
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    id="fb-timeout"
                    type="number"
                    min={5}
                    max={300}
                    className="h-8 w-28 font-mono text-xs"
                    value={timeoutSeconds}
                    aria-invalid={invalidTimeout}
                    onChange={(e) => setTimeoutSeconds(e.target.value)}
                  />
                  <span className="text-xs text-muted-foreground">秒</span>
                  {invalidTimeout && (
                    <span className="text-xs text-destructive">请输入 5–300 之间的整数</span>
                  )}
                </div>
              </div>
            </details>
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
