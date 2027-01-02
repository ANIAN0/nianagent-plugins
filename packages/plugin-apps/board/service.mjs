import { createServiceLifecycle } from "@moon/plugin-app-kit/service.mjs";
import { createHash } from "node:crypto";
import { createConnection } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { invoke, localEnv } from "./cli.mjs";

function listening(port) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.setTimeout(1500);
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("timeout", () => socket.destroy(new Error("检查 Board 端口超时。")));
    socket.once("error", e => e.code === "ECONNREFUSED" ? resolve(false) : reject(e));
  });
}

function safeDirectoryName(raw) {
  const trimmed = raw.trim();
  const windowsReserved = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
  if (
    trimmed &&
    trimmed !== "." &&
    trimmed !== ".." &&
    !windowsReserved.test(trimmed) &&
    !/[\\/\x00-\x1f<>:"|?*]/.test(trimmed) &&
    !/[. ]$/.test(trimmed)
  ) {
    return trimmed;
  }
  return "_" + createHash("sha256").update(trimmed.toLowerCase()).digest("hex").slice(0, 32);
}

export function boardService(host, config, { onStateChange } = {}) {
  const { external, port } = config;
  const key = safeDirectoryName(config.boardName);
  const directory = external ? "" : join(host.directory, "instances", key);
  const origin = "http://127.0.0.1:" + port;
  const url = origin + "/api/board";
  let child, lastExitDetail = "";
  const lifecycle = createServiceLifecycle({
    ownership: external ? "external" : "managed",
    start: launch, connect: identify, stop,
  });

  async function identify(info, signal, input = {}) {
    const me = await invoke(host, info, url, config, "whoami", input, signal);
    if (me.board !== url || me.source !== "vb serve" || !me.principal?.startsWith("local:user:"))
      throw new Error("无法确认这是当前用户的官方本地 Board 服务。");
    return me;
  }

  async function inspectorReady(signal) {
    try {
      const response = await fetch(origin, {
        redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
      });
      // The official HTML embeds a local credential. Never read, log or return the body.
      await response.body?.cancel();
      return response.ok && /^text\/html\b/i.test(response.headers.get("content-type") ?? "");
    } catch {
      signal.throwIfAborted();
      return false;
    }
  }

  async function stop() {
    const owned = child;
    if (!owned) return;
    lastExitDetail = "";
    await owned.stop();
    await owned.done;
    if (child === owned) {
      child = undefined;
      onStateChange?.("stopped");
    }
  }

  async function launch(info, signal) {
    if (await listening(port)) throw new Error("端口已占用，未接管外部进程。");
    signal.throwIfAborted();
    lastExitDetail = "";
    const proc = await host.processes.supervise({
      name: "board", binary: info.node, cwd: host.directory, requireManaged: true,
      env: localEnv, onQuiesce: "stop", onUpdate: "stop",
      args: [info.entry, "serve", "--dir", directory, "--port", String(port), "--no-open"],
    });
    child = proc;
    proc.stdout.resume();
    proc.stderr.resume();
    const exited = new AbortController();
    proc.done.then(({ code, signal: exitSig }) => {
      if (child === proc) {
        child = undefined;
        lastExitDetail = exitSig
          ? `Board 服务意外终止（${exitSig}），请重新启动。`
          : code
            ? `Board 服务已退出（退出码 ${code}），请检查端口或数据目录。`
            : "";
        onStateChange?.("exited");
      }
      exited.abort(new Error("Board 服务已退出，请检查端口、数据目录和官方版本。"));
    });
    const deadline = AbortSignal.any([signal, exited.signal, AbortSignal.timeout(12000)]);
    try {
      while (!(await inspectorReady(deadline))) await delay(150, undefined, { signal: deadline });
      await identify(info, deadline);
      deadline.throwIfAborted();
      onStateChange?.("started");
    } catch (error) {
      const cause = deadline.reason ?? error;
      await stop();
      throw cause;
    }
  }

  async function ensure(info, signal) {
    if (!info.version) throw new Error("尚未安装官方 Board，请先在「插件详情与设置」中安装。");
    while (lifecycle.pending || !child) {
      signal.throwIfAborted();
      const attempt = lifecycle.start(info, signal);
      try {
        await attempt.ready;
      } catch (error) {
        signal.throwIfAborted();
        if (attempt.signal.aborted && !child) continue;
        throw error;
      }
      signal.throwIfAborted();
      if (!external && !child) throw new Error("Board 服务已退出。");
      return !external;
    }
    signal.throwIfAborted();
    return false;
  }

  async function status(info, signal, connect = false, task = null) {
    const describe = (state, detail = "", inspector = false) => ({
      version: info.version, latest: info.latest, directory, origin, state, detail, inspector, task,
    });
    if (connect) {
      if (await ensure(info, signal)) return describe("running", "", true);
    } else if (lifecycle.pending) {
      await lifecycle.pending.ready;
    } else if (!child) {
      if (!info.version) return describe("missing");
      if (!(await listening(port))) {
        return describe("stopped", external ? "外部 vb serve 未运行。" : lastExitDetail);
      }
      if (!external) return describe("occupied", "端口已被其他程序占用，请更换端口或切换为连接外部服务。");
      try {
        await ensure(info, signal);
      } catch (error) {
        signal.throwIfAborted();
        return describe("occupied", error.message);
      }
    }
    const inspector = await inspectorReady(signal);
    if (!external && !child) return describe("stopped", lastExitDetail || "Board 服务已退出。");
    return describe(external ? "external" : "running",
      inspector ? "" : "Inspector 不可用，请检查服务是否禁用了 Inspector。", inspector);
  }

  return {
    status,
    stop: lifecycle.stop,
    isRunning: () => Boolean(child),
    async requireIdle() {
      if (child || await listening(port))
        throw new Error("请先停止 Board 服务再执行更新或卸载。外部服务须由启动者停止。");
    },
    async call(info, name, input, signal) {
      if (external && info.version && name === "whoami") return identify(info, signal, input);
      await ensure(info, signal);
      return invoke(host, info, url, config, name, input, signal);
    },
  };
}
