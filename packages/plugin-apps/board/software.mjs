import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { readFile, realpath, stat } from "node:fs/promises";
import { formatCliFailure, resolveNpmRuntime } from "@moon/plugin-app-kit/software.mjs";

const name = "@vercel/board";
const release = /^\d+\.\d+\.\d+$/;
function inside(root, path) {
  const part = relative(root, path);
  return part && !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep);
}

export function software(host) {
  let latest = "";
  let discovery;
  async function npm(runtime, args, signal, timeoutMs = 15000, exec = host.processes.exec) {
    const result = await exec({
      binary: runtime.node, args: [runtime.script, ...args], cwd: host.directory,
      label: "npm · Board", requireManaged: true, signal, timeoutMs,
    });
    if (result.code !== 0) throw new Error(formatCliFailure(result));
    return result.stdout.trim();
  }

  async function discover(signal) {
    const runtime = await resolveNpmRuntime();
    if (!runtime) throw new Error("请先安装 Node.js 22.18 以上版本和 npm。");
    const version = await host.processes.exec({
      binary: runtime.node, args: ["--version"], requireManaged: true, signal, timeoutMs: 5000,
    });
    const [major, minor] = version.stdout.trim().replace(/^v/, "").split(".").map(Number);
    if (version.code || !(major > 22 || (major === 22 && minor >= 18)))
      throw new Error("Board 要求 Node.js ≥ 22.18，请更新本机 Node.js。");
    const root = await npm(runtime, ["root", "--global"], signal);
    if (!isAbsolute(root) || /[\r\n]/.test(root)) throw new Error("无法确认 npm 全局安装目录。");
    return { ...runtime, root };
  }

  async function detect(signal, refresh = false) {
    if (refresh || !discovery) discovery = { signal, ready: discover(signal) };
    const lookup = discovery;
    let runtime;
    try {
      runtime = await lookup.ready;
    } catch (error) {
      if (lookup === discovery) discovery = undefined;
      signal.throwIfAborted();
      if (lookup.signal.aborted) return detect(signal);
      throw error;
    }
    signal.throwIfAborted();
    try {
      const info = await inspect(runtime.root);
      return { runtime, node: runtime.node, latest, ...info };
    } catch (error) {
      if (lookup === discovery) discovery = undefined;
      throw error;
    }
  }

  async function inspect(root) {
    const path = resolve(root, name);
    let manifest;
    try {
      manifest = JSON.parse(await readFile(join(path, "package.json"), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return { version: "" };
      throw error;
    }
    const bin = manifest.bin?.vb;
    const base = await realpath(path);
    if (manifest.name !== name || !release.test(manifest.version) || typeof bin !== "string" ||
        isAbsolute(bin) || relative(await realpath(root), base) !== join(name) ||
        !inside(base, resolve(base, bin)))
      throw new Error("全局 @vercel/board 入口异常，请核对 npm 安装。");
    const entry = await realpath(resolve(base, bin));
    if (!inside(base, entry) || !(await stat(entry)).isFile())
      throw new Error("全局 @vercel/board 入口异常，请核对 npm 安装。");
    return { version: manifest.version, entry };
  }

  async function manage(action, info, signal, expectedLatest, { exec, report } = {}) {
    if (action === "uninstall") {
      if (!info.version) throw new Error("尚未安装 Board。");
      report?.("正在卸载全局 @vercel/board…");
      await npm(info.runtime, ["uninstall", "--global", "--ignore-scripts", name], signal, 125000, exec);
      const actual = await detect(signal, true);
      if (actual.version) throw new Error("卸载未完成，请刷新安装状态。");
      return actual;
    }
    report?.("正在查询 npm 最新版本…");
    const target = await npm(info.runtime, ["view", name + "@latest", "version"], signal, 30000, exec);
    if (!release.test(target)) throw new Error("无法确认 Board 最新稳定版本。");
    if (info.version && target.localeCompare(info.version, "en", { numeric: true }) < 0)
      throw new Error("已安装版本高于 npm 最新稳定版本，已跳过降级。");
    latest = target;
    if (action === "checkUpdate") return { ...info, latest };
    if (action === "upgrade" && target !== expectedLatest)
      throw new Error("最新版本已改变，请刷新后重新确认。");
    if (action === "install" && info.version) throw new Error("已安装 Board，请使用更新。");
    if (action === "upgrade" && !info.version) throw new Error("请先安装 Board。");
    if (info.version === target) return { ...info, latest };
    report?.(`正在${action === "upgrade" ? "更新" : "安装"} @vercel/board@${target}…`);
    await npm(info.runtime, ["install", "--global", "--ignore-scripts", "--no-audit", "--no-fund",
      name + "@" + target], signal, 180000, exec);
    const actual = await detect(signal, true);
    if (actual.version !== target) throw new Error("实际版本与目标版本不一致，请刷新核对。");
    return actual;
  }
  return { detect, manage };
}
