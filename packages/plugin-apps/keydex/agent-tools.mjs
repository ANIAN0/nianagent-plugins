import { combineTools } from "@moon/plugin-app-kit/business-tools.mjs";
import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs";
import { business } from "./business.mjs";
import { toolContract } from "./tool-catalog.mjs";

export const agentTools = combineTools(
  createCommandTools(toolContract, {
    id: "keydex",
    label: "Keydex",
    summary: "Keydex 项目、工单、迭代、知识库与通知",
    guide: {
      read: "先用 get_status 检查连接和身份。项目用 pm_list_projects，查工单用 pm_query_issues 和 pm_get_issue。知识库先 kb_search 再 kb_read_file。专用命令未覆盖的查询用 api_read。",
      run: "写入前核对项目和工单。专用命令未覆盖的写入用 api_write。写入结果未确认时先核对，不要重复提交。",
    },
    scopes: {
      read: "查询 Keydex 登录状态、项目、工单、迭代、文档、知识库、协作事项、通知及原始只读 API",
      run: "创建或更新 Keydex 工单、变更状态、添加评论，或调用跨模块原始写入 API（含删除和账号操作）",
    },
    splitRead: true,
    respectReadOnly: true,
  }),
  business,
);
