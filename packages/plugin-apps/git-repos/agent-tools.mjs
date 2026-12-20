import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs";
import { toolContract } from "./tool-catalog.mjs";

export const agentTools = createCommandTools(toolContract, {
  id: "git-repos", label: "本地仓库",
  summary: "本地 Git 仓库、扫描目录、标签与克隆",
  guide: "先 list_repos，按需 get_repo。标签用 list_tags 和 set_repo_tags。仓库未登记时先 list_roots，再决定扫描或登记。克隆使用独立的 clone_repo 工具。",
  scopes: {
    read: "查询本地 Git 仓库、标签和扫描根目录",
    run: "扫描和登记本地 Git 仓库、添加根目录、维护标签与备注",
  },
  splitRead: true, respectReadOnly: true,
  standalone: ["clone_repo"],
});
