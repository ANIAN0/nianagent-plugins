import { combineTools } from "@moon/plugin-app-kit/business-tools.mjs"
import { declareOperationTools } from "@moon/plugin-app-kit/named-tools.mjs"
import { business } from "./business.mjs"
import { agentsMdOperations } from "./contract.mjs"

const opTools = declareOperationTools("file", [
  {
    name: "moon_ext__agents-md__read_project",
    sharedName: "read_project",
    target: "readProject",
    label: agentsMdOperations.readProject.title,
    description:
      "读取已登记项目的 AGENTS.md 全文、绑定信息和同步差异。path 必须是已登记项目的绝对路径。",
    inputSchema: agentsMdOperations.readProject.input,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "moon_ext__agents-md__project_library",
    sharedName: "project_library",
    target: "projectLibrary",
    label: agentsMdOperations.projectLibrary.title,
    description: "按 projectId 查询项目可用的 AGENTS.md 片段、模板与绑定状态。",
    inputSchema: agentsMdOperations.projectLibrary.input,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
])

export const tools = combineTools(business, opTools)
export const agentTools = tools
