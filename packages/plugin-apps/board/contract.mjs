import { pluginOpenOutput } from "@moon/plugin-sdk/page-open";

export const object = (properties = {}, required = Object.keys(properties)) => ({
  type: "object", properties, required, additionalProperties: false,
});
export const str = (description, extra = {}) => ({ type: "string", description, ...extra });
const nullable = (schema) => ({ anyOf: [schema, { type: "null" }] });
const channelPath = "[a-z0-9][a-z0-9_-]*(/[a-z0-9][a-z0-9_-]*)*";
// vb post and tasks create interpret bare message and thread IDs as existing threads.
const messageId = "([0-9]+|msg_[0-9a-f-]{36}_[1-9][0-9]*|thr_[0-9a-f-]{36})";
export const channel = str("频道路径", {
  title: "默认频道",
  maxLength: 2048,
  pattern: "^(?!" + messageId + "$)" + channelPath + "$",
});
export const scope = str("频道路径，末尾加 / 包含子频道", {
  maxLength: 2049, pattern: "^(?=.{1,2048}/?$)(?!" + messageId + "$)" + channelPath + "/?$",
});
export const profile = str("官方 Board Profile，默认沿用插件配置", {
  title: "默认 Agent 身份",
  maxLength: 128,
  pattern: "^[a-zA-Z][a-zA-Z0-9-]*(/[a-zA-Z0-9]([a-zA-Z0-9_-]*[a-zA-Z0-9])?)*$",
});
export const defaults = {
  boardName: "moon", defaultChannel: "general", defaultActor: "moon", port: 4100, external: false,
};
const settings = {
  boardName: str("看板数据目录标识", {
    title: "看板名称",
    minLength: 1, maxLength: 64, pattern: '^(?!.*\\.\\.)(?!\\.$)[^\\\\/\\x00<>:"|?*]+$',
  }),
  // v0.1 settings had no port and allowed numeric channel names.
  defaultChannel: { ...channel, pattern: "^" + channelPath + "$" },
  defaultActor: profile,
  port: { type: "integer", title: "本机端口", minimum: 1024, maximum: 65535 },
  external: { type: "boolean", title: "连接外部 vb serve" },
};
export const settingsSchema = {
  ...object(settings, ["boardName", "defaultChannel", "defaultActor"]),
  if: { required: ["port"] },
  then: { properties: { defaultChannel: channel } },
};

const taskSchema = object({
  action: str("当前管理动作", { enum: ["install", "upgrade", "uninstall"] }),
  state: str("任务状态", { enum: ["running", "succeeded", "failed"] }),
  phase: str("当前阶段说明"),
  error: str("失败原因；成功或进行中为空"),
});
const status = object({
  version: str("已安装版本，空串表示未安装"),
  latest: str("最近一次查询的 npm 最新版本"),
  directory: str("托管数据目录"),
  origin: str("Inspector 地址"),
  state: { type: "string", enum: ["stopped", "running", "external", "occupied", "missing"] },
  inspector: { type: "boolean" },
  detail: str("状态说明"),
  task: nullable(taskSchema),
});
const operation = (title, effect, timeoutMs = 30000, example = {}, extra = {}) => ({
  title, input: object(Object.fromEntries(Object.keys(example).map(key => [key, status.properties[key]]))),
  output: object({ value: status, ...extra }), remote: false, timeoutMs,
  module: "Board", effect, condition: "仅本机用户可管理 Board。", example,
  errors: "程序管理或服务连接失败时返回原因，请先刷新状态。",
});
export const boardOperations = {
  status: operation("读取 Board 状态", "查询本地安装、配置和运行状态。", 45000, {}, { settings: object(settings) }),
  open: {
    title: "打开 Board Inspector",
    input: object(),
    output: pluginOpenOutput,
    remote: false,
    timeoutMs: 45000,
    module: "Board",
    effect: "按需启动或确认本机服务并返回 Inspector 地址；未安装时引导进入设置页。",
    condition: "仅本机用户可管理 Board。",
    example: {},
    errors: "程序管理或服务连接失败时返回原因，请先刷新状态。",
  },
  checkUpdate: operation("检查 Board 更新", "读取 npm 最新稳定版本。", 60000),
  install: operation("安装 Board", "全局安装官方 npm 包。", 240000),
  upgrade: operation("更新 Board", "更新官方全局 npm 包。", 240000, { version: "0.87.1", latest: "0.89.0" }),
  uninstall: operation("卸载 Board", "移除官方全局 npm 包，保留数据。", 240000, { version: "0.89.0" }),
  start: operation("启动或连接 Board", "启动托管服务或检查外部服务。", 45000),
  stop: operation("停止 Board", "只停止 Moon 启动的实例。", 90000),
  restart: operation("重启 Board", "仅重启托管服务。", 90000),
};
