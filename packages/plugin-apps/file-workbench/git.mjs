import { resolve } from "node:path";
export function createGitOperations(exec) {
  async function git(cwd, args, signal, different = false) {
    let stdout;
    try {
      const result = await exec({
        binary: "git",
        args: ["--no-pager", "--no-optional-locks", "--literal-pathspecs", ...args],
        cwd,
        signal,
        encoding: "buffer",
        timeoutMs: 15000,
        maxStdoutBytes: 4 * 1024 * 1024,
        env: { GIT_OPTIONAL_LOCKS: "0" },
      });
      if (result.code !== 0 && !(different && result.code === 1)) throw new Error();
      stdout = result.stdout;
    } catch (error) {
      signal?.throwIfAborted();
      throw new Error(
        error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
          ? "Git结果超过当前显示上限，请使用外部Git工具查看。"
          : "Git当前状态无法读取，请确认仓库和Git程序可用后刷新。",
        { cause: error },
      );
    }
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(stdout);
    } catch {
      throw new Error("Git结果含非UTF-8内容，当前不能完整显示，请使用外部Git工具查看。");
    }
  }
  async function gitStatus(_input, context, signal) {
    let root;
    try {
      root = (await git(context.cwd, ["rev-parse", "--show-toplevel"], signal)).trim();
    } catch (error) {
      if (signal?.aborted) throw error;
      return { available: false, error: error.message };
    }
    const parts = (
      await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], signal)
    ).split("\0");
    const entries = [];
    for (let index = 0; index < parts.length; index++) {
      const value = parts[index];
      if (!value) continue;
      const status = value.slice(0, 2),
        path = value.slice(3);
      const previous = /[RC]/.test(status) ? parts[++index] : undefined;
      const entry = {
        name: path,
        path: resolve(root, path),
        status,
        ...(previous ? { previous } : {}),
      };
      if (status === "??") entries.push({ ...entry, stage: "untracked" });
      else {
        if (status[0] !== " ") entries.push({ ...entry, stage: "staged" });
        if (status[1] !== " ") entries.push({ ...entry, stage: "unstaged" });
      }
    }
    return { available: true, root, entries };
  }
  const samePath = (a, b) =>
    process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  async function gitDiff({ path, stage }, context, signal) {
    const status = await gitStatus({}, context, signal);
    if (!status.available) throw new Error(status.error);
    const normalized = resolve(status.root, path);
    const item = status.entries.find(
      (entry) => entry.stage === stage && (entry.path === path || samePath(entry.path, normalized)),
    );
    if (!item) throw new Error("此项Git状态已变化，请刷新当前仓库。");
    const options = ["--no-ext-diff", "--no-textconv", "--no-color", "--unified=3"];
    const emptyTarget = process.platform === "win32" ? "NUL" : "/dev/null";
    const patch =
      stage === "untracked"
        ? await git(
            status.root,
            ["diff", "--no-index", ...options, "--", emptyTarget, item.name],
            signal,
            true,
          )
        : await git(
            status.root,
            [
              "diff",
              ...options,
              ...(stage === "staged" ? ["--cached"] : []),
              "--",
              item.name,
              ...(item.previous ? [item.previous] : []),
            ],
            signal,
          );
    return { patch, path: item.path, stage, root: status.root };
  }

  return { gitStatus, gitDiff };
}
