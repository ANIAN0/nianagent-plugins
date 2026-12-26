import { isResourceRef } from "../../workbench-shared/src/resource-ref.mjs";
import { gitReposCapabilityOperations, repoToResourceRef } from "./resource-contract.mjs";
import lockfile from "proper-lockfile";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { normalizeTags, normalizeNote } from "./scanner.mjs";
import { agentTools } from "./agent-tools.mjs";
import { toolSpecifications, READ_ONLY_TOOLS } from "./tool-catalog.mjs";
import { createToolRegistry, formatToolResult, formatToolError } from "@moon/plugin-app-kit/tools.mjs";
import { compareUpstream } from "./upstream.mjs";
import { redactSensitive } from "@moon/plugin-app-kit/redact.mjs";
import { detectGhCli, resolveCloneTarget, runClone } from "./clone.mjs";
import { gitReposOperations } from "./contract.mjs";
import { normalizeProjectId, resolveProjectRef, resolveRepoProject } from "./project-association.mjs";
import { clampDepth, DEFAULT_SCAN_DEPTH, pathKey } from "./scanner.mjs";
import { createRepoStore } from "./store.mjs";

function toCompactRepo(repo) {
  const projectId = normalizeProjectId(repo.projectId);
  return {
    id: repo.id,
    name: repo.name,
    path: repo.path,
    ownerRepo: repo.ownerRepo,
    remoteUrl: repo.remoteUrl,
    branch: repo.branch,
    tags: repo.tags,
    note: repo.note,
    projectId,
    available: repo.available,
  };
}

