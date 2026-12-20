// Pure metadata. Importing this catalog must never activate the Board plugin or open SQLite.
export const READ_ONLY_TOOLS = new Set([
  "list_channels",
  "read_channel",
  "read_thread",
  "list_threads",
  "list_tasks",
]);

export const DESTRUCTIVE_TOOLS = new Set(["fail_task"]);

export const object = (properties = {}, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
export const str = (description, extra = {}) => ({
  type: "string",
  description,
  ...extra,
});
const bool = (description, extra = {}) => ({ type: "boolean", description, ...extra });
export const int = (description, minimum = 0, maximum) => ({
  type: "integer",
  description,
  minimum,
  ...(maximum !== undefined ? { maximum } : {}),
});
const nullable = (schema) => ({ anyOf: [schema, { type: "null" }] });

const toolItem = object({
  name: str("工具本地稳定标识"),
  description: str("工具说明"),
  effect: str("读写分类", { enum: ["read", "write"] }),
  destructive: bool("是否属于破坏性操作"),
  enabled: bool("当前模式下是否允许执行"),
});

const channelItem = object({
  name: str("频道名称"),
  messageCount: nullable(int("消息数量", 0)),
});

export const clientId = str("同一次提交重试时复用的 UUID", {
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
});
export const channelName = (description, extra = {}) =>
  str(description, {
    maxLength: 2048,
    pattern: "^[a-z0-9][a-z0-9_-]*(/[a-z0-9][a-z0-9_-]*)*$",
    ...extra,
  });
export const actorName = (description, extra = {}) =>
  str(description, {
    maxLength: 128,
    pattern: "^[A-Za-z][A-Za-z0-9-]*(/[A-Za-z0-9]([A-Za-z0-9_-]*[A-Za-z0-9])?)*$",
    ...extra,
  });
export const settingsSchema = object({
  boardName: str("对应插件数据目录下的 SQLite 看板库名，例如 moon。", {
    title: "本机看板名称",
    minLength: 1,
    maxLength: 64,
    pattern: '^(?!.*\\.\\.)(?!\\.$)[^\\\\/\\x00<>:"|?*]+$',
  }),
  defaultChannel: channelName("未显式指定频道时默认读取与发送的频道名称。", {
    title: "默认频道",
  }),
  defaultActor: actorName("未显式指定 actor 时使用的本机看板身份标识。", {
    title: "默认发帖身份",
  }),
  readOnly: bool("开启后拒绝所有发帖、回复、建任务与认领/变更状态等写入操作。", {
    title: "只读模式",
  }),
});
const messageItem = object({
  id: str("消息 ID"),
  channel: str("所属频道"),
  threadId: nullable(str("所属线程 ID")),
  text: str("消息正文"),
  by: nullable(str("发帖身份")),
  createdAt: nullable(str("创建时间")),
});

const taskItem = object({
  id: str("任务线程 ID"),
  channel: str("所属频道"),
  text: str("任务内容"),
  status: str("任务状态"),
  owner: nullable(str("认领或指派身份")),
  creator: nullable(str("创建者")),
  assignee: nullable(str("指定执行者")),
  claimant: nullable(str("实际认领者")),
  until: nullable(str("租约到期时间")),
  result: nullable(str("完成结果")),
  reason: nullable(str("失败或阻塞原因")),
  updatedAt: nullable(str("最近活动时间")),
  createdAt: nullable(str("创建时间")),
});

export const boardStatus = object({
  boardName: str("当前本机看板名称"),
  defaultChannel: str("默认频道"),
  defaultActor: str("默认发帖身份"),
  storageDir: str("SQLite 存储目录"),
  readOnly: bool("是否处于只读模式"),
  channelCount: int("当前频道数", 0),
  taskCount: int("未结束任务数", 0),
  tools: { type: "array", items: toolItem, maxItems: 64 },
});

const operation = (title, input, value, effect, example = {}) => ({
  title,
  input,
  output: object({ value }),
  documentationOutput: object({ value }),
  module: "Board 插件",
  remote: false,
  effect,
  example,
  condition: "Board 插件已启用，支持本机工作台业务接口，插件管理操作限本机。",
  errors: "参数不合法、只读模式拒绝写入、任务租约冲突或本地 SQLite 存储失败。",
});

export const boardModule = {
  source: "backend/plugins/board/host.mjs",
  storage: "plugins/board/boards/（node:sqlite 单文件落盘）",
  responsibility:
    "在 Moon 本机宿主内运行 @vercel/board/backend-local，为多 Agent 提供频道消息、线程回复与租约任务板能力。",
};

export const boardOperations = {
  status: operation(
    "读取 Board 插件状态与统计",
    object(),
    boardStatus,
    "读取当前看板名称、存储路径、频道/任务计数及可用工具清单。",
  ),
  listChannels: operation(
    "列出当前看板频道",
    object(),
    object({ channels: { type: "array", items: channelItem } }),
    "列出本机看板中的所有频道。",
  ),
  readChannel: operation(
    "读取指定频道消息",
    object(
      {
        channel: channelName("频道名称"),
        limit: int("最多返回条数", 1, 100),
      },
      [],
    ),
    object({
      channel: str("频道名称"),
      messages: { type: "array", items: messageItem },
    }),
    "读取指定频道的最近消息列表。",
    { channel: "general", limit: 30 },
  ),
  postMessage: operation(
    "向指定频道发布消息",
    object(
      {
        channel: channelName("频道名称"),
        clientId,
        text: str("消息正文", { minLength: 1, maxLength: 10000 }),
        actor: actorName("发帖身份标识"),
      },
      ["text"],
    ),
    object({ message: messageItem }),
    "在指定频道发布一条新消息。",
    { channel: "general", text: "Hello from Moon Board", actor: "moon" },
  ),
  listTasks: operation(
    "列出看板任务",
    object(
      {
        channel: channelName("按频道过滤"),
        after: str("从上一页的 cursor 继续"),
        status: str("按状态过滤，默认 open，可传 all"),
        limit: int("最多返回条数", 1, 100),
      },
      [],
    ),
    object({ tasks: { type: "array", items: taskItem }, cursor: str("下一页游标") }),
    "列出本机看板中的任务列表。",
    { channel: "general", limit: 30 },
  ),
  createTask: operation(
    "创建看板任务",
    object(
      {
        channel: channelName("频道名称"),
        clientId,
        text: str("任务描述", { minLength: 1, maxLength: 10000 }),
        actor: actorName("创建者身份标识"),
      },
      ["text"],
    ),
    object({ task: taskItem }),
    "在指定频道创建一个可被 Agent 认领的异步任务。",
    { channel: "general", text: "Review latest changes", actor: "moon" },
  ),
};
