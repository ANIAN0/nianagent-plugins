// Pure metadata. Importing this catalog must never activate the Memos plugin or perform network I/O.
const object = (properties = {}, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const str = (description, extra = {}) => ({
  type: "string",
  description,
  ...extra,
});
const bool = (description) => ({ type: "boolean", description });
const int = (description, minimum = 0, maximum) => ({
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

const connectionState = object({
  state: str("最近连接检测状态", {
    enum: ["unconfigured", "unknown", "connected", "error"],
  }),
  user: nullable(str("最近识别的 Memos 用户名")),
  checkedAt: nullable(str("最近检测时间 ISO 8601")),
  error: str("最近失败原因；正常时为空"),
});

export const memosStatus = object({
  configured: bool("是否已配置服务地址与凭据"),
  hasCredentials: bool("是否已保存 Access Token"),
  accessToken: str("已保存的 Access Token（仅本机管理页可见）"),
  credentialRevision: str("本机凭据修订标识"),
  credentialSummary: str("脱敏后的凭据摘要"),
  instanceUrl: str("已配置的 Memos 实例地址"),
  readOnly: bool("是否处于只读模式"),
  connection: connectionState,
  tools: { type: "array", items: toolItem, maxItems: 64 },
});

const testResult = object({
  ok: bool("连接与凭据验证是否成功"),
  user: nullable(str("识别的用户名")),
  latencyMs: int("本次探测耗时（毫秒）", 0),
  error: str("失败原因；成功时为空"),
});

const operation = (title, input, value, effect, example = {}) => ({
  title,
  input,
  output: object({ value }),
  documentationOutput: object({ value }),
  module: "Memos 插件",
  remote: false,
  effect,
  example,
  condition: "Memos 插件已启用，仅本机插件详情页可管理凭据与连通性。",
  errors: "实例地址无效、凭据缺失或失效、API 路由或响应格式不兼容、服务不可达、请求取消、超时或存储失败。",
});

export const memosModule = {
  source: "packages/plugin-apps/memos/host.mjs",
  storage: "%APPDATA%/memos-cli/config.yaml（与独立 CLI 共用）",
  responsibility:
    "管理 memos-cli 安装和连接，通过已安装的 CLI 提供备忘录、评论、附件工具及 MCP 共享。",
};

export const memosOperations = {
  createPrivateMemo: {
    title: "创建私密笔记",
    scope: "global",
    remote: false,
    actionOnly: true,
    timeoutMs: 150000,
    action: {
      major: 1,
      title: "创建私密笔记",
      effect: "write",
      unattended: true,
      preflight: "environment",
    },
    input: {
      type: "object",
      properties: {
        content: {
          type: "string",
          title: "笔记内容",
          minLength: 1,
        },
      },
      required: ["content"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        name: {
          type: "string",
          title: "笔记标识",
          minLength: 1,
        },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  status: operation(
    "读取 Memos 插件状态与工具清单",
    object(),
    memosStatus,
    "读取当前配置摘要、凭据是否已保存、最近连通状态和工具列表。",
  ),
  setCredentials: operation(
    "保存 Memos 连接",
    object({
      instanceUrl: str("要保存的实例地址"),
      credentialRevision: str("加载时的凭据修订标识"),
      accessToken: str("Memos Personal Access Token", {
        minLength: 1,
        maxLength: 4096,
      }),
    }),
    memosStatus,
    "将实例地址和 Access Token 原子写入当前用户的 memos-cli 配置。",
    {
      instanceUrl: "http://localhost:5230",
      credentialRevision: "从 status 获取",
      accessToken: "memos_pat_example",
    },
  ),
  clearCredentials: operation(
    "清除 Memos Access Token",
    object({ instanceUrl: str("要保存的实例地址"), credentialRevision: str("加载时的凭据修订标识") }),
    memosStatus,
    "清除 memos-cli 配置中的凭据并重置连接状态。",
    { instanceUrl: "http://localhost:5230", credentialRevision: "从 status 获取" },
  ),
  testConnection: {
    ...operation(
      "测试 Memos 服务连接与凭据",
      object(),
      testResult,
      "使用 memos-cli whoami 读取当前账号并更新连接状态。",
    ),
    timeoutMs: 125000,
  },
  manageCli: {
    ...operation(
      "管理本机 memos-cli",
      object({ action: str("维护操作", { enum: ["status", "install", "upgrade", "uninstall"] }) }),
      object({
        installed: bool("已安装"),
        version: str("当前版本"),
        available: str("发行包版本"),
        canUpgrade: bool("可升级"),
        onPath: bool("安装目录已加入 PATH"),
        conflict: str("PATH 中优先匹配的其他目录"),
        executable: str("安装位置"),
      }),
      "查看版本，安装、升级或卸载用户目录中的 CLI，维护用户 PATH。保留连接配置。",
      { action: "status" },
    ),
    condition: "仅允许本机 Memos 设置页发起维护。",
    errors: "程序不可用、安装文件校验失败、进程占用、用户 PATH 写入失败或超时。",
    timeoutMs: 150000,
  },
};
