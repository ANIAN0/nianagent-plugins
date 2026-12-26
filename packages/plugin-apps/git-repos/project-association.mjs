import { sep } from "node:path";
import { pathKey } from "./scanner.mjs";

export function normalizeProjectId(raw) {
  const id = String(raw ?? "").trim();
  if (id.length > 128) throw new Error("项目 ID 长度不能超过 128 个字符。");
  return id;
}

export function resolveProjectRef(rawId, projects) {
  const id = normalizeProjectId(rawId);
  if (!id) return null;
  return (
    projects.find((p) => p.id === id) ??
    projects.find((p) => p.aliases?.includes(id)) ??
    projects.find((p) => p.workspaceId === id) ??
    null
  );
}

export function resolveRepoProject(repo, projects) {
  const id = normalizeProjectId(repo.projectId || repo.workspaceId);
  if (id) {
    const project = resolveProjectRef(id, projects);
    return project
      ? { projectId: project.id, matchType: "explicit" }
      : { projectId: id, matchType: "unresolved" };
  }
  const path = pathKey(repo.path);
  let deepest = null;
  let length = 0;
  for (const project of projects) {
    if (!project.path) continue;
    const root = pathKey(project.path);
    if (root.length <= length) continue;
    if (path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)) {
      deepest = project.id;
      length = root.length;
    }
  }
  return deepest
    ? { projectId: deepest, matchType: "path" }
    : { projectId: null, matchType: "unlinked" };
}