export async function activate(host) {
  const config = {
    defaultScanDepth: clampDepth(host.configuration?.defaultScanDepth, DEFAULT_SCAN_DEPTH),
    readOnly: Boolean(host.configuration?.readOnly),
  };

  const store = createRepoStore(host.directory, readProjects);
  let closed = false;
  let frozen = false;
  const lifecycle = new AbortController();
  let cachedSummary = {
    rootCount: 0,
    repoCount: 0,
    tagCount: 0,
  };

  const ensureAvailable = () => {
    if (closed) throw new Error("本地 Git 仓库插件已停用。");
    if (frozen) throw new Error("Moon 正在维护，本地 Git 仓库插件暂不接受新请求。");
  };

  const refreshCachedSummary = async (signal) => {
    try {
      const snapshot = await store.readSnapshot(signal);
      cachedSummary = {
        rootCount: snapshot.roots.length,
        repoCount: snapshot.repos.filter((repo) => repo.available).length,
        tagCount: snapshot.tags.length,
      };
    } catch {
      /* Keep last known summary. */
    }
  };

  await refreshCachedSummary(lifecycle.signal);

  const notifyChanged = async (reason, signal) => {
    await refreshCachedSummary(signal);
    host.emit?.("catalog-changed", { reason });
  };

  async function readProjects(signal) {
    signal?.throwIfAborted();
    if (typeof host.projects?.list !== "function") return { projects: [], projectsError: null };
    try {
      const rows = await host.projects.list(signal);
      signal?.throwIfAborted();
      if (!Array.isArray(rows)) throw new Error("项目列表格式错误。");
      const projects = rows.map((p) => ({
        id: p.id,
        aliases: p.aliases ?? [],
        workspaceId: p.workspaceId,
        name: p.metadata?.label || p.name || p.path || p.id,
        path: p.path,
        available: Boolean(p.available),
      }));
      return { projects, projectsError: null };
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.name === "AbortError") throw error;
      return { projects: [], projectsError: redactSensitive(error?.message || "项目读取失败。") };
    }
  }

  async function checkProject(raw, signal) {
    const id = normalizeProjectId(raw);
    if (!id) return { projectId: raw === undefined ? undefined : "", projects: [] };
    const { projects, projectsError } = await readProjects(signal);
    if (projectsError) throw Object.assign(new Error(projectsError), { status: 503 });
    const project = resolveProjectRef(id, projects);
    if (!project)
      throw Object.assign(new Error("关联项目已失效，请重新选择项目或取消关联后登记。"), { status: 409 });
    return { projectId: project.id, projects };
  }

  async function registerRepo(input, signal) {
    const { projectId, projects } = await checkProject(input.projectId, signal);
    return store.addRepo({ ...input, projectId }, signal, projects);
  }

  const cloneOnce = async ({ tags = [], note = "", projectId }, signal, target) => {
    if (target.exists) {
      const snapshot = await store.readSnapshot(signal);
      const targetKey = pathKey(target.targetPath);
      const identity = (url) =>
        url
          .replace(/^(https?|ssh):\/\//i, "")
          .replace(/\/+$/, "")
          .replace(/\.git$/i, "");
      const mismatch = target.isGitRepo && identity(target.requested) !== identity(target.actual);
      const existing = snapshot.repos.find((item) => pathKey(item.path) === targetKey) || null;
      return {
        outcome: "exists",
        repoSpec: target.repo,
        targetPath: target.targetPath,
        isGitRepo: target.isGitRepo,
        alreadyIndexed: Boolean(existing),
        repo: existing,
        message:
          (mismatch ? "来源不一致或无法核实，请确认现有仓库后再登记。" : "") +
          "请求来源 " +
          target.requested +
          "，现有仓库来源 " +
          target.actual +
          "。" +
          (existing
            ? "目标目录已存在且已在仓库列表中，已保留原有内容。"
            : target.isGitRepo
              ? "目标目录已存在且本身是 Git 仓库，已保留原有内容；可直接将该目录登记到列表。"
              : "目标目录已存在且不是 Git 仓库，已保留原有内容；请更换目录名或存放位置。"),
      };
    }

    await runClone(host.processes.exec, target.repo, target.targetPath, signal);

    try {
      const res = await registerRepo({ path: target.targetPath, tags, note, projectId }, signal);
      await notifyChanged("repo-cloned", signal);
      return {
        outcome: "cloned",
        repoSpec: target.repo,
        targetPath: res.repo.path,
        isGitRepo: true,
        alreadyIndexed: !res.created,
        repo: res.repo,
        message: "仓库已克隆并自动登记到列表。",
      };
    } catch (error) {
      const detail = redactSensitive(error instanceof Error ? error.message : String(error));
      return {
        outcome: "cloned_but_register_failed",
        repoSpec: target.repo,
        targetPath: target.targetPath,
        isGitRepo: true,
        alreadyIndexed: false,
        repo: null,
        message: `仓库已克隆到本地，但登记失败（${detail}）。可直接补登记该路径，无需重新下载。`,
      };
    }
  };

  const tasks = new Map();
  async function exclusive(path, signal, action) {
    const file = join(host.directory, "git-" + createHash("sha256").update(pathKey(path)).digest("hex"));
    const release = await lockfile.lock(file, { realpath: false }).catch((e) => {
      if (e.code === "ELOCKED") throw new Error("该仓库正在执行其他任务，请稍后再试。");
      throw e;
    });
    try {
      signal.throwIfAborted();
      return await action();
    } finally {
      await release();
    }
  }
  const executeCloneRepo = async (input, signal, resolved) => {
    if (!resolved) {
      const { projectId } = await checkProject(input.projectId, signal);
      input = { ...input, projectId };
    }
    const target = resolved ?? (await resolveCloneTarget(input));
    normalizeTags(input.tags);
    normalizeNote(input.note);
    return exclusive(target.targetPath, signal, async () => {
      const current = await resolveCloneTarget(input);
      if (pathKey(current.targetPath) !== pathKey(target.targetPath))
        throw new Error("克隆目录已变化，请重新选择。");
      return cloneOnce(input, signal, current);
    });
  };
  async function syncRepo(repo, expected, signal, view) {
    return exclusive(repo.path, signal, async () => {
      const current = await store.getRepo({ id: repo.id }, signal);
      if (!current.available || pathKey(current.path) !== pathKey(repo.path))
        throw new Error("仓库路径已变化，请重新检查。");
      const result = await compareUpstream(host.processes.exec, repo, expected, signal, () => {
        view.cancellable = false;
        view.message = "正在快进，请等待完成";
      });
      await store.recordBranch(repo.id, result.branch);
      return result;
    });
  }

  function startTask(kind, path, repoId, input, action, announce = true) {
    ensureAvailable();
    const key = pathKey(path);
    if (tasks.get(key)?.view.running) throw new Error("该仓库已有任务。");
    const view = {
      tip: "",
      head: "",
      cancellable: true,
      kind,
      path,
      repoId,
      running: true,
      message: !announce ? "等待检查" : { clone: "正在克隆", check: "正在检查上游", pull: "正在拉取" }[kind],
      branch: "",
      upstream: "",
      ahead: 0,
      behind: 0,
      canPull: false,
      checkedAt: "",
      recover: false,
      tags: input.tags || [],
      note: input.note || "",
      projectId: input.projectId || "",
    };
    const handle = host.tasks.run({
      key,
      kind,
      initialMessage: view.message,
      safeSummary: view.message,
      execute: ({ signal }) => action(signal, view),
    });
    view.id = handle.id;
    const entry = { view, handle };
    void handle.done.then((snapshot) => {
      view.running = false;
      view.cancellable = false;
      if (snapshot.phase === "done") Object.assign(view, snapshot.result);
      else view.message = snapshot.phase === "cancelled" ? "任务已取消" : snapshot.error;
      for (const [previousKey, entry] of tasks) {
        if (
          entry.view.kind === "clone" &&
          !entry.view.running &&
          !entry.view.recover &&
          !host.tasks.get(entry.handle.id)
        )
          tasks.delete(previousKey);
      }
      host.emit?.("catalog-changed", { reason: "task-ended" });
    });
    tasks.set(key, entry);
    if (announce) host.emit?.("catalog-changed", { reason: "task-started" });
    return { ...view };
  }

  async function startSync(kind, input, signal) {
    const repo = await store.getRepo({ id: input.id }, signal);
    if (!repo.available) throw new Error("本地仓库不可用。");
    const previous = tasks.get(pathKey(repo.path))?.view;
    if (
      kind === "pull" &&
      (!previous?.canPull || previous.id !== input.checkId || previous.repoId !== repo.id)
    ) {
      throw new Error("请先检查当前仓库的上游状态。");
    }
    return startTask(kind, repo.path, repo.id, {}, (signal, view) =>
      syncRepo(repo, kind === "pull" ? previous : null, signal, view),
    );
  }
  const runners = {
    list_repos: async (input, _ctx, signal) => {
      const { projects, projectsError } = await readProjects(signal);
      if (input.projectId && projectsError) throw new Error(projectsError);
      const result = await store.listRepos({ ...input, projects }, signal);
      return {
        total: result.total,
        truncated: result.truncated,
        repos: result.repos.map(toCompactRepo),
        availableTags: result.availableTags,
      };
    },
    list_tags: async (input, _ctx, signal) => store.listTags(input, signal),
    get_repo: async (input, _ctx, signal) => {
      if (!input.id && !input.name && !input.ownerRepo && !input.path) {
        throw new Error("请至少提供 id、name、ownerRepo 或 path 之一。");
      }
      const repo = await store.getRepo(input, signal);
      return toCompactRepo(repo);
    },
    list_roots: async (_input, _ctx, signal) => {
      const snapshot = await store.readSnapshot(signal);
      return {
        roots: snapshot.roots,
        totalRepos: snapshot.repos.filter((repo) => repo.available).length,
        lastScannedAt: snapshot.lastScannedAt,
      };
    },
    scan_repos: async (input, _ctx, signal) => {
      const res = await store.scan(input, signal);
      await notifyChanged("scan", signal);
      return res;
    },
    set_repo_tags: async (input, _ctx, signal) => {
      if (!input.id && !input.name && !input.ownerRepo && !input.path) {
        throw new Error("请至少提供 id、name、ownerRepo 或 path 之一以定位仓库。");
      }
      if (input.tags === undefined && input.note === undefined && input.projectId === undefined) {
        throw new Error("请至少提供 tags、note 或 projectId 之一。");
      }
      const res = await store.updateRepo(
        {
          id: input.id,
          name: input.name,
          ownerRepo: input.ownerRepo,
          path: input.path,
          tags: input.tags,
          tagMode: input.mode || "replace",
          note: input.note,
          projectId: (await checkProject(input.projectId, signal)).projectId,
        },
        signal,
      );
      await notifyChanged("repo-updated", signal);
      return { repo: toCompactRepo(res.repo) };
    },
    add_root: async (input, _ctx, signal) => {
      const res = await store.addRoot(
        {
          path: input.path,
          maxDepth: input.maxDepth ?? config.defaultScanDepth,
          scanNow: true,
        },
        signal,
      );
      await notifyChanged("root-added", signal);
      return res;
    },
    add_repo: async (input, _ctx, signal) => {
      const res = await registerRepo(input, signal);
      await notifyChanged("repo-added", signal);
      return { repo: toCompactRepo(res.repo), created: res.created };
    },
    clone_repo: async (input, _ctx, signal) => {
      const res = await executeCloneRepo(input, signal);
      return {
        ...res,
        repo: res.repo ? toCompactRepo(res.repo) : null,
      };
    },
  };
  const toolSpecs = toolSpecifications.map((spec) => ({
    ...spec,
    run: runners[spec.name],
  }));

  const { tools, sharedTools } = createToolRegistry(
    toolSpecs.map((spec) => {
      const readOnly = READ_ONLY_TOOLS.has(spec.name);
      return {
        name: spec.name,
        description: spec.description,
        inputSchema: spec.inputSchema,
        shareable: spec.shareable !== false,
        annotations: {
          readOnlyHint: readOnly,
          destructiveHint: false,
          idempotentHint: readOnly || spec.name === "scan_repos",
          openWorldHint: Boolean(spec.openWorld),
        },
        summarize: ({ phase, input, result }) => {
          if (phase === "input") {
            const keys = input && typeof input === "object" ? Object.keys(input) : [];
            return `${spec.name}(${keys.join(",")})`;
          }
          return result?.isError ? `${spec.name}:error` : `${spec.name}:ok`;
        },
        execute: async (input, ctx, signal) => {
          try {
            ensureAvailable();
            if (!readOnly && config.readOnly) {
              throw new Error("本地 Git 仓库插件当前处于只读模式，已拒绝写入操作。");
            }
            const combined = signal ? AbortSignal.any([lifecycle.signal, signal]) : lifecycle.signal;
            combined.throwIfAborted();
            const payload = await spec.run(input || {}, ctx || {}, combined);
            return formatToolResult(payload);
          } catch (error) {
            return formatToolError(error);
          }
        },
      };
    }),
  );

  let cliProbe;
  let probeExpiresAt = 0;
  function probeCli() {
    if (!cliProbe || Date.now() >= probeExpiresAt) {
      probeExpiresAt = Infinity;
      cliProbe = detectGhCli(host.processes.exec, lifecycle.signal).finally(() => {
        probeExpiresAt = Date.now() + 30000;
      });
    }
    return cliProbe;
  }
  const buildStatus = async (signal) => {
    const [{ projects, projectsError }, gh] = await Promise.all([readProjects(signal), probeCli()]);
    const snapshot = await store.readSnapshot(signal, projects);
    const indexed = new Map(snapshot.repos.map((repo) => [repo.id, repo]));
    for (const [key, { view }] of tasks) {
      const repo = indexed.get(view.repoId);
      if (
        !view.running &&
        view.repoId &&
        (!repo || (view.checkedAt && (!repo.available || repo.branch !== view.branch)))
      )
        tasks.delete(key);
    }
    cachedSummary = {
      rootCount: snapshot.roots.length,
      repoCount: snapshot.repos.filter((repo) => repo.available).length,
      tagCount: snapshot.tags.length,
    };
    return {
      defaultScanDepth: config.defaultScanDepth,
      readOnly: config.readOnly,
      tasks: Array.from(tasks.values(), (entry) => ({ ...entry.view })),
      ghAvailable: gh.available,
      ghAuthenticated: gh.authenticated,
      ghVersion: gh.version,
      lastScannedAt: snapshot.lastScannedAt,
      roots: snapshot.roots,
      repos: snapshot.repos.map((repo) => {
        const { projectId, matchType } = resolveRepoProject(repo, projects);
        return {
          ...repo,
          projectId: matchType === "explicit" ? projectId : repo.projectId,
          resolvedProjectId: projectId,
          projectMatchType: matchType,
        };
      }),
      tags: snapshot.tags,
      projects: projects.map(({ workspaceId, ...project }) => ({
        ...project,
        aliases: [
          ...new Set(
            [...project.aliases, workspaceId].filter(
              (id) => id && resolveProjectRef(id, projects)?.id === project.id,
            ),
          ),
        ],
      })),
      projectsError,
      tools: agentTools.describeTools(config.readOnly),
    };
  };

  function resourceOperation(name) {
    return {
      ...gitReposCapabilityOperations[name],
      async execute({ ref, refs, purpose }, _context, signal) {
        ensureAvailable();
        const status = await buildStatus(signal);
        const resolve = (ref) => {
          const base = { ref, purpose };
          if (
            !isResourceRef(ref) ||
            ref.provider !== "git-repos" ||
            !["git-repo", "project", "workspace"].includes(ref.kind)
          )
            return { ...base, status: "error", message: "仓库引用不匹配。" };
          const repo = ref.kind === "git-repo";
          if (!repo && status.projectsError)
            return { ...base, status: "error", message: status.projectsError };
          const item = repo
            ? status.repos.find((r) => r.id === ref.id)
            : (status.projects.find((p) => p.id === ref.id) ??
              status.projects.find((p) => p.aliases.includes(ref.id)));
          if (!item?.available) return { ...base, status: "missing" };
          const next = repo
            ? repoToResourceRef(item)
            : { version: 1, provider: "git-repos", kind: "project", id: item.id };
          if (ref.revision && ref.revision !== next.revision) return { ...base, status: "modified" };
          const query = new URLSearchParams(repo ? { repoId: item.id } : { projectId: item.id });
          return {
            ...base,
            ref: next,
            status: "available",
            path: item.path,
            url: "/git-repos?" + query,
            meta: { projectId: repo ? item.resolvedProjectId : item.id },
          };
        };
        return refs ? { items: refs.map(resolve) } : resolve(ref);
      },
    };
  }

  const businessState = () => {
    const suffix = config.readOnly ? "（只读）" : "";
    if (cachedSummary.repoCount === 0 && cachedSummary.rootCount === 0) {
      return `尚未配置扫描目录${suffix}`;
    }
    return `已索引 ${cachedSummary.repoCount} 个仓库 · ${cachedSummary.tagCount} 个标签${suffix}`;
  };

  const operation = (name, action) => ({
    ...gitReposOperations[name],
    execute: async (input, _context, signal) => {
      ensureAvailable();
      const combined = signal ? AbortSignal.any([lifecycle.signal, signal]) : lifecycle.signal;
      return { value: await action(input || {}, combined) };
    },
  });

  return {
    tools,
    sharedTools,
    operations: {
      resourceResolve: resourceOperation("resourceResolve"),
      resourceResolveMany: resourceOperation("resourceResolveMany"),
      status: operation("status", (_input, signal) => buildStatus(signal)),
      pickDirectory: operation("pickDirectory", async (_input, signal) => {
        if (typeof host.workspaces?.pickDirectory !== "function") {
          throw new Error("系统目录选择器需要 Moon 桌面宿主。");
        }
        const path = await host.workspaces.pickDirectory(signal);
        return { path: typeof path === "string" ? path : null };
      }),
      addRoot: operation("addRoot", async (input, signal) => {
        const res = await store.addRoot(
          {
            path: input.path,
            maxDepth: input.maxDepth ?? config.defaultScanDepth,
            scanNow: input.scanNow !== false,
          },
          signal,
        );
        await notifyChanged("root-added", signal);
        return res;
      }),
      removeRoot: operation("removeRoot", async (input, signal) => {
        if (input.removeRepos) {
          const { repos } = await store.readSnapshot(signal);
          if (
            repos.some(
              (repo) =>
                repo.source === "scan" &&
                repo.rootIds.length === 1 &&
                repo.rootIds[0] === input.id &&
                tasks.get(pathKey(repo.path))?.view.running,
            )
          )
            throw new Error("请等待关联仓库任务结束后再移除索引。");
        }
        const res = await store.removeRoot(
          {
            id: input.id,
            stamp: input.stamp,
            removeRepos: Boolean(input.removeRepos),
          },
          signal,
        );
        await notifyChanged("root-removed", signal);
        return res;
      }),
      scan: operation("scan", async (input, signal) => {
        const res = await store.scan({ rootId: input.rootId || "" }, signal);
        await notifyChanged("scan", signal);
        return res;
      }),
      addRepo: operation("addRepo", async (input, signal) => {
        const res = await registerRepo(input, signal);
        const entry = tasks.get(pathKey(res.repo.path));
        if (entry?.view.recover)
          Object.assign(entry.view, {
            recover: false,
            repoId: res.repo.id,
            message: "已登记",
          });
        await notifyChanged("repo-added", signal);
        return res;
      }),
      removeRepo: operation("removeRepo", async (input, signal) => {
        const repo = await store.getRepo(input, signal);
        const key = pathKey(repo.path);
        const task = tasks.get(key);
        if (task?.view.repoId === input.id && task.view.running && task.view.cancellable)
          task.handle.cancel();
        const res = await store.removeRepo({ id: input.id }, signal);
        if (task?.view.repoId === input.id) {
          // Keep tracking an in-flight fast-forward until Git finishes writing.
          const forget = () => {
            if (tasks.get(key) === task) tasks.delete(key);
          };
          if (task.view.running) void task.handle.done.then(forget, forget);
          else forget();
        }
        await notifyChanged("repo-removed", signal);
        return res;
      }),
      updateRepo: operation("updateRepo", async (input, signal) => {
        const res = await store.updateRepo(
          {
            id: input.id,
            tags: input.tags,
            expected: input.expected,
            tagMode: "replace",
            note: input.note,
            projectId: (await checkProject(input.projectId, signal)).projectId,
          },
          signal,
        );
        await notifyChanged("repo-updated", signal);
        return res;
      }),
      startClone: operation("startClone", async (input, signal) => {
        const { projectId } = await checkProject(input.projectId, signal);
        input = { ...input, projectId };
        const target = await resolveCloneTarget(input);
        normalizeTags(input.tags);
        normalizeNote(input.note);
        return startTask("clone", target.targetPath, "", input, async (signal) => {
          const result = await executeCloneRepo(input, signal, target);
          return {
            message: result.message,
            repoId: result.repo?.id || "",
            recover: result.isGitRepo && !result.repo && result.outcome !== "cloned",
          };
        });
      }),
      checkAllUpdates: operation("checkAllUpdates", async (_input, signal) => {
        const snapshot = await store.readSnapshot(signal);
        let tail = Promise.resolve();
        let accepted = 0;
        for (const repo of snapshot.repos) {
          const key = pathKey(repo.path);
          if (!repo.available || tasks.get(key)?.view.running) continue;
          const previous = tail;
          startTask(
            "check",
            repo.path,
            repo.id,
            {},
            async (taskSignal, view) => {
              await new Promise((resolve, reject) => {
                const stop = () => reject(taskSignal.reason);
                taskSignal.throwIfAborted();
                taskSignal.addEventListener("abort", stop, { once: true });
                previous.then(() => {
                  taskSignal.removeEventListener("abort", stop);
                  resolve();
                });
              });
              taskSignal.throwIfAborted();
              view.message = "正在检查上游";
              return syncRepo(repo, null, taskSignal, view);
            },
            false,
          );
          tail = Promise.all([previous, tasks.get(key).handle.done]).then(() => undefined);
          accepted++;
        }
        if (accepted) host.emit?.("catalog-changed", { reason: "checks-started" });
        return { accepted };
      }),
      checkUpdates: operation("checkUpdates", (input, signal) => startSync("check", input, signal)),
      pullUpdates: operation("pullUpdates", (input, signal) => startSync("pull", input, signal)),
      cancelTask: operation("cancelTask", ({ id }) => {
        const entry = Array.from(tasks.values()).find((item) => item.view.id === id);
        if (!entry?.view.running || !entry.view.cancellable)
          throw new Error("任务已结束或已进入不可中断阶段，请刷新。");
        entry.view.message = "正在取消";
        entry.view.cancellable = false;
        entry.handle.cancel();
        return { accepted: true };
      }),
      cloneRepo: operation("cloneRepo", (input, signal) => executeCloneRepo(input, signal)),
    },
    status: businessState,
    quiesce() {
      frozen = true;
    },
    resume() {
      frozen = false;
    },
    async close() {
      closed = true;
      frozen = true;
      lifecycle.abort();
      for (const { view, handle } of tasks.values()) if (view.running && view.cancellable) handle.cancel();
      await Promise.all(Array.from(tasks.values(), (entry) => entry.handle.done));
    },
  };
}
