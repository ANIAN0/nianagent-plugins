import { resolveLocalFilePath } from "@moon/plugin-app-kit/tools.mjs";
import { randomUUID, randomInt } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { createAdbClient, wirelessAddress } from "./adb.mjs";
import { androidControlOperations } from "./contract.mjs";
import { createScrcpyControlPool } from "./scrcpy-control.mjs";
import { softwareService } from "./software.mjs";
import {
  actInputSchema,
  formatScreenshotToolResult,
  formatTextToolResult,
  observeInputSchema,
  summarizeAndroidControl,
  validatePackage,
  validateAndroidPolicy,
} from "./tool-result.mjs";

const MAX_OPERATION_LOGS = 80;
const SPINNER_ONLY_RE = /^[\s\\|/\-⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]+$/;

function appendOperationLogs(logs, chunkText) {
  const cleaned = stripVTControlCharacters(String(chunkText || ""));
  if (!cleaned) return false;
  const next = logs.slice();
  let changed = false;
  const segments = cleaned.split("\n");
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const hasCR = seg.includes("\r");
    const parts = seg.split("\r").map((p) => p.trimEnd());
    const text = parts.reduceRight((acc, cur) => acc || (cur.trim() ? cur : ""), "") || "";
    const trimmed = text.trim();
    if (!trimmed || SPINNER_ONLY_RE.test(trimmed)) continue;
    const isProgress =
      hasCR ||
      /[█▓▒░■]/.test(trimmed) ||
      /\b\d+(?:\.\d+)?\s*(?:KB|MB|GB|B)\s*\/\s*\d+/i.test(trimmed);
    if (
      isProgress &&
      next.length > 0 &&
      (/[█▓▒░■]/.test(next[next.length - 1]) ||
        /\b\d+(?:\.\d+)?\s*(?:KB|MB|GB|B)\s*\/\s*\d+/i.test(next[next.length - 1]))
    ) {
      if (next[next.length - 1] !== trimmed) {
        next[next.length - 1] = trimmed;
        changed = true;
      }
    } else if (next[next.length - 1] !== trimmed) {
      next.push(trimmed);
      changed = true;
    }
  }
  if (!changed) return null;
  return next.slice(-MAX_OPERATION_LOGS);
}

function normalizeConfig(raw = {}) {
  const maxSize = Number(raw.mirrorMaxSize);
  return {
    scrcpyPath: typeof raw.scrcpyPath === "string" ? raw.scrcpyPath.trim() : "",
    defaultSerial: typeof raw.defaultSerial === "string" ? raw.defaultSerial.trim() : "",
    readOnly: Boolean(raw.readOnly),
    allowClipboard: Boolean(raw.allowClipboard),
    allowAppLifecycle: raw.allowAppLifecycle === undefined ? true : Boolean(raw.allowAppLifecycle),
    allowApkInstall: Boolean(raw.allowApkInstall),
    allowFileTransfer: Boolean(raw.allowFileTransfer),
    mirrorMaxSize: Number.isFinite(maxSize) && maxSize >= 0 ? maxSize : 1080,
    mirrorScreenOff: Boolean(raw.mirrorScreenOff),
    mirrorStayAwake: raw.mirrorStayAwake === undefined ? true : Boolean(raw.mirrorStayAwake),
    mirrorReadOnly: Boolean(raw.mirrorReadOnly),
  };
}

