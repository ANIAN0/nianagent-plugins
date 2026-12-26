import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import lockfile from "proper-lockfile";
import { replaceJson, withAcquiredLock } from "@moon/workbench-shared/atomic-file.mjs";
import {
  checkPathAvailable,
  clampDepth,
  DEFAULT_SCAN_DEPTH,
  inspectGitRepo,
  normalizeNote,
  normalizeTag,
  normalizeTags,
  pathKey,
  scanRootDirectory,
} from "./scanner.mjs";

import { normalizeProjectId, resolveProjectRef, resolveRepoProject } from "./project-association.mjs";

const CATALOG_VERSION = 2;

function normalizeRepoRecord(repo, projects = []) {
  const { workspaceId, ...record } = repo;
  const id = normalizeProjectId(repo.projectId || workspaceId);
  return { ...record, projectId: resolveProjectRef(id, projects)?.id ?? id };
}

function rootSummary(doc, root) {
  const linked = doc.repos.filter((repo) => repo.rootIds.includes(root.id));
  const removable = linked.filter((repo) => repo.rootIds.length === 1 && repo.source === "scan");
  return {
    ...root,
    repoCount: linked.filter((repo) => repo.available).length,
    total: linked.length,
    removable: removable.length,
    stamp: createHash("sha256")
      .update(
        JSON.stringify(
          linked.map((repo) => [
            repo.id,
            repo.updatedAt,
            repo.available,
            repo.source,
            repo.rootIds,
          ]),
        ),
      )
      .digest("hex"),
  };
}
function checkScan(doc, start) {
  if (doc.change !== start.change)
    throw new Error("扫描期间索引发生变化，已放弃过期结果，请重新扫描。");
}
function ambiguity(matches) {
  throw new Error(
    "匹配到多个仓库，请指定 ID 或完整路径：" +
      matches.map((item) => item.path + " (" + item.id + ")").join("、"),
  );
}

async function readOptionalJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
}

function emptyCatalog() {
  return {
    version: CATALOG_VERSION,
    roots: [],
    repos: [],
    lastScannedAt: null,
  };
}

function validateCatalog(doc) {
  if (doc?.version !== undefined && doc.version !== CATALOG_VERSION)
    throw new Error("仓库索引版本不受支持。请移走旧 catalog.json 后重新登记扫描目录。");
  if (
    !doc ||
    typeof doc !== "object" ||
    doc.version !== CATALOG_VERSION ||
    !Array.isArray(doc.roots) ||
    !Array.isArray(doc.repos)
  ) {
    throw new Error("本地仓库索引数据损坏，请检查插件数据目录中的 catalog.json。");
  }
  return doc;
}

function sortRepos(repos) {
  return [...repos].sort((a, b) => {
    if (a.available !== b.available) return a.available ? -1 : 1;
    return a.name.localeCompare(b.name, "zh-CN", { sensitivity: "base" });
  });
}

