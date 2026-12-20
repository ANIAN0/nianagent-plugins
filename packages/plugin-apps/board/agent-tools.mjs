import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs";
import { toolContract } from "./tool-catalog.mjs";

export const agentTools = createCommandTools(toolContract, {
  id: "board", label: "Board",
  summary: "本机消息板、频道、线程和协作任务",
  guide: "用 list_channels、read_channel 定位消息，read_thread 读取讨论。回复用 reply_thread。领取任务后保存 claim_task 返回的租约信息，完成、失败或释放时沿用同一租约。",
  scopes: {
    read: "读取 Board 频道、消息、回复和任务",
    run: "发消息、回复、创建或认领任务，提交完成、失败或释放租约",
  },
  splitRead: true, respectReadOnly: true,
});
