import { combineTools } from "@moon/plugin-app-kit/business-tools.mjs";
import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs";
import { business } from "./business.mjs";
import { toolContract } from "./tool-catalog.mjs";

export const agentTools = combineTools(
  createCommandTools(toolContract, {
    id: "keydex",
    label: "Keydex",
    summary: "Keydex 项目、工单、迭代、知识库与通知",
    guide:
      "先用 get_status 检查连接和身份。项目用 pm_list_projects，查工单用 pm_query_issues 和 pm_get_issue。知识库先 kb_search 再 kb_read_file。原始 API 工具 api_read 和 api_write 单独授权。写入结果未确认时先核对，不要重复提交。",
    scopes: {
      read: "查询 Keydex 登录状态、项目、工单、迭代、文档、知识库、协作事项和通知",
      run: "创建或更新 Keydex 工单、变更状态和添加评论",
    },
    splitRead: true,
    respectReadOnly: true,
    standalone: ["api_read", "api_write"],
  }),
  business,
);