export function buildTagSummary(repos, includeUnavailable = false) {
  const counts = new Map();
  for (const repo of repos) {
    if (!includeUnavailable && !repo.available) continue;
    for (const tag of repo.tags || []) {
      const lower = tag.toLowerCase();
      const existing = counts.get(lower);
      if (existing) existing.count += 1;
      else counts.set(lower, { tag, count: 1 });
    }
  }
  return [...counts.values()].sort(
    (a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-CN", { sensitivity: "base" }),
  );
}

export function createRepoStore(directory, readProjects) {
  const file = join(directory, "catalog.json");

  async function locked(action, signal, knownProjects) {
    await mkdir(directory, { recursive: true });
    const release = await lockfile.lock(file, {
      realpath: false,
      retries: { retries: 50, minTimeout: 20, maxTimeout: 100 },
    });
    return withAcquiredLock(release, async (committed) => {
      signal?.throwIfAborted();
      let doc = await readOptionalJson(file);
      if (doc === undefined) {
        doc = emptyCatalog();
        await replaceJson(file, doc, { signal });
        committed();
      }
      validateCatalog(doc);
      // Resolve historical IDs before any write, preserving unknown references offline.
      const linked = doc.repos.some((repo) => repo.projectId || repo.workspaceId);
      const projects = knownProjects ?? (linked && readProjects ? (await readProjects(signal)).projects : []);
      doc.repos = doc.repos.map((repo) => normalizeRepoRecord(repo, projects));
      return action(doc, async () => {
        doc.change = randomUUID();
        await replaceJson(file, doc, { signal });
        committed();
      });
    });
  }

  async function readSnapshot(signal, projects) {
    return locked((doc) => {
      const repos = sortRepos(doc.repos);
      const roots = doc.roots.map((root) => rootSummary(doc, root));
      return {
        change: doc.change,
        roots,
        repos,
        tags: buildTagSummary(repos, false),
        lastScannedAt: doc.lastScannedAt || null,
      };
    }, signal, projects);
  }

  function mergeDiscovered(doc, root, scanResult, now) {
    const byKey = new Map(doc.repos.map((repo) => [pathKey(repo.path), repo]));
    const seenKeys = new Set();
    let added = 0;
    let updated = 0;

    for (const item of scanResult.repos) {
      const key = pathKey(item.path);
      seenKeys.add(key);
      const existing = byKey.get(key);
      if (existing) {
        existing.path = item.path;
        existing.name = item.name;
        existing.remoteUrl = item.remoteUrl;
        existing.ownerRepo = item.ownerRepo;
        existing.branch = item.branch;
        existing.available = true;
        if (!existing.rootIds.includes(root.id)) existing.rootIds.push(root.id);
        existing.lastScannedAt = now;
        updated += 1;
      } else {
        const created = {
          id: randomUUID(),
          path: item.path,
          name: item.name,
          remoteUrl: item.remoteUrl,
          ownerRepo: item.ownerRepo,
          branch: item.branch,
          tags: [],
          note: "",
          projectId: "",
          source: "scan",
          rootIds: [root.id],
          available: true,
          lastScannedAt: now,
          updatedAt: now,
        };
        doc.repos.push(created);
        byKey.set(key, created);
        added += 1;
      }
    }

    let missing = 0;
    for (const key of scanResult.invalid) {
      const repo = byKey.get(key);
      if (repo) {
        repo.available = false;
        repo.lastScannedAt = now;
        missing++;
      }
    }
    if (scanResult.truncated || scanResult.errors.length) return { added, updated, missing };
    for (const repo of doc.repos) {
      if (repo.rootIds.includes(root.id) && !seenKeys.has(pathKey(repo.path))) {
        if (repo.source === "manual" || repo.rootIds.length > 1) {
          repo.rootIds = repo.rootIds.filter((id) => id !== root.id);
          continue;
        }
        repo.available = false;
        repo.lastScannedAt = now;
        missing += 1;
      }
    }

    return { added, updated, missing };
  }

  async function addRoot({ path: rawPath, maxDepth = DEFAULT_SCAN_DEPTH, scanNow = true }, signal) {
    const inputPath = String(rawPath || "").trim();
    if (!inputPath || !isAbsolute(inputPath)) {
      throw new Error("请提供有效的本机绝对目录路径。");
    }
    const canonical = await realpath(inputPath).catch(() => {
      throw new Error(`目录不存在或无法访问：${inputPath}`);
    });
    const info = await stat(canonical).catch(() => null);
    if (!info || !info.isDirectory()) {
      throw new Error(`路径不是目录：${canonical}`);
    }
    const depth = clampDepth(maxDepth);
    const start = await readSnapshot(signal);
    const scanResult = scanNow ? await scanRootDirectory(canonical, depth, signal) : null;

    return locked(async (doc, save) => {
      const now = new Date().toISOString();
      checkScan(doc, start);
      const targetKey = pathKey(canonical);
      let root = doc.roots.find((item) => pathKey(item.path) === targetKey);
      let existed = false;
      if (root) {
        existed = true;
        root.path = canonical;
        root.maxDepth = depth;
      } else {
        root = {
          id: randomUUID(),
          path: canonical,
          maxDepth: depth,
          addedAt: now,
        };
        doc.roots.push(root);
      }

      let summary = { added: 0, updated: 0, missing: 0, truncated: false };
      if (scanResult) {
        const merged = mergeDiscovered(doc, root, scanResult, now);
        summary = { ...merged, truncated: scanResult.truncated };
        doc.lastScannedAt = now;
      }
      await save();
      return {
        root: rootSummary(doc, root),
        errors: scanResult?.errors ?? [],
        existed,
        ...summary,
      };
    }, signal);
  }

  async function removeRoot({ id, removeRepos = false, stamp }, signal) {
    const targetId = String(id || "").trim();
    if (!targetId) throw new Error("缺少扫描根目录 ID。");
    return locked(async (doc, save) => {
      const index = doc.roots.findIndex((item) => item.id === targetId);
      if (index < 0) throw new Error("未找到指定的扫描根目录。");
      const [removed] = doc.roots.splice(index, 1);
      if (removeRepos && stamp !== rootSummary(doc, removed).stamp)
        throw new Error("关联仓库已变化，请重新打开确认窗口。");
      const before = doc.repos.length;
      doc.repos = doc.repos.filter((repo) => {
        if (!repo.rootIds.includes(targetId)) return true;
        repo.rootIds = repo.rootIds.filter((id) => id !== targetId);
        if (repo.rootIds.length || repo.source === "manual") return true;
        if (removeRepos) return false;
        repo.source = "manual";
        return true;
      });
      const removedRepos = before - doc.repos.length;
      await save();
      return {
        removedRoot: removed,
        removedRepos,
      };
    }, signal);
  }

  async function scan({ rootId = "", rootPath = "" } = {}, signal) {
    const snapshot = await readSnapshot(signal);
    let targets = snapshot.roots;
    if (rootId) {
      targets = targets.filter((item) => item.id === rootId);
      if (targets.length === 0) throw new Error("未找到指定的扫描根目录。");
    } else if (rootPath) {
      const key = pathKey(rootPath);
      targets = targets.filter((item) => pathKey(item.path) === key);
      if (targets.length === 0) {
        throw new Error(`未找到已配置的扫描根目录：${rootPath}`);
      }
    }

    const results = [];
    for (const root of targets) {
      signal?.throwIfAborted();
      try {
        const scanned = await scanRootDirectory(root.path, root.maxDepth, signal);
        results.push({ root, ok: true, scanned });
      } catch (error) {
        results.push({
          root,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // 同步刷新手动添加的仓库可用状态与分支/远程信息
    const manualRepos =
      !rootId && !rootPath ? snapshot.repos.filter((repo) => repo.source === "manual") : [];
    const manualChecks = [];
    for (const repo of manualRepos) {
      signal?.throwIfAborted();
      try {
        manualChecks.push({
          id: repo.id,
          info: await inspectGitRepo(repo.path),
        });
      } catch (error) {
        const code = error.cause?.code ?? error.code;
        if (code === "ENOENT" || code === "ENOTDIR") manualChecks.push({ id: repo.id, info: null });
        else
          manualChecks.push({
            id: repo.id,
            error: error.message,
            invalid: code === "INVALID_REPO",
          });
      }
    }

    return locked(async (doc, save) => {
      const now = new Date().toISOString();
      let added = 0;
      let updated = 0;
      let missing = 0;
      let truncated = false;
      checkScan(doc, snapshot);
      const errors = [];

      for (const item of results) {
        if (!item.ok) {
          errors.push({ rootPath: item.root.path, error: item.error });
          continue;
        }
        errors.push(...item.scanned.errors);
        const merged = mergeDiscovered(doc, item.root, item.scanned, now);
        added += merged.added;
        updated += merged.updated;
        missing += merged.missing;
        if (item.scanned.truncated) truncated = true;
      }

      for (const check of manualChecks) {
        const existing = doc.repos.find((repo) => repo.id === check.id);
        if (!existing) continue;
        if (check.error) {
          if (check.invalid) {
            existing.available = false;
            existing.lastScannedAt = now;
            missing++;
          }
          errors.push({ rootPath: existing.path, error: check.error });
          continue;
        }
        if (check.info) {
          existing.path = check.info.path;
          existing.name = check.info.name;
          existing.remoteUrl = check.info.remoteUrl;
          existing.ownerRepo = check.info.ownerRepo;
          existing.branch = check.info.branch;
          existing.available = true;
          existing.lastScannedAt = now;
          updated += 1;
        } else {
          existing.available = false;
          existing.lastScannedAt = now;
          missing += 1;
        }
      }

      doc.lastScannedAt = now;
      await save();
      return {
        scannedRoots: targets.length,
        totalRepos: doc.repos.length,
        availableRepos: doc.repos.filter((repo) => repo.available).length,
        added,
        updated,
        missing,
        truncated,
        errors,
        scannedAt: now,
      };
    }, signal);
  }

  async function addRepo({ path: rawPath, tags = [], note = "", projectId }, signal, projects = []) {
    const info = await inspectGitRepo(rawPath);
    if (!info) {
      throw new Error(`该目录不是 Git 仓库（未找到 .git）：${rawPath}`);
    }
    const cleanTags = normalizeTags(tags);
    const cleanNote = normalizeNote(note);
    const cleanProjectId = resolveProjectRef(projectId, projects)?.id ?? normalizeProjectId(projectId);

    return locked(async (doc, save) => {
      const now = new Date().toISOString();
      const targetKey = pathKey(info.path);
      const existing = doc.repos.find((item) => pathKey(item.path) === targetKey);
      if (existing) {
        existing.path = info.path;
        existing.name = info.name;
        existing.remoteUrl = info.remoteUrl;
        existing.ownerRepo = info.ownerRepo;
        existing.branch = info.branch;
        existing.available = true;
        existing.source = "manual";
        if (cleanTags.length > 0) {
          existing.tags = normalizeTags([...existing.tags, ...cleanTags]);
        }
        if (cleanNote && existing.note && cleanNote !== existing.note)
          throw new Error("仓库已登记且备注不同。请保留空白后登记，再通过编辑修改原备注。");
        if (cleanNote) existing.note = cleanNote;
        const previous = normalizeRepoRecord(existing, projects).projectId;
        if (previous && cleanProjectId && previous !== cleanProjectId)
          throw Object.assign(new Error("仓库已关联其他项目，请通过编辑修改关联。"), { status: 409 });
        existing.projectId = previous || cleanProjectId;
        existing.lastScannedAt = now;
        existing.updatedAt = new Date(
          Math.max(Date.now(), Date.parse(existing.updatedAt) + 1),
        ).toISOString();
        await save();
        return { repo: normalizeRepoRecord(existing), created: false };
      }

      const created = {
        id: randomUUID(),
        path: info.path,
        name: info.name,
        remoteUrl: info.remoteUrl,
        ownerRepo: info.ownerRepo,
        branch: info.branch,
        tags: cleanTags,
        note: cleanNote,
        projectId: cleanProjectId,
        source: "manual",
        rootIds: [],
        available: true,
        lastScannedAt: now,
        updatedAt: now,
      };
      doc.repos.push(created);
      await save();
      return { repo: normalizeRepoRecord(created), created: true };
    }, signal);
  }

  async function removeRepo({ id }, signal) {
    const targetId = String(id || "").trim();
    if (!targetId) throw new Error("缺少仓库 ID。");
    return locked(async (doc, save) => {
      const index = doc.repos.findIndex((item) => item.id === targetId);
      if (index < 0) throw new Error("未找到指定仓库。");
      const [removed] = doc.repos.splice(index, 1);
      await save();
      return { removed: normalizeRepoRecord(removed) };
    }, signal);
  }

  async function resolveSelector(selector) {
    const path = String(selector.path ?? "").trim();
    if (selector.id || !path || !isAbsolute(path)) return selector;
    return { ...selector, path: await realpath(path).catch(() => path) };
  }
  function findRepoInDoc(doc, selector) {
    const id = String(selector?.id || "").trim();
    if (id) {
      const byId = doc.repos.find((item) => item.id === id);
      return byId ?? null;
    }
    const rawPath = String(selector?.path || "").trim();
    if (rawPath && !isAbsolute(rawPath)) throw new Error("请提供绝对路径。");
    if (rawPath) {
      const key = pathKey(rawPath);
      const byPath = doc.repos.find((item) => pathKey(item.path) === key);
      return byPath ?? null;
    }
    const ownerRepo = String(selector?.ownerRepo || "")
      .trim()
      .toLowerCase();
    if (ownerRepo) {
      const byOwner = doc.repos.filter((item) => item.ownerRepo.toLowerCase() === ownerRepo);
      if (byOwner.length > 1) ambiguity(byOwner);
      return byOwner[0] ?? null;
    }
    const name = String(selector?.name || "")
      .trim()
      .toLowerCase();
    if (name) {
      const matches = doc.repos.filter(
        (item) => item.name.toLowerCase() === name || item.ownerRepo.toLowerCase() === name,
      );
      if (matches.length === 1) return matches[0];
      if (matches.length > 1) ambiguity(matches);
    }
    return null;
  }

  async function updateRepo(
    { id, path: rawPath, name, ownerRepo, tags, tagMode = "replace", note, projectId, expected },
    signal,
  ) {
    const selector = await resolveSelector({ id, path: rawPath, name, ownerRepo });
    return locked(async (doc, save) => {
      const repo = findRepoInDoc(doc, selector);
      if (!repo) throw new Error("未找到匹配的本地 Git 仓库。");

      if (expected !== undefined && expected !== repo.updatedAt)
        throw Object.assign(new Error("标签、备注或项目关联已变化，请对照最新内容合并后保存。"), {
          status: 409,
        });
      if (tags !== undefined) {
        const incoming = normalizeTags(tags);
        if (tagMode === "add") {
          repo.tags = normalizeTags([...repo.tags, ...incoming]);
        } else if (tagMode === "remove") {
          const drop = new Set(incoming.map((t) => t.toLowerCase()));
          repo.tags = repo.tags.filter((t) => !drop.has(t.toLowerCase()));
        } else {
          repo.tags = incoming;
        }
      }
      if (note !== undefined) {
        repo.note = normalizeNote(note);
      }
      if (projectId !== undefined) {
        repo.projectId = normalizeProjectId(projectId);
      }
      repo.updatedAt = new Date(Math.max(Date.now(), Date.parse(repo.updatedAt) + 1)).toISOString();
      await save();
      return { repo: normalizeRepoRecord(repo) };
    }, signal);
  }

  async function listRepos(
    {
      tag = "",
      tags = [],
      matchMode = "all",
      query = "",
      projectId = "",
      projects = [],
      includeUnavailable = false,
      limit = 50,
    } = {},
    signal,
  ) {
    const snapshot = await readSnapshot(signal, projects);
    const wantedTags = normalizeTags([...(tag ? [tag] : []), ...(tags || [])]).map((t) =>
      t.toLowerCase(),
    );
    const cleanQuery = String(query || "")
      .trim()
      .toLowerCase();
    const cleanProjectId = resolveProjectRef(projectId, projects)?.id ?? normalizeProjectId(projectId);
    const maxItems = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 50)));

    const filtered = snapshot.repos.filter((repo) => {
      if (!includeUnavailable && !repo.available) return false;
      if (cleanProjectId && resolveRepoProject(repo, projects).projectId !== cleanProjectId) return false;
      if (wantedTags.length > 0) {
        const repoTagSet = new Set(repo.tags.map((t) => t.toLowerCase()));
        const matched =
          matchMode === "any"
            ? wantedTags.some((t) => repoTagSet.has(t))
            : wantedTags.every((t) => repoTagSet.has(t));
        if (!matched) return false;
      }
      if (cleanQuery) {
        const haystack = [
          repo.name,
          repo.ownerRepo,
          repo.path,
          repo.branch,
          repo.note,
          repo.projectId,
          ...repo.tags,
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(cleanQuery)) return false;
      }
      return true;
    });

    return {
      total: filtered.length,
      truncated: filtered.length > maxItems,
      repos: filtered.slice(0, maxItems),
      availableTags: snapshot.tags,
    };
  }

  async function getRepo(selector, signal) {
    const resolved = await resolveSelector(selector);
    const found = await locked((doc) => findRepoInDoc(doc, resolved), signal);
    if (!found) throw new Error("未找到匹配的本地 Git 仓库。");
    const available = await checkPathAvailable(found.path);
    return {
      ...normalizeRepoRecord(found),
      available,
    };
  }

  async function listTags({ includeUnavailable = false } = {}, signal) {
    const snapshot = await readSnapshot(signal);
    return {
      tags: buildTagSummary(snapshot.repos, includeUnavailable),
      totalRepos: includeUnavailable
        ? snapshot.repos.length
        : snapshot.repos.filter((r) => r.available).length,
    };
  }

  return {
    readSnapshot,
    async recordBranch(id, branch) {
      return locked(async (doc, save) => {
        const repo = doc.repos.find((item) => item.id === id);
        if (repo && repo.branch !== branch) {
          repo.branch = branch;
          await save();
        }
      });
    },
    addRoot,
    removeRoot,
    scan,
    addRepo,
    removeRepo,
    updateRepo,
    listRepos,
    getRepo,
    listTags,
    normalizeTag,
  };
}
