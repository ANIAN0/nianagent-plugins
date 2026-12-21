import { combineTools } from "@moon/plugin-app-kit/business-tools.mjs"
import { declareOperationTools } from "@moon/plugin-app-kit/named-tools.mjs"
import { business } from "./business.mjs"
import { projectManagerOperations } from "./contract.mjs"

const opTools = declareOperationTools("file", [
  {
    name: "moon_ext__project-manager__list_projects",
    sharedName: "list_projects",
    target: "listProjects",
    label: projectManagerOperations.listProjects.title,
    description: "列出手动登记目录及聊天工作区的项目 ID、路径和可用状态，可用 query 筛选。",
    inputSchema: projectManagerOperations.listProjects.input,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "moon_ext__project-manager__list_skills",
    sharedName: "list_skills",
    target: "listSkills",
    label: projectManagerOperations.listSkills.title,
    description: "按 projectId 列出项目可用的技能库条目和版本。",
    inputSchema: projectManagerOperations.listSkills.input,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
])

export const tools = combineTools(business, opTools)
export const agentTools = tools
