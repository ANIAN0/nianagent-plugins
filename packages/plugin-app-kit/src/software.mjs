import { access, lstat, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { redactSensitive } from "./redact.mjs";
const exists = (file) =>
  access(file).then(
    () => true,
    (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
export const isFile = async (file) => {
  try {
    return (await stat(file)).isFile();
  } catch (error) {
    if (process.platform === "win32" && error?.code === "EACCES") {
      try {
        const info = await lstat(file);
        if (!info.isDirectory() && (info.isFile() || info.isSymbolicLink())) {
          await access(file);
          return true;
        }
      } catch {
        return false;
      }
    }
    return false;
  }
};

async function findInDirs(dirs, names) {
  for (const rawDir of dirs) {
    if (!rawDir) continue;
    const dir = rawDir.replace(/^"|"$/g, "");
    for (const name of names) {
      const candidate = join(dir, name);
      if (await isFile(candidate)) return resolve(candidate);
    }
  }
  return null;
}

export async function findExecutable(names, { customDirs = [], packageManagerDirs = [] } = {}) {
  const local = process.env.LOCALAPPDATA || join(homedir(), "AppData/Local");
  const defaults =
    process.platform === "win32"
      ? [
          join(homedir(), "scoop/shims"),
          join(local, "Microsoft/WinGet/Links"),
          join(local, "Microsoft/WindowsApps"),
          join(process.env.ProgramData || "C:\\ProgramData", "chocolatey/bin"),
        ]
      : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];
  for (const [source, dirs] of [
    ["custom", customDirs],
    ["path", (process.env.PATH || "").split(delimiter)],
    ["package-manager", [...packageManagerDirs, ...defaults]],
  ]) {
    const path = await findInDirs(dirs, names);
    if (path) return { source, path };
  }
  return null;
}
export const executable = async (names) => (await findExecutable(names))?.path;

export async function resolveNpmRuntime() {
  const wrapper = await executable(process.platform === "win32" ? ["npm.cmd", "npm.ps1"] : ["npm"]);
  if (!wrapper) return null;
  const actual = await realpath(wrapper);
  const candidates = [join(dirname(actual), "node_modules/npm/bin/npm-cli.js"), actual];
  const script = await (async () => {
    for (const candidate of candidates) {
      if (candidate.endsWith(".js") && (await exists(candidate))) return candidate;
    }
    return null;
  })();
  if (!script) return null;
  const localNode = join(dirname(actual), process.platform === "win32" ? "node.exe" : "node");
  const node = (await exists(localNode))
    ? localNode
    : await executable(process.platform === "win32" ? ["node.exe"] : ["node"]);
  if (!node) return null;
  return { node, script, wrapper };
}

export function formatCliFailure(result, label = "npm") {
  const detail = stripVTControlCharacters(result.stderr?.trim() || result.stdout?.trim() || "")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .slice(-8)
    .join("\n")
    .slice(-1400)
    .replace(/(https?:\/\/)[^\s/@]+(?::[^\s/@]*)?@/gi, "$1[隐藏]@")
    .replace(/Bearer\s+[^\s"'<>]+/gi, "Bearer [隐藏]")
    .replace(/((?:Proxy-)?Authorization\s*[:=]\s*)(?:Basic|Bearer)\s+[^\s"'<>]+/gi, "$1[隐藏]")
    .replace(
      /(["']?(?:access[_-]?token|token|password|secret|api[_-]?key|_auth(?:Token)?)["']?\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s"'&,;]+)/gi,
      "$1[隐藏]",
    );
  return `${redactSensitive(detail) || label + "未提供可读错误"}（退出码${result.code}）。请重新读取实际安装状态，再决定重试。`;
}
