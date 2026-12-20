import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs";
import { toolContract } from "./tool-catalog.mjs";

export const agentTools = createCommandTools(toolContract, {
  id: "keydex",
  label: "Keydex",
  summary: "Keydex 项目、工单、迭代、知识库与通知",
  guide:
    "如已授权，直接调用 get_status 检查服务和 PM 登录。通过 pm_read 的 pm_list_projects 查项目，pm_query_issues 和 pm_get_issue 查工单。知识库用 kb_read 先搜索再读取。未提供的模块请在 Keydex 检查版本和登录，勿改用写接口绕过。独立工具直接传参。写入结果未确认时先核对，不要重复提交。",
  scopes: {
    pm_read: "查询 PM 项目、工单、迭代、文档和事项",
    pm_run: "创建或修改工单、流转状态和评论",
    kb_read: "查询知识库空间、目录和文件",
    collaboration_read: "查询协作事项",
  },
  groups: {
    pm_read: [
      "pm_list_projects",
      "pm_query_workbench",
      "pm_get_project_metadata",
      "pm_query_issues",
      "pm_get_issue",
      "pm_query_iterations",
      "pm_query_docs",
      "pm_get_doc",
      "pm_query_affairs",
    ],
    pm_run: ["pm_create_issue", "pm_update_issue", "pm_transition_issue", "pm_add_issue_comment"],
    kb_read: ["kb_list_spaces", "kb_search", "kb_get_tree", "kb_read_file"],
    collaboration_read: ["collaboration_query_items"],
  },
  respectReadOnly: true,
  includeStandaloneHelp: true,
  standalone: ["get_status", "notice_list", "api_read", "api_write"],
});
