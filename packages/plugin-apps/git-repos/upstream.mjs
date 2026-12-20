import { access, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { pathKey } from "./scanner.mjs";
import { runGitProgram } from "./git-process.mjs";

export async function compareUpstream(exec, repo, expected, signal, onMerge) {
  const git = (...args) => runGitProgram(exec, "git", args, { cwd: repo.path, signal });
  const top = await git("rev-parse", "--show-toplevel");
  if (pathKey(await realpath(top)) !== pathKey(repo.path))
    throw new Error("原路径已不再是该仓库。");
  const tracking = async () => {
    const head = await git("rev-parse", "--abbrev-ref", "HEAD");
    if (head === "HEAD") throw new Error("当前未检出本地分支。");
    const fields = await git(
      "for-each-ref",
      "--format=%(refname)%09%(upstream)%09%(upstream:remotename)%09%(upstream:remoteref)",
      "refs/heads/" + head,
    );
    const [ref, upstream, remote, source] = fields.split("\t");
    if (ref !== "refs/heads/" + head || !upstream || !remote || !source)
      throw new Error("当前分支没有配置上游。");
    return { branch: head, upstream, remote, source };
  };
  const before = await tracking();
  if (expected && (expected.branch !== before.branch || expected.upstream !== before.upstream)) {
    throw new Error("分支或上游已经改变，请重新检查更新。");
  }
  if (before.remote !== ".") {
    if (!before.upstream.startsWith("refs/remotes/"))
      throw new Error("当前上游使用自定义本地引用，请在 Git 客户端更新。");
    await git(
      "fetch",
      "--no-tags",
      "--no-recurse-submodules",
      "--no-write-fetch-head",
      "--",
      before.remote,
      "+" + before.source + ":" + before.upstream,
    );
  }
  const counts = async () => {
    const head = await git("rev-parse", "--verify", "HEAD");
    const tip = await git("rev-parse", "--verify", before.upstream + "^{commit}");
    const [ahead, behind] = (await git("rev-list", "--left-right", "--count", head + "..." + tip))
      .split(/\s+/)
      .map(Number);
    return { head, tip, ahead, behind };
  };
  const ensureSameBranch = async () => {
    const now = await tracking();
    if (Object.keys(before).some((key) => now[key] !== before[key]))
      throw new Error("检查期间切换了分支或上游，请重新检查。");
  };
  await ensureSameBranch();
  let { head, tip, ahead, behind } = await counts();
  let canPull = behind > 0 && ahead === 0;
  let message =
    behind && ahead
      ? "已分叉，请在 Git 客户端处理"
      : behind
        ? "上游有 " + behind + " 个新提交"
        : ahead
          ? "本地领先 " + ahead + " 个提交"
          : "已是最新";
  if (canPull) {
    const dirty = await git(
      "status",
      "--porcelain",
      "--untracked-files=normal",
      "--ignore-submodules=none",
    );
    const gitDir = await git("rev-parse", "--absolute-git-dir");
    const unfinished = await Promise.all(
      [
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-merge",
        "rebase-apply",
        "sequencer",
        "BISECT_START",
      ].map(async (name) => {
        try {
          await access(resolve(gitDir, name));
          return true;
        } catch (e) {
          if (e.code === "ENOENT") return false;
          throw e;
        }
      }),
    );
    if (dirty || unfinished.some(Boolean)) {
      canPull = false;
      message += dirty ? "，请先处理本地修改" : "，请先完成当前 Git 操作";
    }
  }
  if (expected && (expected.head !== head || expected.tip !== tip)) {
    canPull = false;
    message = "本地或上游提交已变化，请重新检查更新。";
  }
  if (expected && canPull) {
    await ensureSameBranch();
    // Once Git starts updating the worktree, let its transaction finish.
    if (
      (await git("rev-parse", "--verify", "HEAD")) !== head ||
      (await git("rev-parse", "--verify", before.upstream)) !== tip
    )
      throw new Error("提交发生变化，请重新检查。");
    signal.throwIfAborted();
    onMerge();
    await runGitProgram(
      exec,
      "git",
      [
        "-c",
        "merge.autoStash=false",
        "merge",
        "--ff-only",
        "--no-autostash",
        "--no-overwrite-ignore",
        tip,
      ],
      { cwd: repo.path, onQuiesce: "keep" },
    );
    ({ head, tip, ahead, behind } = await counts());
    canPull = false;
    message = behind ? "已快进，请重新检查上游" : "已拉取最新代码";
  }
  return {
    tip,
    head,
    branch: before.branch,
    upstream: before.upstream,
    ahead,
    behind,
    canPull,
    message,
    checkedAt: new Date().toISOString(),
  };
}
