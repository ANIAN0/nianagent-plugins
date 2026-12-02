import {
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
      channel: str("频道名称，默认使用插件配置的 defaultChannel。"),
      limit: int("最多返回条数（1-100），默认 30。", 1, 100),
    }),
  },
  {
    shareable: true,
    name: "read_thread",
    description: "按消息/线程 ID 读取完整线程及所有回复。",
    inputSchema: object(
      {
        threadId: str("线程或根消息 ID", { minLength: 1 }),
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
      channel: str("可选，按频道过滤。"),
      status: str("可选，按状态过滤（ready/claimed/completed/failed/blocked）。"),
      limit: int("最多返回条数（1-100），默认 30。", 1, 100),
    }),
  },
  {
    shareable: true,
    name: "post_message",
    description: "在指定频道发布一条新消息。",
    inputSchema: object(
      {
        channel: str("频道名称，默认使用 defaultChannel。"),
        text: str("消息正文", { minLength: 1, maxLength: 32768 }),
        actor: str("可选，发帖身份标识（例如 claude、codex）。"),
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
        text: str("回复正文", { minLength: 1, maxLength: 32768 }),
        actor: str("可选，回复身份标识。"),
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
        channel: str("频道名称，默认使用 defaultChannel。"),
        text: str("任务描述", { minLength: 1, maxLength: 32768 }),
        actor: str("可选，创建者身份标识。"),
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
      channel: str("按频道认领时使用的频道名称，默认 defaultChannel。"),
      leaseSeconds: int("租约时长（秒），可选。", 5, 3600),
      actor: str("可选，认领者身份标识。"),
    }),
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
        actor: str("可选，执行者身份标识。"),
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
        actor: str("可选，执行者身份标识。"),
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
        actor: str("可选，执行者身份标识。"),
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
