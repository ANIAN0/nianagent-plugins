import { formatToolResult, formatToolError } from "@moon/plugin-app-kit/tools.mjs";
import { defaults, boardOperations } from "./contract.mjs";
import { boardService } from "./service.mjs";
import { software } from "./software.mjs";
import { commands } from "./tool-catalog.mjs";

const maintenance = new Set(["install", "upgrade", "uninstall", "stop", "restart"]);
const taskLabels = {
  install: "安装官方 Board",
  upgrade: "更新官方 Board",
  uninstall: "卸载官方 Board",
};

export async function activate(host) {
  const settings = Object.fromEntries(
    Object.entries(defaults).map(([key, fallback]) => [key, host.configuration?.[key] ?? fallback]),
  );
  const program = software(host);
  let lastSummary = "按需启动";
  let currentTask = null;

  const emitStatus = (reason) => {
    host.emit?.("status-changed", { reason });
  };

  const service = boardService(host, settings, {
    onStateChange(reason) {
      if (reason === "started") lastSummary = `运行中 · 端口 ${settings.port}`;
      else if (reason === "stopped") lastSummary = "已停止";
      else if (reason === "exited") lastSummary = "服务已退出";
      emitStatus(reason);
    },
  });

  const lifetime = new AbortController();
  const active = new Set();
  const leases = new Map();
  let frozen = false;
  let changing = false;

  async function run(signal, exclusive, work, key) {
    host.scope.guard();
    if (frozen || changing) throw new Error("Board 正在维护，请稍后重试。");
    const request = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    request.throwIfAborted();
    if (exclusive) changing = true;
    const prior = exclusive ? Promise.allSettled(active) : key && leases.get(key);
    const job = Promise.resolve(prior).catch(() => {}).then(() => {
      request.throwIfAborted();
      host.scope.guard();
      return work(request);
    });
    active.add(job);
    if (key) leases.set(key, job);
    try {
      return await job;
    } finally {
      active.delete(job);
      if (key && leases.get(key) === job) leases.delete(key);
      if (exclusive) changing = false;
    }
  }

  function updateSummary(value) {
    if (currentTask?.state === "running") {
      lastSummary = currentTask.phase;
    } else if (value.state === "running") {
      lastSummary = `运行中 · 端口 ${settings.port}`;
    } else if (value.state === "external") {
      lastSummary = `外部服务 · 端口 ${settings.port}`;
    } else if (value.state === "missing") {
      lastSummary = "未安装官方 Board";
    } else if (value.state === "occupied") {
      lastSummary = "端口连接不可用";
    } else {
      lastSummary = "已停止";
    }
  }

  async function runSoftwareTask(action, info, input, signal) {
    const label = taskLabels[action];
    currentTask = { action, state: "running", phase: `正在${label}…`, error: "" };
    lastSummary = currentTask.phase;
    emitStatus(`task-${action}-start`);
    const handle = host.tasks.run({
      key: "board:software",
      kind: "software",
      initialMessage: currentTask.phase,
      safeSummary: label,
      execute: async ({ signal: taskSignal, exec, report }) => {
        const combined = AbortSignal.any([signal, taskSignal]);
        return program.manage(action, info, combined, input.latest, {
          exec,
          report(phase) {
            currentTask = { action, state: "running", phase, error: "" };
            lastSummary = phase;
            report({ message: phase, safeSummary: label });
            emitStatus(`task-${action}-progress`);
          },
        });
      },
    });
    const snap = await handle.done;
    if (snap.phase === "done") {
      currentTask = { action, state: "succeeded", phase: `${label}完成`, error: "" };
      emitStatus(`task-${action}-done`);
      return snap.result;
    }
    const errText = snap.error || `${label}失败`;
    currentTask = { action, state: "failed", phase: `${label}失败`, error: errText };
    emitStatus(`task-${action}-failed`);
    throw new Error(errText);
  }

  async function manage(name, input, signal) {
    if (name === "stop") await service.stop();
    const modify = ["install", "upgrade", "uninstall"].includes(name);
    let info = await program.detect(signal, modify || name === "status");
    if (name === "restart") {
      if (settings.external) throw new Error("无法重启外部服务。");
      await service.stop();
    }
    if (modify) {
      if (name === "upgrade" || name === "uninstall") {
        if (info.version !== input.version) throw new Error("已安装版本已改变，请刷新后重新确认。");
        await service.requireIdle();
      }
      info = await runSoftwareTask(name, info, input, signal);
    } else if (name === "checkUpdate") {
      info = await program.manage(name, info, signal, input.latest);
    }
    const connect = name === "start" || name === "restart" || (name === "open" && Boolean(info.version));
    const value = await service.status(info, signal, connect, currentTask);
    updateSummary(value);
    return value;
  }

  const operations = Object.fromEntries(Object.entries(boardOperations).map(([name, spec]) => [
    name, {
      ...spec,
      async execute(input, context, signal) {
        const result = await run(signal ?? context?.signal, maintenance.has(name),
          request => manage(name, input, request));
        if (name === "open") {
          if (result.inspector) return { kind: "url", url: result.origin };
          const message = result.state === "missing"
            ? "尚未安装官方 Board，请在设置页完成安装。"
            : result.detail || "Inspector 不可用，请检查 Board 服务状态。";
          return { kind: "settings", message };
        }
        return name === "status" ? { value: result, settings } : { value: result };
      },
    },
  ]));

  const tools = commands.map(({ name, read }) => ({
    name,
    async execute(input, context, signal) {
      try {
        const id = input.id ?? input.taskId;
        const key = !read && id ? (input.actor ?? settings.defaultActor).toLowerCase() + ":" + id : undefined;
        const value = await run(signal ?? context?.signal, false, async request => {
          const info = await program.detect(request);
          if (name === "status") {
            const { directory, task, ...summary } = await service.status(info, request, false, currentTask);
            return summary;
          }
          return service.call(info, name, input, request);
        }, key);
        return formatToolResult(value);
      } catch (error) {
        const result = formatToolError(error);
        if (error.code) {
          result.structuredContent = { code: error.code, ...(error.hint && { hint: error.hint }) };
          result.content[0].text = error.code + " · " + result.content[0].text;
        }
        return result;
      }
    },
  }));

  async function drain() {
    frozen = true;
    await Promise.allSettled(active);
    await service.stop();
  }

  return {
    operations,
    tools,
    status: () => lastSummary,
    quiesce: drain,
    resume() { frozen = false; },
    async close() { lifetime.abort(); await drain(); },
  };
}
