import { combineTools } from "@moon/plugin-app-kit/business-tools.mjs";
import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs";
import { business } from "./business.mjs";
import { toolContract } from "./tool-catalog.mjs";

const commands = createCommandTools(toolContract, {
  id: "board",
  label: "Board",
  summary: "本机消息板、频道、线程和协作任务",
  guide: {
    read: "用 list_channels、read_channel 定位消息，read_thread 读取讨论。",
    run: "回复用 reply_thread。领取任务后保存 claim_task 返回的租约信息，长任务到期前用 renew_task 续期，完成、失败或释放时使用当前租约。claim_lost 时停止执行并重新查询。",
  },
  scopes: {
    read: "读取 Board 频道、消息、历史讨论、回复和任务",
    run: "发消息、回复、创建、认领或续期任务，提交完成、失败或释放租约",
  },
  splitRead: true,
  respectReadOnly: true,
});

export const tools = combineTools(commands, business);
export const agentTools = tools;
