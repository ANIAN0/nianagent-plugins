import { callPlugin } from "@/workbench/plugin-client";

export type ProjectMetadata = {
  workspaceId?: string;
  label?: string;
  tags?: string[];
  plugins?: Record<string, Record<string, unknown>>;
  updatedAt?: string;
};

export type Project = {
  id: string;
  name: string;
  path: string;
  available: boolean;
  sources: string[];
  aliases: string[];
  workspaceId?: string;
  metadata?: ProjectMetadata;
};

export const skillLabels = {
  missing: "目录缺失",
  redirected: "链接已改向",
  copy: "历史副本",
  unknownLink: "目录链接 · 来源未确认",
  local: "独立目录",
  sharedLink: "共享链接",
  source: "已登记共享源",
  missingManifest: "缺少 SKILL.md",
  broken: "断链或缺少 SKILL.md",
  unreadable: "无法读取",
};

type Section<T> = {
  items: ({ name: string; path: string } & T)[];
  error: string;
};

export type SkillSection = Section<{
  state: keyof typeof skillLabels;
  resolved: string;
  location: string;
  libraryId?: string;
}>;
export type McpSection = Section<{
  client: string;
  scope: "personal" | "project";
  state: "unverified";
}>;

export type AgentsBindingStatus =
  | "synced"
  | "outdated"
  | "drifted"
  | "unbound"
  | "missing"
  | "unavailable";

export type AgentsBinding = {
  status: AgentsBindingStatus;
  templateId: string;
  templateName: string;
  snippetIds: string[];
};

export type Detail = {
  revision: string;
  skills: SkillSection;
  mcp: McpSection;
  agents: {
    exists: boolean;
    content: string;
    error: string;
    binding?: AgentsBinding;
    libraryError?: string;
  };
};

export type Preview = {
  previewId: string;
  diff: string;
  format?: "diff" | "summary";
  warning?: string;
  reveal?: boolean;
  progress?: string;
  written?: string[];
  expired?: boolean;
};

export type ChangeResult = { outcome: string; reason: string; written?: string[] };
export type Receipt = ChangeResult & Preview;
export type Snippet = { id: string; name: string; content: string };
export type Template = { id: string; name: string; snippetIds: string[] };

export type AgentsSnippet = Snippet & {
  source: "manual" | "plugin";
};

export type AgentsTemplate = Template;

export type AgentsProjectSummary = {
  id: string;
  name: string;
  path: string;
  source: "workspace" | "custom";
  status: AgentsBindingStatus;
  filePath: string;
  updatedAt: string;
  lineCount: number;
  unavailableReason: string;
  templateId: string;
  templateName: string;
  snippetIds: string[];
};

export type AgentsLibraryStatus = {
  revision: number;
  updatedAt: string;
  snippets: AgentsSnippet[];
  templates: AgentsTemplate[];
  projects: AgentsProjectSummary[];
};

export type AgentsProjectDetail = {
  id: string;
  name: string;
  path: string;
  filePath: string;
  status: AgentsBindingStatus;
  exists: boolean;
  content: string;
  updatedAt: string;
  lineCount: number;
  templateId: string;
  templateName: string;
  snippetIds: string[];
  diff: string;
};

type AgentsReplaceTarget = { path: string; name: string };

export type AgentsReplacePreview = {
  publicationId: string;
  targets: Array<
    AgentsReplaceTarget & {
      exists: boolean;
      composed: boolean;
      actionLabel: string;
      conflict: string;
      canMerge: boolean;
      warning: string;
      added: number;
      removed: number;
      unchanged: boolean;
    }
  >;
};

export type AgentsReplaceResult = {
  publicationId: string;
  state: "previewed" | "finished";
  results: Array<
    AgentsReplaceTarget & {
      outcome:
        | "pending"
        | "created"
        | "replaced"
        | "unchanged"
        | "conflict"
        | "failed"
        | "stopped"
        | "unknown";
      reason: string;
    }
  >;
};

export type AgentsPreviewDetail = {
  original: string;
  proposed: string;
  template: string;
  diff: string;
};

type Operation =
  keyof typeof import("../../../../packages/plugin-apps/project-manager/contract.mjs").projectManagerOperations;

export async function invoke<T>(name: Operation, input: object = {}, signal?: AbortSignal) {
  return (await callPlugin<{ value: T }>("project-manager", name, input, signal)).value;
}

export type ResourceDialogProps = {
  projectId: string;
  pending: boolean;
  run: (action: () => Promise<void>) => Promise<void>;
  buildPreview: (change: object) => Promise<string[]>;
};
