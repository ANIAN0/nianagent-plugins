import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "target",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  ".idea",
  ".vscode",
  "vendor",
  "coverage",
  "out",
]);

export const MAX_SCAN_DEPTH = 6;
export const DEFAULT_SCAN_DEPTH = 3;
export const MAX_REPOS_PER_SCAN = 2000;
export const MAX_TAGS_PER_REPO = 32;
export const MAX_TAG_LENGTH = 48;
export const MAX_NOTE_LENGTH = 500;

export function pathKey(rawPath) {
  const normalized = resolve(String(rawPath || ""));
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function normalizeTag(raw) {
  const value = String(raw || "")
    .trim()
    .replace(/\s+/g, " ");
  if (!value) return "";
  return value.slice(0, MAX_TAG_LENGTH);
}

export function normalizeTags(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const result = [];
  for (const item of rawList) {
    const tag = normalizeTag(item);
    if (!tag) continue;
    const lower = tag.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    result.push(tag);
    if (result.length >= MAX_TAGS_PER_REPO) break;
  }
  return result;
}

export function normalizeNote(raw) {
  return String(raw || "")
    .trim()
    .slice(0, MAX_NOTE_LENGTH);
}

export function clampDepth(raw, fallback = DEFAULT_SCAN_DEPTH) {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(MAX_SCAN_DEPTH, Math.trunc(parsed)));
}

/**
 * 从常见 Git 远程 URL 提取 owner/repo（支持 GitHub/GitLab/Gitee HTTPS 与 SSH 格式）。
 */
export function parseOwnerRepo(remoteUrl) {
  const raw = String(remoteUrl || "").trim();
  if (!raw) return "";
  let pathPart;
  const sshMatch = raw.match(/^(?:git@|[^@]+@)[^:]+:(.+)$/);
  if (sshMatch) {
    pathPart = sshMatch[1];
  } else {
    try {
      const parsed = new URL(raw);
      pathPart = parsed.pathname.replace(/^\/+/, "");
    } catch {
      return "";
    }
  }
  const cleaned = pathPart.replace(/\.git$/i, "").replace(/\/+$/, "");
  const segments = cleaned.split("/").filter(Boolean);
  if (segments.length < 2) return "";
  return `${segments[segments.length - 2]}/${segments[segments.length - 1]}`;
}

function parseOriginRemoteUrl(configText) {
  const lines = String(configText || "").split(/\r?\n/);
  let inOrigin = false;
  let fallbackUrl = "";
  let inAnyRemote = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[")) {
      const section = line.toLowerCase();
      inOrigin = section === '[remote "origin"]';
      inAnyRemote = section.startsWith('[remote "');
      continue;
    }
    if (inOrigin || (inAnyRemote && !fallbackUrl)) {
      const match = line.match(/^url\s*=\s*(.+)$/i);
      if (match) {
        const url = match[1].trim();
        if (inOrigin) return url;
        if (!fallbackUrl) fallbackUrl = url;
      }
    }
  }
  return fallbackUrl;
}

function parseHeadBranch(headText) {
  const line = String(headText || "").trim();
  if (!line) return "";
  const refPrefix = "ref: refs/heads/";
  if (line.startsWith(refPrefix)) {
    return line.slice(refPrefix.length).trim();
  }
  const anyRef = "ref: ";
  if (line.startsWith(anyRef)) {
    return line.slice(anyRef.length).trim();
  }
  return line.slice(0, 12);
}

