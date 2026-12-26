export type GitReposConfig = {
  defaultScanDepth: number;
  readOnly: boolean;
};

export type RootItem = {
  id: string;
  path: string;
  maxDepth: number;
  addedAt: string;
  total: number;
  removable: number;
  stamp: string;
  repoCount: number;
};

export type RepoItem = {
  id: string;
  path: string;
  name: string;
  remoteUrl: string;
  ownerRepo: string;
  branch: string;
  tags: string[];
  note: string;
  projectId: string;
  resolvedProjectId: string | null;
  projectMatchType: "explicit" | "path" | "unresolved" | "unlinked";
  source: "scan" | "manual";
  rootIds: string[];
  available: boolean;
  lastScannedAt: string;
  updatedAt: string;
};

export type TagSummary = {
  tag: string;
  count: number;
};

export type ProjectSummary = {
  id: string;
  aliases: string[];
  name: string;
  path: string;
  available: boolean;
};

export type ToolItem = {
  name: string;
  description: string;
  effect: "read" | "write";
  destructive: boolean;
  enabled: boolean;
};

export type RepoTask = {
  id: string;
  kind: "clone" | "check" | "pull";
  path: string;
  repoId: string;
  cancellable: boolean;
  upstream: string;
  running: boolean;
  message: string;
  checkedAt: string;
  branch: string;
  canPull: boolean;
  behind: number;
  ahead?: number;
  recover: boolean;
  projectId: string;
  tags: string[];
  note: string;
};

export type GitReposStatus = {
  managed: boolean;
  revision: number;
  tasks: RepoTask[];
  defaultScanDepth: number;
  readOnly: boolean;
  ghAvailable: boolean;
  ghAuthenticated: boolean;
  ghVersion: string;
  lastScannedAt: string | null;
  roots: RootItem[];
  repos: RepoItem[];
  tags: TagSummary[];
  projects: ProjectSummary[];
  projectsError: string | null;
  tools: ToolItem[];
};

export type ScanSummary = {
  scannedRoots: number;
  totalRepos: number;
  availableRepos: number;
  added: number;
  updated: number;
  missing: number;
  truncated: boolean;
  errors: { rootPath: string; error: string }[];
  scannedAt: string;
};

export type AddRootResult = {
  errors: ScanSummary["errors"];
  root: RootItem;
  existed: boolean;
  added: number;
  updated: number;
  missing: number;
  truncated: boolean;
};

export const DEFAULT_CONFIG: GitReposConfig = {
  defaultScanDepth: 3,
  readOnly: false,
};

export function normalizeConfig(raw: unknown): GitReposConfig {
  let parsed = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return DEFAULT_CONFIG;
    }
  }
  if (!parsed || typeof parsed !== "object") return DEFAULT_CONFIG;
  const record = parsed as Record<string, unknown>;
  const depth =
    typeof record.defaultScanDepth === "number" &&
    record.defaultScanDepth >= 1 &&
    record.defaultScanDepth <= 6
      ? Math.trunc(record.defaultScanDepth)
      : 3;
  return {
    defaultScanDepth: depth,
    readOnly: Boolean(record.readOnly),
  };
}

export function parseTagInput(raw: string): string[] {
  return raw
    .split(/[,，\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function mergeUniqueTags(existing: string[], incoming: string[]): string[] {
  const seen = new Set(existing.map((t) => t.toLowerCase()));
  const next = [...existing];
  for (const tag of incoming) {
    const trimmed = tag.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      next.push(trimmed);
    }
  }
  return next;
}

export function formatTime(iso: string | null): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function deriveFolderName(repoUrl: string): string {
  const trimmed = repoUrl.trim();
  if (!trimmed) return "";
  const cleaned = trimmed.replace(/\.git$/i, "").replace(/[\\/]+$/, "");
  const segment =
    cleaned
      .split(/[/:\\]/)
      .filter(Boolean)
      .pop() || "";
  if (!segment || segment === "." || segment === "..") return "";
  return segment;
}

export function previewTargetPath(parentDir: string, folderName: string): string {
  const base = parentDir.trim().replace(/[\\/]+$/, "");
  const folder = folderName.trim();
  if (!base || !folder) return "";
  const sep = base.includes("\\") ? "\\" : "/";
  return `${base}${sep}${folder}`;
}

export function tagError(tags: string[]) {
  if (tags.length > 32) return "每个仓库最多 32 个标签。";
  if (tags.some((tag) => tag.length > 48)) return "每个标签最多 48 个字符。";
  return "";
}
