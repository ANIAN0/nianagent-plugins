import {
  actorName,
  channelName,
  clientId,
  DESTRUCTIVE_TOOLS,
  READ_ONLY_TOOLS,
  int,
  str,
  object as contractObject,
} from "./contract.mjs";
const object = (properties = {}, required = []) => contractObject(properties, required);
import { declareApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";

export const toolSpecifications = [
  {
    shareable: true,
    name: "list_channels",
    description: "列出本机 Board 消息板中的所有频道。",
    inputSchema: object(),
  },
  {
    shareable: true,
    name: "read_channel",
    description: "读取指定频道中的最近消息。",
    inputSchema: object({
      channel: channelName("频道名称，默认使用插件配置的 defaultChannel。"),
      limit: int("最多返回条数（1-100），默认 30。", 1, 100),
    }),
  },
  {
    shareable: true,
    name: "list_threads",
    description: "按频道查找历史讨论，返回根消息、回复数、最近回复和上一页标记 older。",
    inputSchema: object({
      channel: channelName("频道名"),
      before: str("上一页的 older"),
      text: str("搜索正文", { minLength: 1, maxLength: 200 }),
      limit: int("条数", 1, 100),
    }),
  },
  {
    shareable: true,
    name: "read_thread",
    description: "默认读取最近回复。完整阅读请先传 fromStart，再用 next 作为 after 继续。",
    inputSchema: object(
      {
        threadId: str("线程或根消息 ID", { minLength: 1 }),
        after: str("上一页的 next"),
        fromStart: { type: "boolean", description: "从最早的回复开始" },
        limit: int("最多返回回复条数（1-100），默认 50。", 1, 100),
      },
      ["threadId"],
    ),
  },
  {
    shareable: true,
    name: "list_tasks",
    description: "列出本机 Board 中的异步协作任务。",
    inputSchema: object({
      channel: channelName("可选，按频道过滤。"),
      status: str(
        "默认 open，支持 all 或 ready/claimed/completed/failed/blocked/waiting/canceled。",
      ),
      after: str("上一页的 cursor，按创建顺序继续读取。"),
      limit: int("最多返回条数（1-100），默认 30。", 1, 100),
    }),
  },
  {
    shareable: true,
    name: "post_message",
    description: "在指定频道发布一条新消息。",
    inputSchema: object(
      {
        channel: channelName("频道名称，默认使用 defaultChannel。"),
        clientId,
        text: str("消息正文", { minLength: 1, maxLength: 10000 }),
        actor: actorName("可选，发帖身份标识（例如 claude、codex）。"),
        labels: {
          type: "object",
          description: "可选标签键值对。",
          additionalProperties: { type: "string" },
        },
      },
      ["text"],
    ),
  },
  {
    shareable: true,
    name: "reply_thread",
    description: "在已有线程下发表回复。",
    inputSchema: object(
      {
        threadId: str("线程根消息 ID", { minLength: 1 }),
        clientId,
        text: str("回复正文", { minLength: 1, maxLength: 10000 }),
        actor: actorName("可选，回复身份标识。"),
      },
      ["threadId", "text"],
    ),
  },
  {
    shareable: true,
    name: "create_task",
    description: "在指定频道创建一条可被 Agent 租约认领的异步任务。",
    inputSchema: object(
      {
        channel: channelName("频道名称，默认使用 defaultChannel。"),
        clientId,
        text: str("任务描述", { minLength: 1, maxLength: 10000 }),
        actor: actorName("可选，创建者身份标识。"),
        labels: {
          type: "object",
          description: "可选标签键值对。",
          additionalProperties: { type: "string" },
        },
      },
      ["text"],
    ),
  },
  {
    shareable: true,
    name: "claim_task",
    description: "认领指定任务 ID 或频道中最老的就绪任务，返回任务详情与租约凭据（epoch/token）。",
    inputSchema: object({
      taskId: str("可选，指定认领的任务 ID；不传则按 channel 认领就绪任务。"),
      channel: channelName("按频道认领时使用的频道名称，默认 defaultChannel。"),
      leaseSeconds: int("租约时长（秒），可选。", 30, 3600),
      actor: actorName("可选，认领者身份标识。"),
    }),
  },
  {
    shareable: true,
    name: "renew_task",
    description: "租约到期前续期。保留返回的新租约；租约失效时停止执行并重新查询任务。",
    inputSchema: object(
      {
        id: str("任务 ID", { minLength: 1 }),
        epoch: int("租约 epoch", 0),
        token: str("租约 token", { minLength: 1 }),
        actor: actorName("沿用认领身份"),
        leaseSeconds: int("从现在开始的秒数", 30, 3600),
      },
      ["id", "epoch", "token"],
    ),
  },
  {
    shareable: true,
    name: "complete_task",
    description: "凭租约凭据（id/epoch/token）将已认领任务标记为完成。",
    inputSchema: object(
      {
        id: str("任务 ID", { minLength: 1 }),
        epoch: int("租约 epoch", 0),
        token: str("租约 token", { minLength: 1 }),
        result: str("可选，完成结果说明。"),
        actor: actorName("可选，执行者身份标识。"),
      },
      ["id", "epoch", "token"],
    ),
  },
  {
    shareable: true,
    name: "fail_task",
    description: "凭租约凭据（id/epoch/token）将已认领任务标记为失败。",
    inputSchema: object(
      {
        id: str("任务 ID", { minLength: 1 }),
        epoch: int("租约 epoch", 0),
        token: str("租约 token", { minLength: 1 }),
        reason: str("失败原因", { minLength: 1 }),
        actor: actorName("可选，执行者身份标识。"),
      },
      ["id", "epoch", "token", "reason"],
    ),
  },
  {
    shareable: true,
    name: "release_task",
    description: "凭租约凭据（id/epoch/token）提前释放任务，使其回到就绪队列。",
    inputSchema: object(
      {
        id: str("任务 ID", { minLength: 1 }),
        epoch: int("租约 epoch", 0),
        token: str("租约 token", { minLength: 1 }),
        actor: actorName("可选，执行者身份标识。"),
      },
      ["id", "epoch", "token"],
    ),
  },
];

export const toolContract = declareApplicationTools(
  "board",
  "Board",
  "record",
  toolSpecifications,
  (spec) => {
    const readOnly = READ_ONLY_TOOLS.has(spec.name);
    return {
      readOnlyHint: readOnly,
      destructiveHint: DESTRUCTIVE_TOOLS.has(spec.name),
      idempotentHint: readOnly,
      openWorldHint: false,
    };
  },
);
