// @ts-check
const object = (properties = {}, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
})
const str = (description, extra = {}) => ({
  type: "string",
  description,
  ...extra,
})
const int = (description, minimum, maximum) => ({
  type: "integer",
  description,
  minimum,
  maximum,
})
const bool = (description) => ({ type: "boolean", description })

const serviceStatus = object({
  running: bool("工作台是否运行"),
  url: str("仅 loopback 的工作台地址"),
  port: int("配置端口", 1024, 65535),
  revision: int("配置版本", 0),
  issue: str("监听错误"),
  logIssue: str("日志写入故障"),
})

const operation = (title, input, value, effect, example = {}) => ({
  title,
  input,
  output: object({ value }),
  documentationOutput: object({ value }),
  module: "Moon 会话工作台",
  remote: false,
  effect,
  example,
  condition:
    "会话工作台插件已启用，仅本机插件页与授权工具可操作；上游会话文件严格只读。",
  errors: "服务未运行、来源已关闭或存储故障。",
})

export const sessionWorkbenchOperations = {
  status: operation(
    "读取工作台运行状态",
    object(),
    serviceStatus,
    "读取端口与运行状态。"
  ),
  save: operation(
    "保存工作台端口",
    object({
      revision: int("读取时配置版本", 0),
      port: int("固定监听端口", 1024, 65535),
    }),
    serviceStatus,
    "变更共享工作台端口并重启。",
    { revision: 0, port: 19830 }
  ),
  reload: operation(
    "重启或重新连接会话工作台",
    object(),
    object({ version: int("完成重启或连接的时间戳", 0) }),
    "重启 Moon 启动的工作台，或重新连接匹配的服务。"
  ),
  getConfig: operation(
    "读取会话索引策略与同步状态",
    object(),
    object({
      moduleEnabled: bool("模块是否启用"),
      policyVersion: int("策略版本", 0),
      config: { type: "object" },
      syncMeta: { type: "array", items: { type: "object" } },
    }),
    "读取来源开关、排除目录、L3 可见性与同步状态。"
  ),
  saveConfig: operation(
    "更新会话索引策略",
    object(
      {
        sources: { type: "object" },
        excludePaths: { type: "array", items: str("排除目录绝对路径") },
        l3Visibility: { type: "object" },
        overlayCopyMode: str("浮窗默认复制模式"),
      },
      []
    ),
    object({
      config: { type: "object" },
      policyVersion: int("策略版本", 0),
      purged: int("已清理记录数", 0),
    }),
    "更新策略并立即清理已禁用来源或排除目录的派生缓存。"
  ),
  reindex: operation(
    "触发全量重建会话索引",
    object(),
    object({ ok: bool("是否已触发"), status: str("状态") }),
    "异步触发一次全量只读扫描。"
  ),
}
