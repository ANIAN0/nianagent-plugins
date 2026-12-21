import { constants, copyFile, lstat, rename, mkdir, readdir, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { desktopControlOperations } from "./contract.mjs";
import { softwareService } from "./software.mjs";
import { formatDesktopToolResult, validateCommandPolicy } from "./tool-result.mjs";

import { desktopTools } from "./build-app.mjs";

// A queued writer waits for earlier readers and blocks later reads.
function desktopQueue() {
  let barrier = Promise.resolve();
  const readers = new Set();
  return (exclusive, action) => {
    const work = (exclusive ? Promise.all([barrier, ...readers]) : barrier).then(action);
    const done = work.then(
      () => {},
      () => {},
    );
    if (exclusive) barrier = done;
    else {
      readers.add(done);
      void done.then(() => readers.delete(done));
    }
    return work;
  };
}

function parseJsonEnvelope(stdout) {
  const text = (stdout || "").trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function activate(host) {
  const runChildProcess = (binary, args, options = {}) =>
    host.processes.exec({
      binary,
      args,
      ...options,
    });
  let closed = false;
  let frozen = false;
  let management = null;
  let warning = "";
  let maintenanceInfo;
  const schedule = desktopQueue();
  const notify = (reason) => {
    if (!closed) host.emit?.("status-changed", { reason });
  };
  const report = (message) => {
    warning = message;
    notify("session-warning");
  };
  const archivePath = (id) => join(stateRoot, "sessions", id, "moon-report.html");
  const isReport = async (path) => {
    const stat = await lstat(path).catch(() => null);
    return !!stat?.isFile() && stat.size > 0;
  };
  const sessionPins = new Map();
  let job = null;
  const lifecycle = new AbortController();
  const stateRoot = join(host.directory, "agent-desktop-home");
  // The CLI creates stateRoot with its required private ACL on first use.
  const exportsRoot = join(stateRoot, "exports");

  const sessionBinaries = new Map();
  const sessionsByChat = new Map();
  const sessionCreation = new Map();
  const overlays = new Set();
  // A CLI session isolates refs but all agents share one foreground desktop.
  const observed = new Map();
  let desktopRevision = 0;

  const config = {
    readOnly: Boolean(host.configuration?.readOnly),
    allowHeaded: Boolean(host.configuration?.allowHeaded),
    allowClipboard: Boolean(host.configuration?.allowClipboard),
    allowAppLifecycle:
      host.configuration?.allowAppLifecycle === undefined
        ? true
        : Boolean(host.configuration.allowAppLifecycle),
    cursorOverlay:
      host.configuration?.cursorOverlay === undefined
        ? true
        : Boolean(host.configuration.cursorOverlay),
    recordTrace:
      host.configuration?.recordTrace === undefined
        ? true
        : Boolean(host.configuration.recordTrace),
    recordScreenshots: Boolean(host.configuration?.recordScreenshots),
  };

  const ensureAvailable = () => {
    if (closed) throw new Error("桌面控制插件已停用。");
    if (frozen) throw new Error("Moon 正在维护，桌面控制暂不接受新请求。");
  };

  const run = (binary, args, options = {}) => {
    if (closed) throw new Error("桌面控制插件已停用。");
    const signal = options.signal
      ? AbortSignal.any([options.signal, lifecycle.signal])
      : lifecycle.signal;
    return runChildProcess(binary, args, {
      cwd: options.cwd || host.directory,
      env: {
        ...process.env,
        ...(options.env || {}),
        AGENT_DESKTOP_SESSION: undefined,
        AGENT_DESKTOP_AGENT_ID: undefined,
        AGENT_DESKTOP_HOME: stateRoot,
      },
      signal,
      timeoutMs: options.timeoutMs ?? 30000,
      stdinText: options.stdinText,
      label: options.label,
    });
  };

  const software = softwareService(run);

  const runCli = async (info, args, options = {}) => {
    if (!info?.usable || !info?.cliPath) {
      throw new Error(info?.issue || "尚未安装可用的 agent-desktop CLI，请先在插件页安装。");
    }
    return run(info.cliPath, args, options);
  };

  const scanHostedSessions = async (selectedId, live = true) => {
    const dir = join(stateRoot, "sessions");
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return {
        activeCount: 0,
        endedCount: 0,
        latestCreatedAt: null,
        latestSessionId: null,
        latestTraceAvailable: false,
      };
    }
    let activeCount = 0;
    let endedCount = 0;
    let latest = null;
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(entry.name)) continue;
      const manifestPath = join(dir, entry.name, "session.json");
      try {
        const raw = JSON.parse(await readFile(manifestPath, "utf8"));
        if (raw.id !== entry.name) continue;
        const ended = Number.isFinite(raw.ended_at);
        if (ended) endedCount += 1;
        else activeCount += 1;
        if (selectedId && selectedId !== entry.name) continue;
        const createdAt = Number(raw.created_at) || 0;
        const traceDir = join(dir, entry.name, "trace");
        let hasTrace = false;
        try {
          hasTrace = ended
            ? await isReport(archivePath(entry.name))
            : live &&
              (await readdir(traceDir, { withFileTypes: true })).some(
                (file) => file.isFile() && file.name.endsWith(".jsonl"),
              );
        } catch {
          hasTrace = false;
        }
        if (
          !latest ||
          (hasTrace && !latest.hasTrace) ||
          (hasTrace === latest.hasTrace && createdAt > latest.createdAt)
        ) {
          latest = {
            id: entry.name,
            createdAt,
            hasTrace,
          };
        }
      } catch {
        /* ignore malformed session dir */
      }
    }
    return {
      activeCount,
      endedCount,
      latestCreatedAt: latest?.createdAt ?? null,
      latestSessionId: latest?.id ?? null,
      latestTraceAvailable: Boolean(latest?.hasTrace),
    };
  };

  const sessionKey = (context) => {
    const identity =
      context?.source === "mcp"
        ? ["mcp", context.actorId, context.credentialId]
        : ["chat", context?.profileId, context?.sessionId];
    if (!identity[2]) throw new Error("桌面操作缺少已授权的会话身份。");
    return JSON.stringify(identity);
  };

  const ensureChatSession = async (info, context, signal) => {
    const key = sessionKey(context);
    signal?.throwIfAborted();
    const existing = sessionsByChat.get(key);
    if (existing) return existing;
    if (sessionCreation.has(key)) return sessionCreation.get(key);

    const creating = (async () => {
      const name = context?.source === "mcp" ? "moon-mcp" : "moon-chat";
      const args = ["session", "start", "--name", name];
      if (!config.recordTrace) args.push("--no-trace");
      if (config.recordTrace && config.recordScreenshots) args.push("--screenshots");

      const result = await runCli(info, args, {
        timeoutMs: 10000,
        label: "创建桌面会话",
      });
      const envelope = parseJsonEnvelope(result.stdout);
      if (result.code !== 0 || !envelope?.ok || !envelope?.data?.session_id) {
        throw new Error(envelope?.error?.message || "创建托管桌面会话失败。");
      }
      const sessionId = envelope.data.session_id;
      if (typeof sessionId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(sessionId))
        throw new Error("桌面会话标识无效。");
      sessionBinaries.set(sessionId, info.cliPath);
      sessionsByChat.set(key, sessionId);
      if (!closed) sessionPins.set(key, host.keepAlive());
      return sessionId;
    })().finally(() => {
      sessionCreation.delete(key);
    });
    sessionCreation.set(key, creating);
    return creating;
  };

  const readStatus = async (signal) => {
    const info = maintenanceInfo ?? (await software.detect(signal));
    const checkVersion =
      !maintenanceInfo && info.npm ? software.latest(info, signal).catch(() => null) : null;
    const sessions = await scanHostedSessions(undefined, info.usable);

    let environment = {
      platform: process.platform,
      partial: false,
      ok: false,
      supportedSurfaces: [],
      permissions: null,
      stateRoot,
      issue: "",
    };

    if (maintenanceInfo) environment.issue = "CLI 正在维护。";
    else if (info.usable) {
      try {
        const res = await runCli(info, ["status"], {
          signal,
          timeoutMs: 10000,
          label: "读取桌面环境状态",
        });
        const envelope = parseJsonEnvelope(res.stdout);
        if (res.code === 0 && envelope?.ok && envelope.data) {
          const data = envelope.data;
          const surfaces = Array.isArray(data.supported_surfaces) ? data.supported_surfaces : [];
          const permissions = data.permissions || null;
          const accDenied = permissions?.accessibility?.state === "denied";
          const missing = [
            ["accessibility", "辅助功能"],
            ["screen_recording", "屏幕录制"],
            ["automation", "自动化"],
          ]
            .filter(([key]) => ["denied", "unknown"].includes(permissions?.[key]?.state))
            .map(([, label]) => label);
          const privateRoot = data.state_root_privacy?.ok === true;
          const healthy =
            surfaces.length > 0 && !accDenied && data.adapter_healthy !== false && privateRoot;
          environment = {
            partial: healthy && missing.length > 0,
            platform: data.platform || process.platform,
            ok: healthy,
            supportedSurfaces: surfaces,
            permissions,
            stateRoot: data.state_root || stateRoot,
            issue: !privateRoot
              ? "无法确认数据目录私有权限，请检查 CLI 及目录。"
              : accDenied
                ? permissions.accessibility.suggestion || "缺少辅助功能权限。"
                : !healthy
                  ? "当前交互桌面或适配器不可用。"
                  : missing.length
                    ? "部分权限缺失或未知：" + missing.join("、")
                    : "",
          };
        } else {
          environment.issue = envelope?.error?.message || "无法读取 agent-desktop 环境状态。";
        }
      } catch (error) {
        if (error.name === "AbortError") throw error;
        environment.issue = error.message;
      }
    } else {
      environment.issue =
        info.state === "not-installed"
          ? "尚未安装 agent-desktop CLI。"
          : info.issue || "agent-desktop CLI 当前不可用。";
    }

    const issue =
      job?.state === "failed"
        ? job.error
        : info.state === "unavailable"
          ? info.issue
          : environment.issue;

    await checkVersion;
    signal?.throwIfAborted();
    return {
      installation: software.summary(info),
      environment,
      sessions,
      warning,
      operation: job,
      issue,
    };
  };

  const startManage = async (action) => {
    ensureAvailable();
    if (management || job?.state === "running") {
      throw new Error("当前已有 CLI 管理任务正在进行，请等待结束。");
    }
    const info = await schedule(false, () => software.detect(lifecycle.signal, true));
    if (!info.npm) {
      throw new Error(info.issue || "未检测到可用的 npm 环境，无法执行安装管理。");
    }
    ensureAvailable();
    if (management || job?.state === "running") {
      throw new Error("当前已有 CLI 管理任务正在进行，请等待结束。");
    }
    if (action === "install" && info.state === "installed") {
      throw new Error("agent-desktop 已安装，如需更新请执行升级。");
    }
    if ((action === "upgrade" || action === "uninstall") && info.source !== "npm") {
      throw new Error("当前未通过全局 npm 检测到 agent-desktop。");
    }

    const currentJob = {
      id: randomUUID(),
      action,
      state: "running",
      phase: action === "uninstall" ? "正在卸载全局 agent-desktop…" : "正在查询官方最新版本…",
      startedAt: new Date().toISOString(),
      endedAt: null,
      beforeVersion: info.version,
      targetVersion: null,
      error: "",
    };
    job = currentJob;
    host.emit?.("status-changed", { reason: "management-started" });

    const releaseManagement = host.keepAlive();
    maintenanceInfo = info;
    management = schedule(true, async () => {
      try {
        let target = "latest";
        if (action !== "uninstall") {
          target = await software.latest(info, lifecycle.signal, true);
          currentJob.targetVersion = target;
          currentJob.phase =
            action === "upgrade" ? `正在升级到 v${target}…` : `正在安装 v${target}…`;
          host.emit?.("status-changed", { reason: "management-progress" });
        }
        lifecycle.signal.throwIfAborted();
        await releaseAll();
        const observed = await software.mutate(action, info, target, lifecycle.signal);
        if (
          action === "uninstall"
            ? observed.source === "npm" || observed.state === "unavailable"
            : observed.source !== "npm" || !observed.usable || observed.version !== target
        ) {
          throw new Error(observed.issue || "npm 已结束，但复查未确认目标版本状态。");
        }
        currentJob.state = "succeeded";
        currentJob.phase = action === "uninstall" ? "已卸载 agent-desktop" : `已完成（v${target}）`;
        currentJob.endedAt = new Date().toISOString();
      } catch (error) {
        currentJob.state = "failed";
        currentJob.phase = "操作未完成";
        currentJob.error = error instanceof Error ? error.message : String(error);
        currentJob.endedAt = new Date().toISOString();
      } finally {
        maintenanceInfo = undefined;
        management = null;
        releaseManagement();
        host.emit?.("status-changed", { reason: "management-finished" });
      }
    });

    return { operation: currentJob };
  };

  const exportReport = async (cliPath, id, path, signal, timeoutMs) => {
    const result = await runChildProcess(
      cliPath,
      ["--session", id, "trace", "export", "--limit", "0", "--out", path],
      {
        cwd: host.directory,
        env: {
          ...process.env,
          AGENT_DESKTOP_SESSION: undefined,
          AGENT_DESKTOP_AGENT_ID: undefined,
          AGENT_DESKTOP_HOME: stateRoot,
        },
        timeoutMs,
        signal,
        label: "保存桌面追踪",
      },
    );
    const env = parseJsonEnvelope(result.stdout);
    if (result.code !== 0 || env?.ok !== true || !(await isReport(path)))
      throw new Error("未能确认追踪报告已生成。");
    if (env.data?.truncated || env.data?.screenshots_skipped) report("追踪报告有截断或遗漏截图。");
  };
  const endSession = async (info, sessionId) => {
    if (config.recordTrace && !(await isReport(archivePath(sessionId)))) {
      const path = archivePath(sessionId);
      try {
        const pending = path + ".pending-" + randomUUID() + ".html";
        await exportReport(info.cliPath, sessionId, pending, undefined, closed ? 5000 : 20000);
        await rename(pending, path);
      } catch {
        report("会话结束前未能保存追踪，请检查会话目录。");
      }
    }
    const result = await runChildProcess(info.cliPath, ["session", "end", sessionId], {
      cwd: host.directory,
      env: {
        ...process.env,
        AGENT_DESKTOP_SESSION: undefined,
        AGENT_DESKTOP_AGENT_ID: undefined,
        AGENT_DESKTOP_HOME: stateRoot,
      },
      timeoutMs: 3000,
      label: "结束桌面会话",
    });
    if (result.code !== 0 || !parseJsonEnvelope(result.stdout)?.ok) {
      throw new Error("未能确认桌面会话已结束。");
    }
  };

  async function releaseSession(key) {
    await sessionCreation.get(key)?.catch(() => {});
    const id = sessionsByChat.get(key);
    if (!id) return;
    try {
      await endSession({ cliPath: sessionBinaries.get(id) }, id);
      sessionBinaries.delete(id);
    } catch (error) {
      report("桌面会话结束未确认，请检查 CLI 安装和会话目录。");
      throw error;
    } finally {
      sessionsByChat.delete(key);
      sessionPins.get(key)?.();
      sessionPins.delete(key);
      overlays.delete(id);
      observed.delete(id);
      notify("session-ended");
    }
  }
  async function releaseAll() {
    const current = new Set(sessionsByChat.values());
    const previouslyFailed = [...sessionBinaries.keys()].filter((id) => !current.has(id));
    const ended = await Promise.allSettled([
      ...[...sessionsByChat.keys()].map(releaseSession),
      ...previouslyFailed.map(async (id) => {
        await endSession({ cliPath: sessionBinaries.get(id) }, id);
        sessionBinaries.delete(id);
      }),
    ]);
    if (ended.some((item) => item.status === "rejected"))
      throw new Error("桌面会话释放未确认，请检查 CLI 后重试。");
  }

  const executeToolCommand = async (mode, input, context, signal) => {
    ensureAvailable();
    if (management) throw new Error("CLI 正在维护，请等待任务结束。");
    return schedule(mode === "act", () => executeNow(mode, input, context, signal));
  };
  const executeNow = async (mode, input, context, signal) => {
    ensureAvailable();
    signal?.throwIfAborted();
    const combinedSignal = signal ? AbortSignal.any([lifecycle.signal, signal]) : lifecycle.signal;
    const args = Array.isArray(input?.arguments) ? [...input.arguments] : [];
    const stdinText = typeof input?.stdinText === "string" ? input.stdinText : undefined;
    const policy = validateCommandPolicy({
      mode,
      args,
      config,
      stdinText,
    });

    for (const file of policy.files) {
      combinedSignal.throwIfAborted();
      if (typeof file.path !== "string" || !file.path.trim() || file.path.includes("\0"))
        throw new Error("剪贴板文件路径无效。");
      const path = resolve(host.directory, file.path);
      const stat = await lstat(path).catch(() => null);
      if (!stat || !(stat.isFile() || (!file.image && stat.isDirectory())))
        throw new Error("剪贴板仅接受存在的普通文件或目录引用，图片须为普通 PNG 文件。");
    }
    const info = await software.detect(combinedSignal);
    if (!info.usable) {
      throw new Error(info.issue || "尚未安装可用的 agent-desktop CLI，请先在插件页安装。");
    }

    let overlayWarning, sessionId;
    const finalArgs = [...args];
    const skipSession = ["version", "skills", "status", "permissions"].includes(policy.command);
    if (!skipSession) {
      sessionId = await ensureChatSession(info, context, combinedSignal);
      combinedSignal.throwIfAborted();
      if (sessionBinaries.get(sessionId) !== info.cliPath)
        throw new Error("CLI 路径已变化，请结束会话后重新观察。");
      if (mode === "act" && observed.has(sessionId) && observed.get(sessionId) !== desktopRevision)
        throw new Error("其他会话已操作桌面，本次操作未执行。请重新观察并核对当前窗口。");
      finalArgs.unshift("--session", sessionId);
      if (mode === "act" && config.cursorOverlay) {
        if (!overlays.has(sessionId)) {
          const enabled = await runCli(info, ["--session", sessionId, "cursor-overlay", "enable"], {
            signal: combinedSignal,
            timeoutMs: 3000,
            label: "启用桌面操作光标提示",
          }).catch(() => null);
          combinedSignal.throwIfAborted();
          const envelope = parseJsonEnvelope(enabled?.stdout);
          if (enabled?.code === 0 && envelope?.ok && envelope.data?.rendered === true) {
            overlays.add(sessionId);
            if (warning.startsWith("光标未显示")) warning = "";
          } else {
            overlayWarning = "光标未显示，下次操作将重试。";
            report(overlayWarning);
          }
        }
      }
    }
    combinedSignal.throwIfAborted();
    let res;
    const firstUse = sessionId && !observed.has(sessionId);
    if (mode === "act") observed.set(sessionId, ++desktopRevision);
    try {
      res = await runCli(info, finalArgs, {
        signal: combinedSignal,
        timeoutMs: 65000,
        stdinText,
        label: "agent-desktop " + policy.command,
      });
    } catch {
      combinedSignal.throwIfAborted();
      throw new Error(
        mode === "act"
          ? "操作中断或超时，结果未知，请重新观察，禁止直接重试。"
          : "观察失败，请检查桌面权限或缩小观察范围。",
      );
    }
    if (firstUse) notify("session-updated");
    const result = formatDesktopToolResult({
      stdout: res.stdout,
      stderr: res.stderr,
      mode,
      warning: overlayWarning,
      code: res.code,
      command: policy.command,
    });
    if (
      sessionId &&
      mode === "observe" &&
      !result.isError &&
      ["snapshot", "find", "get", "is", "screenshot", "list-windows", "list-surfaces"].includes(
        policy.command,
      )
    )
      observed.set(sessionId, desktopRevision);
    return result;
  };

  const sharedTools = desktopTools.map((tool) => ({
    ...tool,
    execute: (input, context, signal) =>
      executeToolCommand(tool.annotations.readOnlyHint ? "observe" : "act", input, context, signal),
  }));

  const operation = (name, action) => ({
    ...desktopControlOperations[name],
    execute: async (input, context, signal) => {
      ensureAvailable();
      const combined = signal ? AbortSignal.any([lifecycle.signal, signal]) : lifecycle.signal;
      const invoke = () => {
        combined.throwIfAborted();
        return action(input || {}, combined, context);
      };
      if (["install", "upgrade", "uninstall"].includes(name)) return { value: await invoke() };
      if (management) {
        if (name === "status") return { value: await invoke() };
        throw new Error("CLI 正在维护。");
      }
      return { value: await schedule(!["status", "probe-windows"].includes(name), invoke) };
    },
  });

  return {
    sharedTools,
    async endChatSession(context) {
      if (closed) return;
      await schedule(true, () => releaseSession(sessionKey(context)));
    },
    operations: {
      status: operation("status", (_input, signal) => readStatus(signal)),
      install: operation("install", () => startManage("install")),
      upgrade: operation("upgrade", () => startManage("upgrade")),
      uninstall: operation("uninstall", () => startManage("uninstall")),
      "probe-windows": operation("probe-windows", async (_input, signal) => {
        const info = await software.detect(signal);
        if (!info.usable) {
          return {
            ok: false,
            windowCount: 0,
            appCount: 0,
            checkedAt: new Date().toISOString(),
            issue: info.issue || "agent-desktop CLI 未安装或不可用。",
          };
        }
        try {
          const [winRes, appRes] = await Promise.all([
            runCli(info, ["list-windows"], {
              signal,
              timeoutMs: 12000,
              label: "探测可见窗口",
            }),
            runCli(info, ["list-apps"], {
              signal,
              timeoutMs: 12000,
              label: "探测运行中应用",
            }),
          ]);
          const winEnv = parseJsonEnvelope(winRes.stdout);
          const appEnv = parseJsonEnvelope(appRes.stdout);
          const windows = Array.isArray(winEnv?.data) ? winEnv.data : [];
          const apps = appEnv?.data?.apps;
          if (
            winRes.code !== 0 ||
            appRes.code !== 0 ||
            !winEnv?.ok ||
            !appEnv?.ok ||
            !Array.isArray(winEnv.data) ||
            !Array.isArray(apps)
          ) {
            return {
              ok: false,
              windowCount: 0,
              appCount: Array.isArray(apps) ? apps.length : 0,
              checkedAt: new Date().toISOString(),
              issue:
                winEnv?.error?.message ||
                appEnv?.error?.message ||
                "读取窗口或应用列表失败，请检查桌面权限。",
            };
          }
          return {
            ok: true,
            windowCount: windows.length,
            appCount: apps.length,
            checkedAt: new Date().toISOString(),
            issue: "",
          };
        } catch (error) {
          signal?.throwIfAborted();
          return {
            ok: false,
            windowCount: 0,
            appCount: 0,
            checkedAt: new Date().toISOString(),
            issue: error instanceof Error ? error.message : String(error),
          };
        }
      }),
      "request-permissions": operation("request-permissions", async (_input, signal) => {
        if (process.platform !== "darwin") throw new Error("当前平台无需请求系统辅助功能授权。");
        const info = await software.detect(signal);
        const res = await runCli(info, ["permissions", "--request"], {
          signal,
          timeoutMs: 20000,
          label: "请求系统权限",
        });
        const env = parseJsonEnvelope(res.stdout);
        if (res.code !== 0 || !env?.ok) {
          throw new Error(env?.error?.message || "请求系统权限失败。");
        }
        host.emit?.("status-changed", { reason: "permissions-updated" });
        return env.data;
      }),
      "guide-permissions": operation("guide-permissions", async (_input, signal) => {
        if (process.platform !== "darwin") throw new Error("系统权限设置引导仅在 macOS 可用。");
        const info = await software.detect(signal);
        const res = await runCli(info, ["permissions", "--guide"], {
          signal,
          timeoutMs: 15000,
          label: "打开权限引导",
        });
        const env = parseJsonEnvelope(res.stdout);
        if (res.code !== 0 || !env?.ok) {
          throw new Error(env?.error?.message || "当前平台不支持系统权限设置引导。");
        }
        return env.data;
      }),
      "export-trace": operation("export-trace", async (input, signal, context) => {
        let requestedId = input.sessionId?.trim();
        if (context?.source === "mcp" || context?.source === "pi") {
          const owned = sessionsByChat.get(sessionKey(context));
          if (!owned || (requestedId && requestedId !== owned))
            throw new Error("只能导出当前身份的活动桌面会话。");
          requestedId = owned;
        }
        const sessions = await scanHostedSessions(requestedId);
        const sessionId = sessions.latestSessionId;
        if (!sessionId || !sessions.latestTraceAvailable) {
          throw new Error("未找到可导出的托管会话追踪。");
        }
        await mkdir(exportsRoot, { recursive: true, mode: 0o700 });
        if (!(await lstat(exportsRoot)).isDirectory()) throw new Error("导出目录无效。");
        const outPath = join(exportsRoot, "trace-" + sessionId + "-" + randomUUID() + ".html");
        if (await isReport(archivePath(sessionId)))
          await copyFile(archivePath(sessionId), outPath, constants.COPYFILE_EXCL);
        else {
          const info = await software.detect(signal);
          if (!info.usable) throw new Error("请先恢复 CLI。");
          await exportReport(info.cliPath, sessionId, outPath, signal, 20000);
        }
        return { sessionId, path: outPath };
      }),
      "gc-sessions": operation("gc-sessions", async (_input, signal) => {
        const info = await software.detect(signal);
        const res = await runCli(info, ["session", "gc", "--ended"], {
          signal,
          timeoutMs: 15000,
          label: "清理旧会话",
        });
        const env = parseJsonEnvelope(res.stdout);
        if (res.code !== 0 || !env?.ok) {
          throw new Error(env?.error?.message || "清理已结束会话失败。");
        }
        if (!Array.isArray(env.data?.removed)) throw new Error("CLI 未返回本次清理的会话列表。");
        const removedCount = env.data.removed.length;
        host.emit?.("status-changed", { reason: "sessions-gc" });
        return { removedCount };
      }),
    },
    status: () => {
      if (job?.state === "running") return job.phase;
      if (config.readOnly) return "只读模式";
      return "就绪";
    },
    quiesce() {
      frozen = true;
    },
    resume() {
      if (!closed) frozen = false;
    },
    async close() {
      closed = true;
      frozen = true;
      lifecycle.abort();
      await Promise.allSettled(sessionCreation.values());
      await schedule(true, releaseAll);
      overlays.clear();
    },
  };
}
