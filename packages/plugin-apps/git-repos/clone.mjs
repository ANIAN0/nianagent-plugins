import { lstat, realpath, stat, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { inspectGitRepo } from "./scanner.mjs";

import { runGitProgram } from "./git-process.mjs";
const INVALID_FOLDER_CHARS = /[<>:"/\\|?*]/;

/**
 * 检测本机是否安装 GitHub CLI (`gh`) 以及是否已登录。
 */
export async function detectGhCli(exec, signal) {
  try {
    const stdout = await runGitProgram(exec, "gh", ["--version"], {
      signal,
      timeoutMs: 5000,
    });
    const version =
      String(stdout || "")
        .trim()
        .split(/\r?\n/)[0]
        ?.trim() || "gh";
    let authenticated = false;
    try {
      await runGitProgram(exec, "gh", ["auth", "status"], {
        signal,
        timeoutMs: 5000,
      });
      authenticated = true;
    } catch {
      authenticated = false;
    }
    return { available: true, authenticated, version };
  } catch {
    return { available: false, authenticated: false, version: "" };
  }
}

function inferFolderName(repoSpec) {
  const cleaned = String(repoSpec || "")
    .trim()
    .replace(/\.git$/i, "")
    .replace(/[\\/]+$/, "");
  const segment =
    cleaned
      .split(/[/:\\]/)
      .filter(Boolean)
      .pop() || "";
  return segment.trim();
}

function validateFolderName(rawFolderName, fallback) {
  const candidate = String(rawFolderName || "").trim() || fallback;
  if (
    !candidate ||
    candidate === "." ||
    candidate === ".." ||
    INVALID_FOLDER_CHARS.test(candidate)
  ) {
    throw new Error("目标目录名不合法，请指定不含路径分隔符的目录名。");
  }
  return candidate;
}

/**
 * 校验父目录与最终落盘路径，检测目标目录是否已存在（绝不覆盖已有内容）。
 */
export async function resolveCloneTarget({ repo, parentDir, folderName = "" }) {
  const repoSpec = String(repo || "").trim();
  if (!repoSpec || repoSpec.startsWith("-")) {
    throw new Error("请输入 GitHub 仓库（如 owner/repo 或完整仓库地址）。");
  }

  const rawParent = String(parentDir || "").trim();
  if (!rawParent || !isAbsolute(rawParent)) {
    throw new Error("请选择有效的本地父目录绝对路径。");
  }
  const canonicalParent = await realpath(rawParent).catch(() => {
    throw new Error(`本地父目录不存在或无法访问：${rawParent}`);
  });
  const parentStat = await stat(canonicalParent).catch(() => null);
  if (!parentStat || !parentStat.isDirectory()) {
    throw new Error(`所选存放位置不是目录：${canonicalParent}`);
  }

  const finalFolderName = validateFolderName(folderName, inferFolderName(repoSpec));
  const targetPath = resolve(join(canonicalParent, finalFolderName));

  let exists;
  let isGitRepo = false;
  try {
    await lstat(targetPath);
    exists = true;
    isGitRepo = Boolean(await inspectGitRepo(targetPath).catch(() => null));
  } catch {
    exists = false;
  }

  return {
    repo: repoSpec,
    parentDir: canonicalParent,
    folderName: finalFolderName,
    targetPath,
    exists,
    isGitRepo,
  };
}

function formatCloneError(error, usedGh) {
  if (error?.name === "AbortError" || error?.code === "ABORT_ERR") {
    return "克隆已取消。";
  }
  if (error?.code === "ENOENT") {
    return usedGh
      ? "未找到本机 gh 命令，请安装 GitHub CLI。"
      : "未找到本机 git 命令，请确认已安装 Git。";
  }
  const raw = String(error?.stderr || error?.message || "").trim();
  if (/gh auth login|not logged into/i.test(raw)) {
    return "GitHub CLI 尚未登录，请先运行 gh auth login。";
  }
  if (/Repository not found|Could not resolve to a Repository/i.test(raw)) {
    return "未找到该仓库，或需要登录访问权限（私有仓库请先运行 gh auth login）。";
  }
  if (/Authentication failed|could not read Username/i.test(raw)) {
    return "仓库需要身份认证，请先运行 gh auth login 后重试。";
  }
  if (/Could not resolve host|Failed to connect|unable to access/i.test(raw)) {
    return "无法连接到 GitHub，请检查网络连接或代理设置后重试。";
  }
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return (lines.slice(-2).join(" ") || "克隆失败，请检查仓库地址和网络状态。").slice(0, 300);
}

/**
 * 优先委托本机已登录的 `gh repo clone`；若 `gh` 未安装或未登录，则回退 `git clone` 支持公开仓库。
 */
export async function runClone(exec, repoSpec, targetPath, signal) {
  signal?.throwIfAborted();
  const gh = await detectGhCli(exec, signal);
  const useGh = gh.available && gh.authenticated;
  const gitTarget = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/.test(repoSpec)
    ? `https://github.com/${repoSpec.replace(/\.git$/i, "")}.git`
    : repoSpec;

  const staging = await mkdtemp(join(dirname(targetPath), ".moon-clone-"));
  const destination = join(staging, "repo");
  const command = useGh ? "gh" : "git";
  const args = useGh
    ? ["repo", "clone", repoSpec, destination]
    : ["clone", "--", gitTarget, destination];

  try {
    await runGitProgram(exec, command, args, { signal });
    signal?.throwIfAborted();
    if (
      await lstat(targetPath).catch((error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      })
    )
      throw new Error("目标目录已存在，已保留原内容。");
    await rename(destination, targetPath);
  } catch (error) {
    throw new Error(formatCloneError(error, useGh), { cause: error });
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 3 });
  }
}
