export type AgentsSnippet = {
  id: string;
  name: string;
  content: string;
  source: "manual" | "plugin";
};

export type AgentsTemplate = {
  id: string;
  name: string;
  snippetIds: string[];
};

export type AgentsProjectStatus =
  | "synced"
  | "outdated"
  | "drifted"
  | "unbound"
  | "missing"
  | "unavailable";

export type AgentsProjectSummary = {
  id: string;
  name: string;
  path: string;
  source: "workspace" | "custom";
  status: AgentsProjectStatus;
  filePath: string;
  updatedAt: string;
  lineCount: number;
  unavailableReason: string;
  templateId: string;
  templateName: string;
  snippetIds: string[];
};

export type AgentsMdStatus = {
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
  status: AgentsProjectStatus;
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

export type PreviewDetail = { original: string; proposed: string; template: string; diff: string };
