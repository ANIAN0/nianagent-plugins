import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, Download, MonitorPlay, RefreshCw, Square, Wifi, WifiOff } from "lucide-react";
import type {
  AndroidControlAction,
  AndroidControlOperation,
  AndroidControlService,
  AndroidControlStatus,
  AndroidDevice,
} from "./types";
import type { PluginWebModule, PluginWebSDK } from "@moon/plugin-sdk";
import "./scope.css";

export default function createPlugin(sdk: PluginWebSDK): PluginWebModule {
  const { Alert, AlertDescription, AlertTitle, Badge, Button, Input, Skeleton, Switch } = sdk.ui;

  const id = "android-control";

  type AndroidControlConfig = {
    scrcpyPath: string;
    defaultSerial: string;
    readOnly: boolean;
    allowClipboard: boolean;
    allowAppLifecycle: boolean;
    allowApkInstall: boolean;
    allowFileTransfer: boolean;
    mirrorMaxSize: number;
    mirrorScreenOff: boolean;
    mirrorStayAwake: boolean;
    mirrorReadOnly: boolean;
  };

  type AndroidControlConfigState = {
    revision: number;
    enabled: boolean;
    config: AndroidControlConfig;
  };

  const defaultConfig: AndroidControlConfig = {
    scrcpyPath: "",
    defaultSerial: "",
    readOnly: false,
    allowClipboard: false,
    allowAppLifecycle: true,
    allowApkInstall: false,
    allowFileTransfer: false,
    mirrorMaxSize: 1080,
    mirrorScreenOff: false,
    mirrorStayAwake: true,
    mirrorReadOnly: false,
  };

  const normalizeConfig = (raw: unknown): AndroidControlConfig => {
    let parsed = raw;
    if (typeof raw === "string") {
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error("配置无法读取，请刷新后重试。");
      }
    }
    if (!parsed || typeof parsed !== "object") throw new Error("配置无法读取，请刷新后重试。");
    const r = parsed as Record<string, unknown>;
    if (Object.entries(defaultConfig).some(([key, example]) => typeof r[key] !== typeof example))
      throw new Error("配置字段不完整，请检查插件版本。");
    const maxSize = Number(r.mirrorMaxSize);
    return {
      scrcpyPath: typeof r.scrcpyPath === "string" ? r.scrcpyPath.trim() : "",
      defaultSerial: typeof r.defaultSerial === "string" ? r.defaultSerial.trim() : "",
      readOnly: Boolean(r.readOnly),
      allowClipboard: Boolean(r.allowClipboard),
      allowAppLifecycle: r.allowAppLifecycle === undefined ? true : Boolean(r.allowAppLifecycle),
      allowApkInstall: Boolean(r.allowApkInstall),
      allowFileTransfer: Boolean(r.allowFileTransfer),
      mirrorMaxSize: Number.isFinite(maxSize) && maxSize >= 0 ? maxSize : 1080,
      mirrorScreenOff: Boolean(r.mirrorScreenOff),
      mirrorStayAwake: r.mirrorStayAwake === undefined ? true : Boolean(r.mirrorStayAwake),
      mirrorReadOnly: Boolean(r.mirrorReadOnly),
    };
  };

  const readConfig = async (signal?: AbortSignal): Promise<AndroidControlConfigState> => {
    const item = await sdk.host.readConfiguration(signal);
    if (!item) throw new Error("插件配置不可用。");
    return {
      revision: item.revision,
      enabled: item?.enabled ?? true,
      config: normalizeConfig(item?.configuration),
    };
  };

  const saveConfig = async (
    current: AndroidControlConfigState,
    next: AndroidControlConfig,
    signal?: AbortSignal,
  ): Promise<AndroidControlConfigState> => {
    const plugin = await sdk.host.configure(
      {
        revision: current.revision,
        enabled: current.enabled,
        configuration: JSON.stringify(next),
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

  const createService = (active: () => AbortSignal | undefined): AndroidControlService => ({
    read: async (signal) =>
      (await sdk.call<{ value: AndroidControlStatus }>("status", {}, undefined, signal ?? active()))
        .value,
    manage: async (action) =>
      (
        await sdk.call<{
          value: Awaited<ReturnType<AndroidControlService["manage"]>>;
        }>(action, {}, undefined, active())
      ).value,
    cancelManage: async () =>
      (
        await sdk.call<{
          value: Awaited<ReturnType<AndroidControlService["cancelManage"]>>;
        }>("cancel-manage", {}, undefined, active())
      ).value,
    refreshDevices: async () =>
      (
        await sdk.call<{
          value: Awaited<ReturnType<AndroidControlService["refreshDevices"]>>;
        }>("refresh-devices", {}, undefined, active())
      ).value,
    connectWireless: async (address) =>
      (
        await sdk.call<{
          value: Awaited<ReturnType<AndroidControlService["connectWireless"]>>;
        }>("connect-wireless", { address }, undefined, active())
      ).value,
    pairWireless: async (address, pairingCode) =>
      (
        await sdk.call<{
          value: Awaited<ReturnType<AndroidControlService["pairWireless"]>>;
        }>("pair-wireless", { address, pairingCode }, undefined, active())
      ).value,
    enableTcpip: async (serial, port) =>
      (
        await sdk.call<{
          value: Awaited<ReturnType<AndroidControlService["enableTcpip"]>>;
        }>("enable-tcpip", port ? { serial, port } : { serial }, undefined, active())
      ).value,
    disconnectWireless: async (serial) =>
      (
        await sdk.call<{
          value: Awaited<ReturnType<AndroidControlService["disconnectWireless"]>>;
        }>("disconnect-wireless", { serial }, undefined, active())
      ).value,
    startMirror: async (input) =>
      (
        await sdk.call<{
          value: Awaited<ReturnType<AndroidControlService["startMirror"]>>;
        }>("start-mirror", input || {}, undefined, active())
      ).value,
    stopMirror: async (serial) =>
      (
        await sdk.call<{
          value: Awaited<ReturnType<AndroidControlService["stopMirror"]>>;
        }>("stop-mirror", { serial }, undefined, active())
      ).value,
    probeDevice: async (serial) =>
      (
        await sdk.call<{
          value: Awaited<ReturnType<AndroidControlService["probeDevice"]>>;
        }>("probe-device", serial ? { serial } : {}, undefined, active())
      ).value,
  });

  const errorText = (error: unknown) =>
    error instanceof Error
      ? error.message
      : typeof error === "string" && error.trim()
        ? error
        : "安卓控制操作未完成，请刷新后重试。";

  const manualInstallCommand = (
    pm: AndroidControlStatus["installation"]["packageManager"],
  ): string | null => {
    if (pm === "winget") {
      return '& "$env:LOCALAPPDATA\\Microsoft\\WindowsApps\\winget.exe" install --exact Genymobile.scrcpy --accept-source-agreements --accept-package-agreements';
    }
    if (pm === "scoop") return "scoop install scrcpy adb";
    if (pm === "choco") return "choco install scrcpy adb -y";
    if (pm === "brew") return "brew install scrcpy";
    return null;
  };

  const sourceLabel = (source: AndroidControlStatus["installation"]["source"]) => {
    if (source === "custom") return "自定义路径";
    if (source === "path") return "系统 PATH";
    if (source === "package-manager") return "系统包管理器目录";
    return "未发现";
  };

  function StatusDot({ tone }: { tone: "ok" | "idle" | "warn" | "error" }) {
    return (
      <span
        aria-hidden="true"
        className={
          tone === "ok"
            ? "size-2 shrink-0 rounded-full bg-emerald-500"
            : tone === "warn"
              ? "size-2 shrink-0 rounded-full bg-amber-500"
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

  const maxSizeOptions = [
    { label: "720p", value: 720 },
    { label: "1080p", value: 1080 },
    { label: "1440p", value: 1440 },
    { label: "原始", value: 0 },
  ];

  function Page() {
    const lifetime = useRef<AbortController | null>(null);
    const source = useMemo(() => createService(() => lifetime.current?.signal), []);
    const [reload, setReload] = useState(0);
    const [ready, setReady] = useState(false);
    const [conflict, setConflict] = useState(false);
    const mirrorDirty = useRef(false);
    const busyRef = useRef(false);
    const configRef = useRef<AndroidControlConfigState | null>(null);
    const pathDirty = useRef(false);
    const ticket = useRef(0);
    const [value, setValue] = useState<AndroidControlStatus>();
    const [configState, setConfigState] = useState<AndroidControlConfigState>({
      revision: 0,
      enabled: true,
      config: defaultConfig,
    });
    const [customPathDraft, setCustomPathDraft] = useState("");
    const [wirelessOpen, setWirelessOpen] = useState(false);
    const [connectAddress, setConnectAddress] = useState("");
    const [pairAddress, setPairAddress] = useState("");
    const [pairCode, setPairCode] = useState("");
    const [savingConfig, setSavingConfig] = useState(false);
    const [pending, setPending] = useState("");
    const [error, setError] = useState("");

    useEffect(() => {
      const controller = new AbortController();
      lifetime.current = controller;
      let generation = 0;
      const load = async (initial = false) => {
        const serial = ++generation;
        const request = ++ticket.current;
        try {
          const [cfg, status] = await Promise.all([
            readConfig(controller.signal),
            source.read(controller.signal),
          ]);
          if (controller.signal.aborted || serial !== generation || busyRef.current) return;
          if (!initial && pathDirty.current && cfg.revision !== configRef.current?.revision) {
            setConflict(true);
            return;
          }
          configRef.current = cfg;
          setConfigState(cfg);
          if (!pathDirty.current) setCustomPathDraft(cfg.config.scrcpyPath);
          if (request === ticket.current || initial) setValue(status);
          setReady(true);
          setConflict(false);
          if (initial) setError("");
        } catch (reason) {
          if (!controller.signal.aborted && serial === generation) {
            setReady(false);
            setError(errorText(reason));
          }
        }
      };
      void load(true);
      const refreshStatus = () => {
        if (busyRef.current) {
          mirrorDirty.current = true;
          return;
        }
        const request = ++ticket.current;
        void source
          .read(controller.signal)
          .then((res) => {
            if (!controller.signal.aborted && request === ticket.current && configRef.current)
              setValue(res);
          })
          .catch((reason) => {
            if (!controller.signal.aborted && request === ticket.current)
              setError(errorText(reason));
          });
      };
      const offStatus = sdk.onEvent("status-changed", refreshStatus);
      const offDevices = sdk.onEvent("devices-changed", refreshStatus);
      const offMirror = sdk.onEvent("mirror-changed", (event) => {
        if (event && typeof event === "object" && "error" in event && event.error)
          setError(String(event.error));
        refreshStatus();
      });
      const offOperation = sdk.onEvent("operation-changed", (payload) => {
        if (controller.signal.aborted) return;
        const nextOp =
          payload && typeof payload === "object" && "operation" in payload
            ? ((payload as { operation?: AndroidControlOperation | null }).operation ?? null)
            : null;
        if (!nextOp) return;
        setValue((prev) => (prev ? { ...prev, operation: nextOp } : prev));
      });
      const offConfig = sdk.host.onConfigurationChange(() => {
        if (!busyRef.current) void load();
      });
      return () => {
        controller.abort();
        offStatus();
        offDevices();
        offMirror();
        offOperation();
        offConfig();
      };
    }, [source, reload]);

    const logBoxRef = useRef<HTMLPreElement | null>(null);
    const isOperationRunning = value?.operation?.state === "running";
    const operationLogCount = value?.operation?.logs?.length ?? 0;

    useEffect(() => {
      if (!isOperationRunning) return;
      const controller = new AbortController();
      const timer = window.setInterval(() => {
        if (busyRef.current) return;
        const request = ++ticket.current;
        void source
          .read(controller.signal)
          .then((res) => {
            if (!controller.signal.aborted && request === ticket.current) setValue(res);
          })
          .catch(() => {});
      }, 1000);
      return () => {
        controller.abort();
        window.clearInterval(timer);
      };
    }, [isOperationRunning, source]);

    useEffect(() => {
      const el = logBoxRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    }, [operationLogCount]);

    const updateConfig = async (patch: Partial<AndroidControlConfig>, toastMessage?: string) => {
      const signal = lifetime.current?.signal;
      const previous = configRef.current;
      if (!previous || !signal || busyRef.current || conflict || !ready) return;
      busyRef.current = true;
      ++ticket.current;
      setSavingConfig(true);
      setError("");
      let committed = false;
      try {
        const saved = await saveConfig(previous, { ...previous.config, ...patch }, signal);
        if (signal.aborted) return;
        committed = true;
        configRef.current = saved;
        setConfigState(saved);
        if (patch.scrcpyPath !== undefined) {
          pathDirty.current = false;
          setCustomPathDraft(saved.config.scrcpyPath);
        }
        const latest = await source.read(signal);
        if (signal.aborted) return;
        setValue(latest);
        if (toastMessage) sdk.host.notify(toastMessage, { tone: "success" });
      } catch (reason) {
        if (signal.aborted) return;
        if (!committed) {
          const current = await readConfig(signal).catch(() => null);
          if (current?.revision !== previous.revision) setConflict(true);
        }
        setError((committed ? "配置已保存，状态刷新失败。" : "") + errorText(reason));
      } finally {
        busyRef.current = false;
        if (!signal.aborted) setSavingConfig(false);
      }
    };

    const runAction = async (key: string, fn: () => Promise<void>) => {
      const signal = lifetime.current?.signal;
      if (busyRef.current || !ready || !signal || signal.aborted) return;
      busyRef.current = true;
      ++ticket.current;
      setPending(key);
      setError("");
      try {
        await fn();
      } catch (reason) {
        if (!signal.aborted) setError(errorText(reason));
      } finally {
        busyRef.current = false;
        if (!signal.aborted) {
          setPending("");
          if (mirrorDirty.current) {
            mirrorDirty.current = false;
            const request = ++ticket.current;
            void source
              .read(signal)
              .then((status) => {
                if (!signal.aborted && request === ticket.current) setValue(status);
              })
              .catch((reason) => {
                if (!signal.aborted) setError(errorText(reason));
              });
          }
        }
      }
    };

    const runManage = async (action: AndroidControlAction) => {
      await runAction(action, async () => {
        await source.manage(action);
        const latest = await source.read();
        setValue(latest);
      });
    };

    const runCancelManage = async () => {
      await runAction("cancel-manage", async () => {
        const res = await source.cancelManage();
        if (res.operation) {
          setValue((prev) => (prev ? { ...prev, operation: res.operation } : prev));
        }
      });
    };

    const retry = () => {
      setReady(false);
      setError("");
      setReload((n) => n + 1);
    };
    if (!ready && error)
      return (
        <Alert>
          <AlertTitle>读取失败</AlertTitle>
          <AlertDescription className="wrap-anywhere">{error}</AlertDescription>
          <Button variant="outline" onClick={retry}>
            重新读取
          </Button>
        </Alert>
      );
    if (!ready) {
      return (
        <div className="flex min-w-0 flex-col gap-4">
          <Skeleton className="h-44 w-full rounded-xl" />
          <Skeleton className="h-36 w-full rounded-xl" />
          <Skeleton className="h-44 w-full rounded-xl" />
        </div>
      );
    }

    const installation = value?.installation;
    const devices = value?.devices ?? [];
    const operation = value?.operation;
    const runningJob = operation?.state === "running";
    const busy = Boolean(pending) || runningJob || savingConfig || conflict;
    const cfg = configState.config;
    const onlineDevices = devices.filter((d) => d.state === "device");

    const deviceSummaryTone: "ok" | "idle" | "warn" | "error" = !installation?.usable
      ? "idle"
      : onlineDevices.length > 0
        ? "ok"
        : devices.some((d) => d.state === "unauthorized")
          ? "warn"
          : "idle";

    const deviceSummaryText = !installation?.usable
      ? "未检测到可用 ADB"
      : onlineDevices.length > 0
        ? `已连接 ${onlineDevices.length} 台设备`
        : devices.length > 0
          ? `${devices.length} 台设备待授权或离线`
          : "未检测到设备";

    const envTone: "ok" | "idle" | "warn" | "error" =
      installation?.state === "ready"
        ? "ok"
        : installation?.state === "partial"
          ? "warn"
          : installation?.state === "unavailable"
            ? "error"
            : "idle";

    const envSummary =
      installation?.state === "ready"
        ? `scrcpy ${installation.scrcpyVersion || ""} · adb ${installation.adbVersion || ""}`.trim()
        : installation?.state === "partial"
          ? "部分依赖可用"
          : installation?.state === "unavailable"
            ? "环境异常"
            : "未安装 scrcpy / ADB";

    const missingDefault =
      cfg.defaultSerial && !onlineDevices.some((d) => d.serial === cfg.defaultSerial);
    const deviceIssue = [
      missingDefault ? "默认设备离线，已暂停自动选择。" : "",
      devices.find((d) => d.issue)?.issue,
      value?.issue || installation?.issue,
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <div className="flex min-w-0 flex-col gap-4 text-sm">
        {conflict && (
          <Alert>
            <AlertTitle>配置已变化，已保留路径草稿</AlertTitle>
            <AlertDescription>请核对新的安全设置后再保存。</AlertDescription>
            <Button onClick={retry} variant="outline">
              重新读取并保留路径
            </Button>
          </Alert>
        )}
        {cfg.defaultSerial && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="wrap-anywhere">指定设备 · {cfg.defaultSerial}</span>
            <Button
              disabled={busy}
              variant="outline"
              size="sm"
              onClick={() => void updateConfig({ defaultSerial: "" })}
            >
              取消指定
            </Button>
          </div>
        )}
        {(error || deviceIssue) && (
          <Alert>
            <AlertTitle>{error ? "操作未完成" : "设备连接提示"}</AlertTitle>
            <AlertDescription className="break-words">{error || deviceIssue}</AlertDescription>
          </Alert>
        )}

        {/* Card 1 · 设备与连接 */}
        <section className="rounded-xl border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
            <div className="flex min-w-0 items-center gap-2">
              <StatusDot tone={deviceSummaryTone} />
              <span className="truncate font-medium text-foreground">{deviceSummaryText}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant={wirelessOpen ? "secondary" : "outline"}
                size="sm"
                className="h-8"
                disabled={!installation?.usable || busy}
                onClick={() => setWirelessOpen((v) => !v)}
              >
                <Wifi className="size-3.5" />
                无线连接
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8"
                disabled={busy}
                onClick={() =>
                  void runAction("refresh", async () => {
                    await source.refreshDevices();
                    const latest = await source.read();
                    setValue(latest);
                  })
                }
              >
                <RefreshCw className={`size-3.5 ${pending === "refresh" ? "animate-spin" : ""}`} />
                刷新
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8"
                disabled={!installation?.usable || onlineDevices.length === 0 || busy}
                onClick={() =>
                  void runAction("probe", async () => {
                    const res = await source.probeDevice();
                    sdk.host.notify(
                      `已连通 ${res.model}（${res.resolution}），识别 ${res.uiNodeCount} 个控件`,
                      { tone: "success" },
                    );
                  })
                }
              >
                检测设备
              </Button>
            </div>
          </div>

          {wirelessOpen && (
            <div className="flex flex-col gap-2.5 border-b py-3">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  value={connectAddress}
                  onChange={(e) => setConnectAddress(e.target.value)}
                  placeholder="连接地址，例如 192.168.1.23:5555"
                  className="h-8 min-w-[200px] flex-1 font-mono text-xs"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8"
                  disabled={busy || !connectAddress.trim()}
                  onClick={() =>
                    void runAction("connect-wireless", async () => {
                      const res = await source.connectWireless(connectAddress.trim());
                      setConnectAddress("");
                      const latest = await source.read();
                      setValue(latest);
                      sdk.host.notify(`已连接 ${res.serial}`, { tone: "success" });
                    })
                  }
                >
                  连接
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  value={pairAddress}
                  onChange={(e) => setPairAddress(e.target.value)}
                  placeholder="配对地址 IP:端口"
                  className="h-8 min-w-[160px] flex-1 font-mono text-xs"
                />
                <Input
                  type="password"
                  autoComplete="off"
                  inputMode="numeric"
                  maxLength={6}
                  value={pairCode}
                  onChange={(e) => setPairCode(e.target.value)}
                  placeholder="6 位配对码"
                  className="h-8 w-28 font-mono text-xs"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8"
                  disabled={busy || !pairAddress.trim() || !/^\d{6}$/.test(pairCode.trim())}
                  onClick={() =>
                    void runAction("pair-wireless", async () => {
                      try {
                        await source.pairWireless(pairAddress.trim(), pairCode.trim());
                      } finally {
                        setPairCode("");
                      }
                      setPairAddress("");
                      sdk.host.notify("无线调试配对成功，请点击连接", {
                        tone: "success",
                      });
                    })
                  }
                >
                  配对
                </Button>
              </div>
            </div>
          )}

          <div className="divide-y">
            {devices.length === 0 ? (
              <div className="py-5 text-center text-xs text-muted-foreground">
                {installation?.usable
                  ? "请开启手机「USB 调试」后连接数据线，或点击上方「无线连接」。"
                  : "请先完成下方 scrcpy 与 ADB 运行环境配置。"}
              </div>
            ) : (
              devices.map((device: AndroidDevice) => {
                const online = device.state === "device";
                const tone: "ok" | "warn" | "error" | "idle" = online
                  ? "ok"
                  : device.state === "unauthorized"
                    ? "warn"
                    : "error";
                return (
                  <div
                    key={device.serial}
                    className="flex flex-wrap items-center justify-between gap-3 py-3 last:pb-0"
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusDot tone={tone} />
                        <span className="font-medium text-foreground">
                          {device.model || device.serial}
                        </span>
                        <Badge variant="outline" className="text-[11px] font-normal">
                          {device.transport === "tcpip" ? "Wi-Fi" : "USB"}
                        </Badge>
                        {device.androidVersion && (
                          <span className="text-xs text-muted-foreground">
                            Android {device.androidVersion}
                          </span>
                        )}
                        {device.mirroring && (
                          <Badge variant="secondary" className="text-[11px]">
                            {device.mirrorState === "starting"
                              ? "进程已启动，等待画面"
                              : device.mirrorMode === "virtual-display"
                                ? "虚拟屏运行中"
                                : "投屏中"}
                          </Badge>
                        )}
                      </div>
                      <span className="font-mono text-xs break-all text-muted-foreground">
                        {device.serial}
                        {!online && device.issue ? ` · ${device.issue}` : ""}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {online && (
                        <Button
                          type="button"
                          variant={device.isDefault ? "secondary" : "outline"}
                          size="sm"
                          className="h-8"
                          disabled={busy || cfg.defaultSerial === device.serial}
                          onClick={() =>
                            void updateConfig(
                              { defaultSerial: device.serial },
                              `已将 ${device.model || device.serial} 设为默认设备`,
                            )
                          }
                        >
                          {cfg.defaultSerial === device.serial
                            ? "默认设备"
                            : device.isDefault
                              ? "固定为默认"
                              : "设为默认"}
                        </Button>
                      )}

                      {online && device.transport === "usb" && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-8"
                          disabled={busy}
                          onClick={() =>
                            void runAction(`tcpip:${device.serial}`, async () => {
                              const res = await source.enableTcpip(device.serial);
                              const latest = await source.read();
                              setValue(latest);
                              sdk.host.notify(`已开启无线连接 ${res.address}`, {
                                tone: "success",
                              });
                            })
                          }
                        >
                          转无线
                        </Button>
                      )}

                      {device.transport === "tcpip" && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-8"
                          disabled={busy}
                          onClick={() =>
                            void runAction(`disconnect:${device.serial}`, async () => {
                              await source.disconnectWireless(device.serial);
                              const latest = await source.read();
                              setValue(latest);
                            })
                          }
                        >
                          <WifiOff className="size-3.5" />
                          断开
                        </Button>
                      )}

                      {(online || device.mirroring) &&
                        (device.mirroring ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-8"
                            disabled={busy}
                            onClick={() =>
                              void runAction(`stop-mirror:${device.serial}`, async () => {
                                await source.stopMirror(device.serial);
                                const latest = await source.read();
                                setValue(latest);
                              })
                            }
                          >
                            <Square className="size-3.5" />
                            停止投屏
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            className="h-8"
                            disabled={!installation?.canMirror || busy}
                            onClick={() =>
                              void runAction(`start-mirror:${device.serial}`, async () => {
                                await source.startMirror({
                                  serial: device.serial,
                                });
                                const latest = await source.read();
                                setValue(latest);
                              })
                            }
                          >
                            <MonitorPlay className="size-3.5" />
                            投屏
                          </Button>
                        ))}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Card 2 · 投屏偏好 */}
        <section className="rounded-xl border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
            <span className="font-medium text-foreground">投屏分辨率</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {maxSizeOptions.map((opt) => (
                <Button
                  key={opt.value}
                  type="button"
                  variant={cfg.mirrorMaxSize === opt.value ? "secondary" : "outline"}
                  size="sm"
                  className="h-8"
                  disabled={busy}
                  onClick={() => void updateConfig({ mirrorMaxSize: opt.value })}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
          </div>

          <div className="divide-y pt-1">
            <PolicyRow
              id="android-mirror-screen-off"
              title="投屏时关闭手机屏幕（--turn-screen-off）"
              checked={!cfg.readOnly && !cfg.mirrorReadOnly && cfg.mirrorScreenOff}
              disabled={busy || cfg.readOnly || cfg.mirrorReadOnly}
              onCheckedChange={(checked) => void updateConfig({ mirrorScreenOff: checked })}
            />
            <PolicyRow
              id="android-mirror-stay-awake"
              title="投屏期间保持唤醒（--stay-awake）"
              checked={!cfg.readOnly && !cfg.mirrorReadOnly && cfg.mirrorStayAwake}
              disabled={busy || cfg.readOnly || cfg.mirrorReadOnly}
              onCheckedChange={(checked) => void updateConfig({ mirrorStayAwake: checked })}
            />
            <PolicyRow
              id="android-mirror-readonly"
              title="投屏窗口默认只读（--no-control）"
              hint={cfg.readOnly ? "已随全局只读模式强制启用" : undefined}
              checked={cfg.readOnly || cfg.mirrorReadOnly}
              disabled={busy || cfg.readOnly}
              onCheckedChange={(checked) => void updateConfig({ mirrorReadOnly: checked })}
            />
          </div>
        </section>

        {/* Card 3 · 安全边界 */}
        <section className="rounded-xl border bg-card p-4">
          <div className="border-b pb-3 font-medium text-foreground">安全边界</div>
          <div className="divide-y pt-1">
            <PolicyRow
              id="android-readonly"
              title="只读模式"
              hint="Agent 仅允许观察与截图，禁止触控、输入、应用启停与文件写入"
              checked={cfg.readOnly}
              disabled={busy}
              onCheckedChange={(checked) => void updateConfig({ readOnly: checked })}
            />
            <PolicyRow
              id="android-clipboard"
              title="允许访问剪贴板"
              hint="允许 Agent 读写剪贴板及原生投屏自动同步。关闭后仍可在投屏窗口手动操作。"
              checked={cfg.allowClipboard}
              disabled={busy || cfg.readOnly}
              onCheckedChange={(checked) => void updateConfig({ allowClipboard: checked })}
            />
            <PolicyRow
              id="android-app-lifecycle"
              title="允许启动与停止应用"
              checked={cfg.allowAppLifecycle}
              disabled={busy || cfg.readOnly}
              onCheckedChange={(checked) => void updateConfig({ allowAppLifecycle: checked })}
            />
            <PolicyRow
              id="android-apk-install"
              title="允许 Agent 安装 APK"
              checked={cfg.allowApkInstall}
              disabled={busy || cfg.readOnly}
              onCheckedChange={(checked) => void updateConfig({ allowApkInstall: checked })}
            />
            <PolicyRow
              id="android-file-transfer"
              title="允许 Agent 传输文件"
              hint="向设备推送或从设备拉取文件"
              checked={cfg.allowFileTransfer}
              disabled={busy || cfg.readOnly}
              onCheckedChange={(checked) => void updateConfig({ allowFileTransfer: checked })}
            />
          </div>
        </section>

        {/* Card 4 · scrcpy 与 ADB 运行环境 */}
        <section className="rounded-xl border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
            <div className="flex min-w-0 items-center gap-2">
              <StatusDot tone={envTone} />
              <span className="font-medium text-foreground">{envSummary}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8"
                disabled={busy}
                onClick={() =>
                  void runAction("probe-env", async () => {
                    const latest = await source.read();
                    setValue(latest);
                  })
                }
              >
                <RefreshCw
                  className={`size-3.5 ${pending === "probe-env" ? "animate-spin" : ""}`}
                />
                重新检测
              </Button>
              {(installation?.state === "not-installed" ||
                (installation && !installation.scrcpyPath)) && (
                <Button
                  type="button"
                  size="sm"
                  className="h-8"
                  disabled={busy || !installation?.packageManager}
                  onClick={() => void runManage("install")}
                >
                  <Download className="size-3.5" />
                  安装
                </Button>
              )}
              {!cfg.scrcpyPath &&
                installation?.scrcpyPath &&
                installation.packageManager &&
                installation.source !== "custom" && (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8"
                      disabled={busy}
                      onClick={() => void runManage("upgrade")}
                    >
                      升级
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      className="h-8"
                      disabled={busy}
                      onClick={() => void runManage("uninstall")}
                    >
                      卸载
                    </Button>
                  </>
                )}
            </div>
          </div>

          <div className="flex flex-col gap-2.5 pt-3 text-xs">
            <div className="grid gap-1 sm:grid-cols-[72px_minmax(0,1fr)] sm:items-center">
              <span className="text-muted-foreground">发现来源</span>
              <span className="text-foreground">
                {sourceLabel(installation?.source ?? null)}
                {installation?.packageManager
                  ? `（可用包管理器：${installation.packageManager}）`
                  : ""}
              </span>
            </div>
            <div className="grid gap-1 sm:grid-cols-[72px_minmax(0,1fr)] sm:items-start">
              <span className="text-muted-foreground">scrcpy</span>
              <span className="font-mono break-all text-foreground">
                {installation?.scrcpyPath || "未检测到"}
              </span>
            </div>
            <div className="grid gap-1 sm:grid-cols-[72px_minmax(0,1fr)] sm:items-start">
              <span className="text-muted-foreground">adb</span>
              <span className="font-mono break-all text-foreground">
                {installation?.adbPath || "未检测到"}
              </span>
            </div>
            <div className="wrap-anywhere">
              ADB 观察 {installation?.usable ? "可用" : "不可用"} · 原生投屏{" "}
              {installation?.canMirror ? "可用" : "不可用"} · 轻量控制{" "}
              {installation?.canControl
                ? "协议匹配"
                : installation?.usable
                  ? "仅部分 ADB 操作可用"
                  : "不可用"}
            </div>
            <div className="grid gap-1 pt-1 sm:grid-cols-[72px_minmax(0,1fr)] sm:items-center">
              <span className="text-muted-foreground">自定义目录</span>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  value={customPathDraft}
                  disabled={savingConfig}
                  onChange={(e) => {
                    pathDirty.current = e.target.value !== configState.config.scrcpyPath;
                    setCustomPathDraft(e.target.value);
                  }}
                  placeholder="留空则自动从系统 PATH 检测，例如 H:\工具\scrcpy-win64-v3.1"
                  className="h-8 min-w-[200px] flex-1 font-mono text-xs"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8"
                  disabled={busy}
                  onClick={() =>
                    void updateConfig(
                      { scrcpyPath: customPathDraft.trim() },
                      "已保存 scrcpy 路径并刷新检测",
                    )
                  }
                >
                  保存
                </Button>
              </div>
            </div>
            {(() => {
              const cmd = manualInstallCommand(installation?.packageManager ?? null);
              if (
                !cmd ||
                (installation?.state !== "not-installed" && operation?.state !== "failed")
              ) {
                return null;
              }
              return (
                <div className="grid gap-1 pt-1 sm:grid-cols-[72px_minmax(0,1fr)] sm:items-start">
                  <span className="text-muted-foreground sm:pt-1.5">终端安装</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="min-w-0 flex-1 rounded-md bg-muted/60 px-2.5 py-1.5 font-mono text-[11px] break-all text-foreground">
                      {cmd}
                    </code>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 shrink-0"
                      onClick={() => {
                        void navigator.clipboard
                          ?.writeText(cmd)
                          .then(() => sdk.host.notify("已复制终端安装命令", { tone: "success" }))
                          .catch(() =>
                            sdk.host.notify("复制失败，请手动选中命令复制", {
                              tone: "error",
                            }),
                          );
                      }}
                    >
                      <Copy className="size-3.5" />
                      复制
                    </Button>
                  </div>
                </div>
              );
            })()}
          </div>
        </section>

        {operation && (
          <section className="rounded-xl border bg-card p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <StatusDot
                  tone={
                    operation.state === "running"
                      ? "warn"
                      : operation.state === "succeeded"
                        ? "ok"
                        : operation.state === "cancelled"
                          ? "idle"
                          : "error"
                  }
                />
                <span className="font-medium text-foreground">{operation.phase}</span>
              </div>
              <div className="flex items-center gap-2">
                {operation.state === "running" ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 px-2.5 text-xs"
                    disabled={pending === "cancel-manage"}
                    onClick={() => void runCancelManage()}
                  >
                    {pending === "cancel-manage" ? "正在取消..." : "取消"}
                  </Button>
                ) : (
                  <span className="text-muted-foreground">
                    {operation.endedAt ? new Date(operation.endedAt).toLocaleTimeString() : ""}
                  </span>
                )}
              </div>
            </div>
            {(operation.state === "running" || (operation.logs && operation.logs.length > 0)) && (
              <pre
                ref={logBoxRef}
                className="mt-2.5 max-h-56 overflow-y-auto rounded-lg bg-muted/50 px-3 py-2 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap text-foreground/90"
              >
                {operation.logs && operation.logs.length > 0
                  ? operation.logs.join("\n")
                  : "等待包管理器输出..."}
              </pre>
            )}
            {operation.error && (
              <p className="mt-2 break-words text-destructive">{operation.error}</p>
            )}
          </section>
        )}
      </div>
    );
  }

  const plugin: PluginWebModule = {
    apiVersion: 1,
    id,
    ownsConfiguration: true,
    pages: [{ id: "android", component: () => <Page /> }],
  };

  return plugin;
}