export async function activate(host) {
  const runChildProcess = (binary, args, options = {}) =>
    host.processes.exec({
      binary,
      args,
      ...options,
      encoding: options.binaryOutput ? "buffer" : "utf8",
    });
  let closed = false;
  let frozen = false;
  let management = null;
  let managementAbort = null;
  let job = null;
  let config = normalizeConfig(host.configuration);
  const lifecycle = new AbortController();
  const mirrorProcesses = new Map();
  const snapshots = new Map(),
    transports = new Map(),
    queues = new Map(),
    mirrorErrors = new Map();
  const enqueue = (serial, signal, action) => {
    const previous = queues.get(serial) ?? Promise.resolve();
    const work = previous.then(async () => {
      ensureAvailable();
      if (management) throw new Error("软件管理中，请稍后再操作设备。");
      signal?.throwIfAborted();
      return action();
    });
    const tail = work
      .catch(() => {})
      .finally(() => {
        if (queues.get(serial) === tail) queues.delete(serial);
      });
    queues.set(serial, tail);
    if (!signal) return work;
    signal.throwIfAborted();
    // A queued call may stop waiting immediately. Active actions finish their release handlers.
    let waiting = true;
    void previous.then(() => {
      waiting = false;
    });
    return new Promise((resolve, reject) => {
      const abort = () => {
        if (waiting) reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
  };
  let lastInstallation = null;

  const ensureAvailable = () => {
    if (closed) throw new Error("安卓控制插件已停用。");
    if (frozen) throw new Error("Moon 正在维护，安卓控制暂不接受新请求。");
  };

  const run = (binary, args, options = {}) => {
    if (closed) throw new Error("安卓控制插件已停用。");
    const signal = options.signal
      ? AbortSignal.any([options.signal, lifecycle.signal])
      : lifecycle.signal;
    return runChildProcess(binary, args, {
      cwd: options.cwd || host.directory,
      env: process.env,
      signal,
      timeoutMs: options.timeoutMs ?? 20000,
      label: options.label,
      binaryOutput: false,
      onOutput: options.onOutput,
    });
  };

  const runBinary = (binary, args, options = {}) => {
    if (closed) throw new Error("安卓控制插件已停用。");
    const signal = options.signal
      ? AbortSignal.any([options.signal, lifecycle.signal])
      : lifecycle.signal;
    return runChildProcess(binary, args, {
      cwd: options.cwd || host.directory,
      env: process.env,
      signal,
      timeoutMs: options.timeoutMs ?? 20000,
      label: options.label,
      binaryOutput: true,
    });
  };

  const software = softwareService(run);

  const getInstallation = async (_signal, force = false) => {
    _signal?.throwIfAborted();
    const info = await software.read({ customPath: config.scrcpyPath, force }, lifecycle.signal);
    _signal?.throwIfAborted();
    lastInstallation = info;
    return info;
  };

  // A cancelled RPC cannot start another host command. Retry only the exact
  // owned resource cleanup in a fresh lifecycle callback, never a user action.
  const cleanupPending = new Set();
  const cleanup = async (task) => {
    try {
      await task();
      cleanupPending.delete(task);
    } catch {
      cleanupPending.add(task);
      console.warn("安卓临时资源待清理。");
    }
  };
  const retryCleanup = () => Promise.all([...cleanupPending].map(cleanup));
  const cleanDeviceFile = async (serial, argument) => {
    const binary = lastInstallation?.adbPath;
    if (!binary) return;
    await cleanup(async () => {
      const res = await runChildProcess(binary, ["-s", serial, "shell", "rm -f " + argument], {
        timeoutMs: 2500,
        label: "清理安卓临时文件",
        onQuiesce: "keep",
      });
      if (res.code !== 0) throw new Error("安卓设备暂不可用。");
    });
  };
  const adb = createAdbClient({
    cleanDeviceFile,
    run,
    runBinary,
    getAdbPath: () => lastInstallation?.adbPath || null,
  });

  const controlPool = createScrcpyControlPool({
    cleanup,
    processes: host.processes,
    adb,
    getInstallation,
    // Owned ADB resources must remain removable after the plugin stops
    // accepting requests and its request lifecycle has been aborted.
    runAdb: (binary, args, options) =>
      runChildProcess(binary, args, { ...options, label: "scrcpy ADB" }),
  });

  const attachMirrorAndDefault = (devices) => {
    const online = devices.filter((d) => d.state === "device");
    const selected = config.defaultSerial || (online.length === 1 ? online[0].serial : "");
    for (const [serial, id] of transports) {
      if (!online.some((d) => d.serial === serial && d.transportId === id)) {
        transports.delete(serial);
        snapshots.delete(serial);
        void controlPool.closeConnection(serial);
        void stopMirror(serial).catch(() => console.warn("失联设备投屏关闭未确认"));
      }
    }
    return devices.map(({ transportId, ...d }) => {
      if (d.state === "device") transports.set(d.serial, transportId);
      const proc = mirrorProcesses.get(d.serial);
      return {
        ...d,
        isDefault: d.state === "device" && selected === d.serial,
        mirrorState: proc?.state ?? (mirrorErrors.has(d.serial) ? "failed" : "closed"),
        mirrorMode: proc?.mode ?? null,
        mirroring: !!proc,
        mirrorPid: proc?.child.pid ?? null,
        issue: d.issue || mirrorErrors.get(d.serial) || "",
      };
    });
  };

  const listEnrichedDevices = async (signal) => {
    const info = await getInstallation(signal);
    if (!info.usable) return [];
    const raw = await adb.listDevices(signal);
    return attachMirrorAndDefault(raw);
  };

  const resolveTargetSerial = async (requestedSerial, signal) => {
    await getInstallation(signal);
    const devices = attachMirrorAndDefault(await adb.listDevices(signal));
    signal?.throwIfAborted();
    const online = devices.filter((d) => d.state === "device");
    if (requestedSerial) {
      const found = devices.find((d) => d.serial === requestedSerial);
      if (!found) throw new Error(`未找到设备：${requestedSerial}`);
      if (found.state !== "device") {
        throw new Error(found.issue || `设备 ${requestedSerial} 当前不可用（${found.state}）。`);
      }
      return found.serial;
    }
    if (config.defaultSerial) {
      const def = online.find((d) => d.serial === config.defaultSerial);
      if (def) return def.serial;
      throw new Error("默认设备已离线，请重新连接或明确选择目标设备。");
    }
    if (online.length === 1) return online[0].serial;
    if (online.length === 0) {
      const unauth = devices.find((d) => d.state === "unauthorized");
      if (unauth) {
        throw new Error(unauth.issue || "设备未授权 USB 调试，请在手机上确认授权。");
      }
      throw new Error("当前没有可用的在线安卓设备，请连接设备或检查 USB 调试。");
    }
    throw new Error(
      `当前连接了 ${online.length} 台设备，请在安卓控制插件页点击「设为默认」或在参数中指定 serial。`,
    );
  };

  const readStatus = async (signal, force = false) => {
    const installation = await getInstallation(signal, force);
    let devices = [];
    let issue = installation.issue || "";
    if (installation.usable) {
      try {
        devices = attachMirrorAndDefault(await adb.listDevices(signal));
      } catch (error) {
        issue = error instanceof Error ? error.message : String(error);
      }
    }
    return {
      installation,
      devices,
      defaultSerial: config.defaultSerial,
      operation: job,
      issue,
    };
  };

  const emitStatus = async () => {
    try {
      const value = await readStatus(lifecycle.signal);
      host.emit?.("status-changed", value);
    } catch {
      /* ignore */
    }
  };

  const startManagement = async (action) => {
    ensureAvailable();
    if (management) {
      if (job?.action !== action) throw new Error("已有软件管理任务正在执行。");
      return { operation: job };
    }
    if (queues.size || mirrorProcesses.size) throw new Error("请等待设备操作结束并先关闭投屏。");
    const before = lastInstallation;
    const controller = new AbortController();
    managementAbort = controller;
    job = {
      id: randomUUID(),
      action,
      state: "running",
      phase:
        action === "install"
          ? "正在通过系统包管理器安装 scrcpy..."
          : action === "upgrade"
            ? "正在升级 scrcpy..."
            : "正在卸载 scrcpy...",
      startedAt: new Date().toISOString(),
      endedAt: null,
      beforeVersion: before?.scrcpyVersion ?? null,
      targetVersion: null,
      error: "",
      logs: [],
    };
    host.emit?.("operation-changed", { operation: job });

    let emitTimer = null;
    const scheduleLogEmit = () => {
      if (emitTimer) return;
      emitTimer = setTimeout(() => {
        emitTimer = null;
        if (job) host.emit?.("operation-changed", { operation: job });
      }, 200);
    };

    const releaseManagement = host.keepAlive();
    management = (async () => {
      try {
        await Promise.all([controlPool.closeIdle(), retryCleanup()]);
        controller.signal.throwIfAborted();
        const nextInfo = await software.manage(action, {
          customPath: config.scrcpyPath,
          signal: controller.signal,
          onOutput: (chunk) => {
            if (!job) return;
            const updated = appendOperationLogs(job.logs || [], chunk);
            if (updated) {
              job = { ...job, logs: updated };
              scheduleLogEmit();
            }
          },
        });
        lastInstallation = nextInfo;
        job = {
          ...job,
          state: "succeeded",
          phase:
            action === "uninstall" ? "已卸载" : `已完成（${nextInfo.scrcpyVersion || "已就绪"}）`,
          endedAt: new Date().toISOString(),
          targetVersion: nextInfo.scrcpyVersion ?? null,
          error: "",
        };
      } catch (error) {
        if (controller.signal.aborted) {
          job = {
            ...job,
            state: "cancelled",
            phase: "已取消",
            endedAt: new Date().toISOString(),
            error: "",
          };
        } else {
          job = {
            ...job,
            state: "failed",
            phase: "操作未完成",
            endedAt: new Date().toISOString(),
            error: error instanceof Error ? error.message : String(error),
          };
        }
      } finally {
        if (emitTimer) {
          clearTimeout(emitTimer);
          emitTimer = null;
        }
        management = null;
        releaseManagement();
        if (managementAbort === controller) {
          managementAbort = null;
        }
        host.emit?.("operation-changed", { operation: job });
        await emitStatus();
      }
    })();

    return { operation: job };
  };

  const cancelManagement = () => {
    if (!management || !managementAbort || !job || job.state !== "running") {
      return { cancelled: false, operation: job };
    }
    job = {
      ...job,
      phase: "正在取消...",
      logs: appendOperationLogs(job.logs || [], "用户请求取消，正在终止进程...") || job.logs || [],
    };
    host.emit?.("operation-changed", { operation: job });
    managementAbort.abort(new Error("用户已取消操作。"));
    return { cancelled: true, operation: job };
  };

  const startMirror = async (input = {}, signal) => {
    const info = await getInstallation(signal);
    if (!info.canMirror || !info.scrcpyPath) {
      throw new Error("未检测到可用的 scrcpy，无法拉起原生投屏窗口。");
    }
    const serial = await resolveTargetSerial(input.serial, signal);
    const mode = input.virtualDisplay ? "virtual-display" : "mirror";
    const readOnly = config.readOnly || config.mirrorReadOnly;
    if (input.startApp) {
      validatePackage(input.startApp);
      if (readOnly || !config.allowAppLifecycle) throw new Error("当前策略禁止投屏时启动应用。");
    }
    if (
      input.virtualDisplay &&
      !/^[1-9]\d{1,4}x[1-9]\d{1,4}(?:\/[1-9]\d{1,3})?$/.test(input.virtualDisplay)
    )
      throw new Error("虚拟屏规格应为宽x高或宽x高/DPI。");
    const args = ["-s", serial, "--window-title", "Moon · " + serial];
    if (config.mirrorMaxSize > 0) args.push("--max-size", String(config.mirrorMaxSize));
    if (readOnly) args.push("--no-control");
    else {
      if (config.mirrorScreenOff) args.push("--turn-screen-off");
      if (config.mirrorStayAwake) args.push("--stay-awake");
      if (!config.allowClipboard) args.push("--no-clipboard-autosync");
    }
    if (input.virtualDisplay) args.push("--new-display=" + input.virtualDisplay);
    if (input.startApp) args.push("--start-app=" + input.startApp);
    const key = JSON.stringify(args);
    const summary = (p) => ({ serial, pid: p.child.pid ?? 0, mode: p.mode, state: p.state });
    const existing = mirrorProcesses.get(serial);
    if (existing) {
      if (existing.key !== key)
        throw new Error("已有投屏（" + existing.mode + "），请先关闭再切换参数。");
      return summary(existing);
    }
    signal?.throwIfAborted();
    const child = await host.processes.supervise({
      name: "mirror-" + randomUUID(),
      binary: info.scrcpyPath,
      args,
      cwd: host.directory,
      env: { ADB: info.adbPath, ...(info.serverPath && { SCRCPY_SERVER_PATH: info.serverPath }) },
      onQuiesce: "keep",
    });
    if (closed || frozen || signal?.aborted) {
      await child.stop();
      throw new Error("投屏启动已取消。");
    }
    const proc = { child, mode, key, state: "starting", stopping: false };
    mirrorErrors.delete(serial);
    mirrorProcesses.set(serial, proc);
    const emit = () => host.emit?.("mirror-changed", { ...summary(proc), mirroring: true });
    let output = "";
    const collect = (chunk) => {
      output = (output + chunk.toString("utf8")).slice(-2048);
      if (
        proc.state === "starting" &&
        /Texture:\s*\d+x\d+|Initial texture:\s*\d+x\d+/i.test(output)
      ) {
        proc.state = "running";
        emit();
      }
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    emit();
    child.done.then(({ code }) => {
      if (mirrorProcesses.get(serial) !== proc) return;
      mirrorProcesses.delete(serial);
      const error =
        !proc.stopping && (code !== 0 || proc.state === "starting")
          ? output.trim() || "投屏窗口已提前退出，请检查设备连接。"
          : "";
      if (error) mirrorErrors.set(serial, error);
      host.emit?.("mirror-changed", { serial, mirroring: false, pid: null, code, error });
    });
    if (child.state !== "running") throw new Error("投屏进程启动失败。");
    return summary(proc);
  };

  const stopMirror = async (serial) => {
    const proc = mirrorProcesses.get(serial);
    if (proc) {
      proc.stopping = true;
      try {
        await proc.child.stop();
        await proc.child.done;
      } catch (error) {
        proc.stopping = false;
        throw error;
      }
    }
    return { ok: true };
  };

  const snapshotOwner = (context) =>
    JSON.stringify(context.source === "mcp"
      ? ["mcp", context.actorId, context.credentialId]
      : ["chat", context.profileId, context.sessionId]);

  const resolveCoords = (serial, input, context, snapshot) => {
    if (input.ref) {
      if (
        !snapshot ||
        snapshot.session !== snapshotOwner(context) ||
        snapshot.transport !== transports.get(serial) ||
        Date.now() - snapshot.at > 5 * 60 * 1000
      )
        throw new Error("控件引用已过期或不属于此会话，请重新观察。");
      const hit = snapshot.refs.get(String(input.ref).trim());
      if (!hit) {
        throw new Error(
          `未找到控件引用 ${input.ref}，请先调用 android_observe({ action: "ui-tree" }) 刷新控件树。`,
        );
      }
      if (!hit.enabled) throw new Error("控件不可用，请重新观察。");
      return { x: hit.center[0], y: hit.center[1] };
    }
    if (typeof input.x === "number" && typeof input.y === "number") {
      return { x: input.x, y: input.y };
    }
    throw new Error("请提供有效的控件引用 ref（如 @e3）或像素坐标 x, y。");
  };

  const executeObserve = async (input, context, signal) => {
    ensureAvailable();
    const { action } = validateAndroidPolicy({ mode: "observe", input, config });

    if (action === "list-devices") {
      const devices = await listEnrichedDevices(signal);
      return formatTextToolResult(
        { devices, defaultSerial: config.defaultSerial },
        { action, count: devices.length },
      );
    }

    const serial = await resolveTargetSerial(input.serial, signal);
    const transport = transports.get(serial);
    return enqueue(serial, signal, async () => {
      if (transport !== transports.get(serial)) throw new Error("设备连接已变化，请重新选择。");
      if (action === "device-info") {
        const info = await adb.getDeviceInfo(serial, signal);
        return formatTextToolResult(info, { action, serial });
      }

      if (action === "screenshot") {
        const buffer = await adb.screenshot(serial, signal);
        const info = await adb.screenshotSize(serial, signal, buffer);
        const rotation = await adb.getScreenSize(serial, signal, buffer).catch(() => null);
        signal?.throwIfAborted();
        info.rotation =
          rotation?.width === info.width && rotation?.height === info.height
            ? rotation.rotation
            : null;
        return formatScreenshotToolResult(buffer, {
          serial,
          width: info.width,
          height: info.height,
          rotation: info.rotation,
        });
      }

      if (action === "ui-tree") {
        const options = {
          includeNonInteractive: input.includeNonInteractive,
          offset: input.offset,
          limit: input.limit,
          base: randomInt(1, 2 ** 42),
        };
        snapshots.delete(serial);
        const tree = await adb.dumpUiTree(serial, options, signal);
        snapshots.set(serial, {
          session: snapshotOwner(context),
          transport: transports.get(serial),
          at: Date.now(),
          options,
          refs: tree.refs,
        });
        return formatTextToolResult(
          {
            serial,
            total: tree.total,
            nodes: tree.nodes,
            count: tree.nodes.length,
            nextOffset: tree.nextOffset,
          },
          { action, serial, total: tree.total },
        );
      }

      if (action === "list-apps") {
        const all = await adb.listApps(
          serial,
          {
            includeSystem: input.includeSystem,
            query: input.query,
          },
          signal,
        );
        const offset = input.offset ?? 0;
        const packages = all.slice(offset, offset + (input.limit ?? 150));
        return formatTextToolResult(
          {
            serial,
            count: packages.length,
            packages,
            total: all.length,
            nextOffset: offset + packages.length < all.length ? offset + packages.length : null,
          },
          { action, serial, count: packages.length },
        );
      }

      throw new Error(`未实现的观察动作：${action}`);
    });
  };

  function point(x, y, screen) {
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      x < 0 ||
      y < 0 ||
      Math.round(x) >= screen.width ||
      Math.round(y) >= screen.height
    )
      throw new Error("坐标超出当前屏幕，请重新观察。");
  }

  const executeAct = async (input, context, signal) => {
    ensureAvailable();
    const { action } = validateAndroidPolicy({ mode: "act", input, config });
    const serial =
      action === "close-mirror" && input.serial
        ? input.serial
        : await resolveTargetSerial(input.serial, signal);
    const transport = transports.get(serial);
    return enqueue(serial, signal, async () => {
      if (action !== "close-mirror") {
        await resolveTargetSerial(serial, signal);
        if (transport !== transports.get(serial)) throw new Error("设备已重新连接，请重新观察。");
      }
      const snapshot = snapshots.get(serial);
      snapshots.delete(serial);
      if (action === "open-mirror") {
        const res = await startMirror(
          {
            serial,
            virtualDisplay: input.virtualDisplay,
            startApp: input.packageName,
          },
          signal,
        );
        return formatTextToolResult(
          { ok: true, ...res, ready: res.state === "running" },
          { action, serial, transport: "scrcpy-window" },
        );
      }

      if (action === "close-mirror") {
        await stopMirror(serial);
        return formatTextToolResult({ ok: true, serial }, { action, serial });
      }

      if (action === "tap") {
        const coords = resolveCoords(serial, input, context, snapshot);
        const screen = await adb.getScreenSize(serial, signal);
        point(coords.x, coords.y, screen);
        const res = await controlPool.tap(serial, coords.x, coords.y, screen, signal);
        return formatTextToolResult(
          { ok: true, action, serial, x: coords.x, y: coords.y, ...res },
          { action, serial, transport: res.transport },
        );
      }

      if (action === "long-press") {
        const coords = resolveCoords(serial, input, context, snapshot);
        const screen = await adb.getScreenSize(serial, signal);
        point(coords.x, coords.y, screen);
        const res = await controlPool.longPress(
          serial,
          coords.x,
          coords.y,
          input.durationMs,
          screen,
          signal,
        );
        return formatTextToolResult(
          { ok: true, action, serial, x: coords.x, y: coords.y, ...res },
          { action, serial, transport: res.transport },
        );
      }

      if (action === "swipe") {
        if (
          typeof input.x !== "number" ||
          typeof input.y !== "number" ||
          typeof input.x2 !== "number" ||
          typeof input.y2 !== "number"
        ) {
          throw new Error("swipe 需要提供起点 (x, y) 与终点 (x2, y2) 坐标。");
        }
        const screen = await adb.getScreenSize(serial, signal);
        point(input.x, input.y, screen);
        point(input.x2, input.y2, screen);
        const res = await controlPool.swipe(
          serial,
          input.x,
          input.y,
          input.x2,
          input.y2,
          input.durationMs,
          screen,
          signal,
        );
        return formatTextToolResult(
          { ok: true, action, serial, ...res },
          { action, serial, transport: res.transport },
        );
      }

      if (action === "scroll") {
        const screen = await adb.getScreenSize(serial, signal);
        const cx = typeof input.x === "number" ? input.x : Math.round(screen.width / 2);
        const cy = typeof input.y === "number" ? input.y : Math.round(screen.height / 2);
        const dir = input.direction || "down";
        const amt = Math.max(1, Math.min(16, Number(input.amount) || 4));
        const hScroll = dir === "left" ? amt : dir === "right" ? -amt : 0;
        const vScroll = dir === "up" ? amt : dir === "down" ? -amt : 0;
        point(cx, cy, screen);
        const res = await controlPool.scroll(serial, cx, cy, hScroll, vScroll, screen, signal);
        return formatTextToolResult(
          { ok: true, action, serial, direction: dir, ...res },
          { action, serial, transport: res.transport },
        );
      }

      if (action === "input-text") {
        if (typeof input.text !== "string" || !input.text.length) {
          throw new Error("input-text 需要提供非空的 text 参数。");
        }
        const res = await controlPool.injectText(serial, input.text, signal);
        return formatTextToolResult(
          { ok: true, action, serial, length: input.text.length, ...res },
          { action, serial, transport: res.transport },
        );
      }

      if (action === "key") {
        if (!input.key) throw new Error("key 动作需要提供按键名。");
        const res =
          input.key === "back"
            ? await controlPool.backOrScreenOn(serial, signal)
            : await controlPool.key(serial, input.key, signal);
        return formatTextToolResult(
          { ok: true, action, serial, key: input.key, ...res },
          { action, serial, transport: res.transport },
        );
      }

      if (action === "wake" || action === "sleep") {
        const res = await controlPool.setDisplayPower(serial, action === "wake", signal);
        return formatTextToolResult(
          { ok: true, action, serial, ...res },
          { action, serial, transport: res.transport },
        );
      }

      if (action === "expand-notifications") {
        const res = await controlPool.expandNotifications(serial, signal);
        return formatTextToolResult(
          { ok: true, action, serial, ...res },
          { action, serial, transport: res.transport },
        );
      }

      if (action === "collapse-panels") {
        const res = await controlPool.collapsePanels(serial, signal);
        return formatTextToolResult(
          { ok: true, action, serial, ...res },
          { action, serial, transport: res.transport },
        );
      }

      if (action === "rotate") {
        const res = await controlPool.rotate(serial, signal);
        return formatTextToolResult(
          { ok: true, action, serial, ...res },
          { action, serial, transport: res.transport },
        );
      }

      if (action === "launch-app") {
        if (!input.packageName) throw new Error("launch-app 需要提供 packageName。");
        const res = await controlPool.startApp(serial, input.packageName, signal);
        return formatTextToolResult(
          { ok: true, action, serial, packageName: input.packageName, ...res },
          { action, serial, transport: res.transport },
        );
      }

      if (action === "stop-app") {
        if (!input.packageName) throw new Error("stop-app 需要提供 packageName。");
        await adb.stopApp(serial, input.packageName, signal);
        return formatTextToolResult(
          {
            ok: true,
            action,
            serial,
            packageName: input.packageName,
            transport: "adb",
          },
          { action, serial, transport: "adb" },
        );
      }

      if (action === "clipboard-get") {
        const res = await controlPool.getClipboard(serial, signal);
        return formatTextToolResult(
          { ok: true, action, serial, text: res.text, transport: res.transport },
          { action, serial, transport: res.transport },
        );
      }

      if (action === "clipboard-set") {
        if (typeof input.text !== "string") {
          throw new Error("clipboard-set 需要提供 text 参数。");
        }
        const res = await controlPool.setClipboard(
          serial,
          input.text,
          Boolean(input.paste),
          signal,
        );
        return formatTextToolResult(
          {
            ok: true,
            action,
            serial,
            length: input.text.length,
            transport: res.transport,
          },
          { action, serial, transport: res.transport },
        );
      }

      if (action === "install-apk") {
        if (!input.localPath) throw new Error("install-apk 需要提供 localPath。");
        const out = await adb.installApk(
          serial,
          resolveLocalFilePath(input.localPath, context),
          signal,
        );
        return formatTextToolResult(
          { ok: true, action, serial, output: out, transport: "adb" },
          { action, serial, transport: "adb" },
        );
      }

      if (action === "push-file") {
        if (!input.localPath || !input.remotePath) {
          throw new Error("push-file 需要提供 localPath 与 remotePath。");
        }
        await adb.pushFile(
          serial,
          resolveLocalFilePath(input.localPath, context),
          input.remotePath,
          signal,
          input.override,
        );
        return formatTextToolResult(
          {
            ok: true,
            action,
            serial,
            remotePath: input.remotePath,
            transport: "adb",
          },
          { action, serial, transport: "adb" },
        );
      }

      if (action === "pull-file") {
        if (!input.remotePath || !input.localPath) {
          throw new Error("pull-file 需要提供 remotePath 与 localPath。");
        }
        const localPath = resolveLocalFilePath(input.localPath, context);
        await adb.pullFile(serial, input.remotePath, localPath, signal, input.override);
        return formatTextToolResult(
          {
            ok: true,
            action,
            serial,
            localPath,
            transport: "adb",
          },
          { action, serial, transport: "adb" },
        );
      }

      throw new Error(`未实现的控制动作：${action}`);
    });
  };

  return {
    operations: Object.fromEntries(
      Object.entries(androidControlOperations).map(([name, meta]) => [
        name,
        {
          ...meta,
          execute: async (input = {}, _context = {}, signal) => {
            ensureAvailable();
            if (name === "status") {
              return { value: await readStatus(signal) };
            }
            if (name === "install" || name === "upgrade" || name === "uninstall") {
              return { value: await startManagement(name) };
            }
            if (name === "cancel-manage") {
              return { value: cancelManagement() };
            }
            if (name === "refresh-devices") {
              const devices = await listEnrichedDevices(signal);
              host.emit?.("devices-changed", { devices });
              return { value: { devices } };
            }
            if (
              ["connect-wireless", "pair-wireless", "enable-tcpip", "disconnect-wireless"].includes(
                name,
              )
            )
              await getInstallation(signal);
            if (name === "connect-wireless") {
              const res = await enqueue(wirelessAddress(input.address), signal, () =>
                adb.connectWireless(input.address, signal),
              );
              const devices = await listEnrichedDevices(signal);
              host.emit?.("devices-changed", { devices });
              return { value: res };
            }
            if (name === "pair-wireless") {
              return {
                value: await enqueue(wirelessAddress(input.address, true), signal, () =>
                  adb.pairWireless(input.address, input.pairingCode, signal),
                ),
              };
            }
            if (name === "enable-tcpip") {
              const res = await enqueue(input.serial, signal, async () => {
                const usb = (await adb.listDevices(signal)).find(
                  (d) => d.serial === input.serial && d.transport === "usb" && d.state === "device",
                );
                if (!usb) throw new Error("请指定已授权的 USB 设备。");
                snapshots.delete(input.serial);
                await Promise.all([
                  stopMirror(input.serial),
                  controlPool.closeConnection(input.serial),
                ]);
                return adb.enableTcpip(input.serial, input.port ?? 5555, signal);
              });
              const devices = await listEnrichedDevices(signal);
              host.emit?.("devices-changed", { devices });
              return { value: res };
            }
            if (name === "disconnect-wireless") {
              const res = await enqueue(input.serial, signal, async () => {
                const target = (await adb.listDevices(signal)).find(
                  (d) => d.serial === input.serial && d.transport === "tcpip",
                );
                if (!target) throw new Error("目标无线设备不存在，请刷新。");
                snapshots.delete(input.serial);
                await Promise.all([
                  stopMirror(input.serial),
                  controlPool.closeConnection(input.serial),
                ]);
                return adb.disconnectWireless(input.serial, signal);
              });
              const devices = await listEnrichedDevices(signal);
              host.emit?.("devices-changed", { devices });
              return { value: res };
            }
            if (name === "start-mirror") {
              const serial = await resolveTargetSerial(input.serial, signal);
              return {
                value: await enqueue(serial, signal, () =>
                  startMirror({ ...input, serial }, signal),
                ),
              };
            }
            if (name === "stop-mirror") {
              return { value: await enqueue(input.serial, signal, () => stopMirror(input.serial)) };
            }
            if (name === "probe-device") {
              const serial = await resolveTargetSerial(input.serial, signal);
              return enqueue(serial, signal, async () => {
                const [devInfo, tree] = await Promise.all([
                  adb.getDeviceInfo(serial, signal),
                  adb.dumpUiTree(serial, {}, signal),
                ]);
                return {
                  value: {
                    ok: true,
                    serial,
                    model: devInfo.model,
                    resolution: `${devInfo.screenWidth}x${devInfo.screenHeight}`,
                    uiNodeCount: tree.total,
                    checkedAt: new Date().toISOString(),
                    issue: "",
                  },
                };
              });
            }
            throw new Error(`未知操作：${name}`);
          },
        },
      ]),
    ),
    sharedTools: [
      {
        name: "android_observe",
        description:
          "只读观察安卓设备：列出设备(list-devices)、读取设备与前台应用信息(device-info)、屏幕截图(screenshot)、解析可交互无障碍控件树(ui-tree，返回 @e1/@e2 引用与坐标)及应用列表(list-apps)。",
        inputSchema: observeInputSchema,
        execute: executeObserve,
        summarize: (input, result, error) =>
          summarizeAndroidControl({
            toolName: "android_observe",
            input,
            result,
            error,
          }),
      },
      {
        name: "android_act",
        description:
          "通过 scrcpy-server 轻量控制通道与 ADB 操作安卓设备：点击(tap，支持 @eN 引用或坐标)、长按(long-press)、滑动(swipe)、滚动(scroll)、输入中文/文本(input-text)、按键(key)、亮/息屏(wake/sleep)、通知栏、启停应用、剪贴板、文件传输以及拉起原生投屏窗口(open-mirror)供人工接管。",
        inputSchema: actInputSchema,
        execute: async (input, context, signal) => {
          const result = await executeAct(input, context, signal);
          if (
            result.details?.transport === "scrcpy-control" ||
            result.details?.transport === "adb-fallback"
          )
            result.content.push({
              type: "text",
              text: "已向设备发送指令，请重新观察确认实际效果，勿自动重放。",
            });
          return result;
        },
        summarize: (input, result, error) =>
          summarizeAndroidControl({
            toolName: "android_act",
            input,
            result,
            error,
          }),
      },
    ],
    status: () => {
      if (job?.state === "running") return job.phase;
      if (config.readOnly) return "只读模式";
      return "就绪";
    },
    async quiesce() {
      frozen = true;
      snapshots.clear();
      await Promise.all([controlPool.closeIdle(), retryCleanup()]);
    },
    resume() {
      if (!closed) frozen = false;
    },
    async close() {
      closed = true;
      frozen = true;
      managementAbort?.abort(new Error("插件已停用。"));
      lifecycle.abort();
      snapshots.clear();
      const results = await Promise.allSettled([
        controlPool.closeAll(),
        ...Array.from(mirrorProcesses.keys(), stopMirror),
        ...queues.values(),
      ]);
      await retryCleanup();
      if (cleanupPending.size) throw new Error("设备离线或清理未完成，请核对安卓临时资源。");
      if (results.some((r) => r.status === "rejected")) throw new Error("部分安卓资源释放未确认。");
    },
  };
}
