import { formatToolResult, formatToolError } from "@moon/plugin-app-kit/tools.mjs";
import { defaults, boardOperations } from "./contract.mjs";
import { boardService } from "./service.mjs";
import { software } from "./software.mjs";
import { commands } from "./tool-catalog.mjs";

const maintenance = new Set(["install", "upgrade", "uninstall", "stop", "restart"]);

export async function activate(host) {
  const { readOnly: pendingConsent, ...saved } = host.configuration ?? {};
  const settings = { ...defaults, ...saved };
  const program = software(host);
  const service = boardService(host, settings);
  const lifetime = new AbortController();
  const active = new Set();
  const leases = new Map();
  let frozen = false;
  let changing = false;

  // Stop admitting new commands before draining the current readers and writers.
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

  async function manage(name, input, signal) {
    if (name === "stop") await service.stop();
    const modify = ["install", "upgrade", "uninstall"].includes(name);
    let info = await program.detect(signal, modify || name === "status");
    if (name === "restart") {
      if (settings.external) throw new Error("无法重启外部服务。");
      await service.stop();
    }
    if (modify || name === "checkUpdate") {
      if (name === "upgrade" || name === "uninstall") {
        if (info.version !== input.version) throw new Error("已安装版本已改变，请刷新后重新确认。");
        await service.requireIdle();
      }
      info = await program.manage(name, info, signal, input.latest);
    }
    return service.status(info, signal, name === "start" || name === "restart");
  }

  const operations = Object.fromEntries(Object.entries(boardOperations).map(([name, spec]) => [
    name, {
      ...spec,
      async execute(input, context, signal) {
        const value = await run(signal ?? context?.signal, maintenance.has(name),
          request => manage(name, input, request));
        return name === "status" ? { value, settings } : { value };
      },
    },
  ]));
  const tools = commands.map(({ name, read }) => ({
    name,
    async execute(input, context, signal) {
      try {
        if (!read && pendingConsent) throw new Error("请先在 Board 管理页确认旧版写入授权。");
        // vb stores the local claim by URL, normalized profile and task ID.
        const id = input.id ?? input.taskId;
        const key = !read && id ? (input.actor ?? settings.defaultActor).toLowerCase() + ":" + id : undefined;
        const value = await run(signal ?? context?.signal, false, async request => {
          const info = await program.detect(request);
          if (name === "status") {
            const { directory, ...summary } = await service.status(info, request);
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
    operations, tools, quiesce: drain,
    resume() { frozen = false; },
    async close() { lifetime.abort(); await drain(); },
  };
}
