import { combineTools } from "@moon/plugin-app-kit/business-tools.mjs";
import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs";
import { declareApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";
import { business } from "./business.mjs";
import { sessionTools } from "./tool-catalog.mjs";

const toolContract = declareApplicationTools(
  "session-workbench",
  "会话工作台",
  "record",
  sessionTools,
  (tool) => tool.annotations,
);

const commands = createCommandTools(toolContract, {
  id: "session-workbench", label: "会话工作台",
  summary: "检索本机跨工具会话、历史对话、工具调用和产物",
  guide: {
    read: "用 list_sessions 获取 session_id，再读 get_session_outline。只看对话用 get_session_messages，查工具先 get_session_tools，再按 call_id 用 get_session_detail 读取必要详情。",
  },
});

export const tools = combineTools(commands, business);
export const agentTools = tools;
