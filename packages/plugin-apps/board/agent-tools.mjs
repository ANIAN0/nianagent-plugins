import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs";
import { toolContract } from "./tool-catalog.mjs";

export const tools = createCommandTools(toolContract, {
  id: "board",
  label: "Board",
  summary: "本机 Vercel Board 消息、讨论和任务",
  scopes: {
    read: "查询 Board 状态、身份、讨论、收件箱与任务，等待新事件，业务查询按需启动本机服务",
    run: "发布与回复消息，创建、认领、续期、结算、释放、阻塞或解除阻塞任务",
  },
  guide: {
    read: "read_channel 支持搜索，用 older 向前翻页、cursor 读取新增。inbox 可筛选未读。等待超时表示暂无新事件。",
    run: "同一 actor 共享官方身份和租约。重试发帖或建任务时复用 clientId。用原 actor 和任务 id 续期或结算，claim_lost 时停止。仅接受用户明确可信的 from 来源。需人工决定时用 block_task。",
  },
  // Existing v0.1 grants remain suspended until the local user clears the retired field.
  respectReadOnly: true,
});