async function resolveGitDir(repoDir) {
  const dotGit = join(repoDir, ".git");
  let info;
  try {
    info = await lstat(dotGit);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
  if (info.isDirectory()) return dotGit;
  if (info.isFile()) {
    try {
      const content = await readFile(dotGit, "utf8");
      const match = content.match(/^gitdir:\s*(.+)$/im);
      if (!match) return null;
      const target = match[1].trim();
      return isAbsolute(target) ? resolve(target) : resolve(repoDir, target);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }
  return null;
}

/**
 * 检查单个目录是否为 Git 仓库并读取其基础只读元信息。
 */
export async function inspectGitRepo(rawDir) {
  const input = String(rawDir || "").trim();
  if (!input || !isAbsolute(input)) {
    throw new Error("请提供有效的本机绝对目录路径。");
  }
  let canonical;
  try {
    canonical = await realpath(input);
  } catch (error) {
    throw new Error(`目录不存在或无法访问：${input}`, { cause: error });
  }
  const dirStat = await stat(canonical);
  if (!dirStat || !dirStat.isDirectory()) {
    throw new Error(`路径不是目录：${canonical}`);
  }
  const gitDir = await resolveGitDir(canonical);
  if (!gitDir) return null;

  const [headText, configText] = await Promise.all([
    readFile(join(gitDir, "HEAD"), "utf8").catch(() => ""),
    readFile(join(gitDir, "config"), "utf8").catch(() => ""),
  ]);

  let effectiveConfig = configText;
  if (!effectiveConfig) {
    // Worktree 的 config 常位于 commondir 中
    const commonDirRaw = await readFile(join(gitDir, "commondir"), "utf8").catch(() => "");
    if (commonDirRaw.trim()) {
      const commonDir = resolve(gitDir, commonDirRaw.trim());
      effectiveConfig = await readFile(join(commonDir, "config"), "utf8").catch(() => "");
    }
  }

  const remoteUrl = parseOriginRemoteUrl(effectiveConfig);
  const ownerRepo = parseOwnerRepo(remoteUrl);
  const branch = parseHeadBranch(headText);
  return {
    path: canonical,
    name: basename(canonical) || canonical,
    remoteUrl,
    ownerRepo,
    branch,
  };
}

/**
 * 在指定根目录下受控递归扫描 Git 仓库（遇到 Git 仓库即停止下钻）。
 */
export async function scanRootDirectory(rootPath, maxDepth, signal) {
  signal?.throwIfAborted();
  if (!isAbsolute(String(rootPath || ""))) {
    throw new Error("扫描根目录必须是绝对路径。");
  }
  const canonicalRoot = await realpath(rootPath).catch(() => {
    throw new Error(`扫描根目录不存在或无法访问：${rootPath}`);
  });
  const rootStat = await stat(canonicalRoot).catch(() => null);
  if (!rootStat || !rootStat.isDirectory()) {
    throw new Error(`扫描路径不是目录：${canonicalRoot}`);
  }

  const depthLimit = clampDepth(maxDepth);
  const discovered = [];
  const visited = new Set();

  const walk = async (currentDir, depth) => {
    signal?.throwIfAborted();
    if (discovered.length >= MAX_REPOS_PER_SCAN) return;
    const key = pathKey(currentDir);
    if (visited.has(key)) return;
    visited.add(key);

    const repoInfo = await inspectGitRepo(currentDir);
    if (repoInfo) {
      discovered.push(repoInfo);
      return;
    }
    if (depth >= depthLimit) return;

    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      signal?.throwIfAborted();
      if (discovered.length >= MAX_REPOS_PER_SCAN) break;
      if (!entry.isDirectory()) continue;
      if (IGNORED_DIRS.has(entry.name)) continue;
      if (entry.name.startsWith(".") && entry.name !== ".github") continue;
      await walk(join(currentDir, entry.name), depth + 1);
    }
  };

  await walk(canonicalRoot, 0);
  return {
    rootPath: canonicalRoot,
    repos: discovered,
    truncated: discovered.length >= MAX_REPOS_PER_SCAN,
  };
}

export async function checkPathAvailable(rawPath) {
  try {
    const dirStat = await stat(rawPath);
    if (!dirStat.isDirectory()) return false;
    const gitDir = await resolveGitDir(rawPath);
    return Boolean(gitDir);
  } catch {
    return false;
  }
}
