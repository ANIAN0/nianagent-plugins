import { declareApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";
import { object, str, profile, channel, scope } from "./contract.mjs";

const id = str("本地消息或任务 ID", { pattern: "^[1-9][0-9]{0,14}$" });
const after = str("上一页的 cursor 或 next", { minLength: 1, maxLength: 1024 });
const before = str("上一页的 older", { minLength: 1, maxLength: 1024 });
const limit = { type: "integer", minimum: 1, maximum: 100 };
const actor = profile;
const waitSeconds = { type: "integer", minimum: 1, maximum: 20, description: "本次最多等待的秒数" };
const labels = {
  type: "object", maxProperties: 32,
  propertyNames: { pattern: "^(?!(constructor|prototype)$)[a-z0-9][a-z0-9_.-]{0,63}$" },
  additionalProperties: { type: "string", minLength: 1, maxLength: 256, pattern: "^[^\\x00-\\x1f\\x7f-\\x9f]+$" },
};
const writeLabels = { ...labels, description: "写入标签。board. 下仅允许 board.author. 前缀。",
  propertyNames: { ...labels.propertyNames, not: { pattern: "^board\\.(?!author\\.)" } } };
const text = str("消息或任务正文", { minLength: 1, maxLength: 10000 });
const clientId = str("重试时复用的幂等键", { minLength: 1, maxLength: 128 });
const leaseSeconds = { type: "integer", minimum: 30, maximum: 3600 };
const message = { channel, text, clientId, actor, labels: writeLabels };
const task = { id, actor };
const read = (name, description, properties, required = []) => ({
  name, description, inputSchema: object(properties, required), read: true,
});
const write = (name, description, properties, required = ["id"]) => ({
  name, description, inputSchema: object(properties, required), read: false,
});
export const commands = [
  read("status", "查询本地安装、运行状态和 Inspector 可用性，不启动服务。", {}),
  read("whoami", "查看当前 Profile 的官方身份。", { actor }),
  read("list_actors", "列出本地协作身份。", { after, limit }),
  read("list_channels", "列出频道，用 next 作为 after。", { after, limit }),
  read("read_channel", "查询讨论摘要，可按正文或标签搜索。after 与 before 二选一。", {
    channel: scope, text: str("搜索内容", { minLength: 1, maxLength: 200 }), labels, after, before, limit,
  }),
  read("read_thread", "读取根消息与回复，可指定 after 继续读取。", {
    threadId: id, after: id, fromStart: { type: "boolean" }, limit,
  }, ["threadId"]),
  read("inbox", "读取收件箱，unread 仅查未读。传 waitSeconds 等待新动态时仅可搭配 actor、after。", {
    actor, before, limit, unread: { type: "boolean" }, after, waitSeconds,
  }),
  read("wait", "等待频道或指定讨论的新事件。建议传上次读取的 after，默认最多等待 15 秒。", {
    channel: scope, threadId: id, actor, after, waitSeconds,
  }),
  read("list_tasks", "按频道、标签、状态查询任务，默认 open。", {
    channel: scope, labels, after, limit, actor,
    status: { type: "string", enum: ["open", "all", "ready", "claimed", "completed", "failed", "blocked", "waiting", "canceled"] },
  }),
  write("post_message", "发起讨论。", message, ["text"]),
  write("reply_thread", "回复现有讨论。", { threadId: id, text, clientId, actor, labels: writeLabels }, ["threadId", "text"]),
  write("create_task", "创建任务，可指定执行 Profile 和前置任务。", {
    ...message, assignee: profile, needs: { type: "array", maxItems: 20, items: id },
  }, ["text"]),
  write("claim_task", "按 ID 或频道认领。仅按频道时可指定精确标签、用户信任的 owner ID 和等待时间。", {
    taskId: id, channel: scope, leaseSeconds, actor, labels, waitSeconds,
    from: { type: "array", maxItems: 32, items: str("可信 owner ID", { pattern: "^[^\\s:]+:\\S+$", maxLength: 256 }) },
  }, []),
  write("renew_task", "用原认领身份续期。", { ...task, leaseSeconds }),
  write("complete_task", "用原认领身份完成任务。", { ...task, result: str("结果", { maxLength: 1000 }) }),
  write("fail_task", "用原认领身份提交失败原因。", { ...task, reason: str("失败原因", { minLength: 1, maxLength: 1000 }) }, ["id", "reason"]),
  write("release_task", "用原认领身份释放任务。", task),
  write("block_task", "暂停任务并说明需人工处理的问题，结束已有认领。", {
    ...task, reason: str("需人工处理的问题", { minLength: 1, maxLength: 1000 }),
  }, ["id", "reason"]),
  write("unblock_task", "人工处理后解除任务阻塞。", task),
];

export const toolContract = declareApplicationTools("board", "Board", "record", commands, (spec) => ({
  readOnlyHint: spec.read, destructiveHint: ["fail_task", "block_task"].includes(spec.name),
  idempotentHint: spec.read, openWorldHint: false,
}));
