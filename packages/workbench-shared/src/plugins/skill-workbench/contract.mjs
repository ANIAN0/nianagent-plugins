// @ts-check
const object = (properties = {}, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
})
/** @param {string} description */
const str = (description, extra = {}) => ({
  type: "string",
  description,
  ...extra,
})
/** @param {string} description @param {number} minimum @param {number} [maximum] */
const int = (description, minimum, maximum) => ({
  type: "integer",
  description,
  minimum,
  ...(maximum === undefined ? {} : { maximum }),
})

const serviceStatus = object({
  running: { type: "boolean" },
  url: str("仅 loopback 的 Skill 工作台地址"),
  port: int("配置端口", 1024, 65535),
  revision: int("配置版本", 0),
  issue: str("监听错误"),
  logIssue: str("日志写入故障"),
})

/**
 * @param {string} title
 * @param {Record<string, unknown>} input
 * @param {Record<string, unknown>} value
 * @param {string} effect
 */
const operation = (title, input, value, effect, example = {}) => ({
  title,
  input,
  output: object({ value }),
  documentationOutput: object({ value }),
  module: "Moon Skill 工作台",
  remote: false,
  effect,
  example,
  condition:
    "本机工作台通过同源 HTTP 提供管理操作；Moon 项目管理与工具通过插件适配层调用。",
  errors: "名称冲突、条目缺失、存储故障或服务已停止；不会静默重建数据。",
})

const key = str("标识", { pattern: "^[a-zA-Z0-9_-]{1,128}$" })
const token = str("预览标识", { pattern: "^[0-9a-f-]{36}$" })
const summary = object({ outcome: str("状态"), reason: str("详情") })
const labels = {
  type: "array",
  maxItems: 64,
  uniqueItems: true,
  items: str("标签", { minLength: 1, maxLength: 80 }),
}
const libraryPreferences = object({
  revision: int("版本", 0),
  tags: { type: "object", additionalProperties: labels },
  presets: {
    type: "object",
    additionalProperties: { type: "array", items: key },
  },
})
export const skillWorkbenchOperations = {
  previewLibraryAction: operation(
    "预览库条目操作",
    object(
      {
        id: key,
        action: { enum: ["export", "delete"] },
        directory: str("导出父目录"),
      },
      ["id", "action"]
    ),
    object({ previewId: token, diff: str("影响范围") }),
    "核对导出位置或受影响的项目链接。"
  ),
  applyLibraryAction: operation(
    "确认库条目操作",
    object({ previewId: token }),
    summary,
    "执行导出或删除并保存回执。"
  ),
  activity: operation(
    "查看活动",
    object(),
    {
      type: "array",
      items: object(
        Object.fromEntries(
          ["id", "time", "action", "entry", "target", "outcome", "reason"].map(
            (key) => [key, str("活动字段")]
          )
        )
      ),
    },
    "读取操作记录。"
  ),
  previewLocation: operation(
    "预览全局目录变更",
    object({ destination: str("新目录绝对路径") }),
    object({ previewId: token, diff: str("影响范围") }),
    "核对当前库和链接。"
  ),
  applyLocation: operation(
    "迁移全局目录",
    object({ previewId: token }),
    summary,
    "移动整库，在原路径保留目录链接。"
  ),
  marketSearch: operation(
    "搜索 skills.sh",
    object({ query: str("关键词", { minLength: 2, maxLength: 200 }) }),
    {
      type: "array",
      items: object({
        name: str("名称"),
        url: str("条目地址"),
        source: str("仓库"),
      }),
    },
    "查询 skills.sh 公开搜索。"
  ),
  preferences: operation(
    "查看标签与预设",
    object(),
    libraryPreferences,
    "读取库整理信息。"
  ),
  saveLabels: operation(
    "保存条目标签",
    object({ revision: int("配置版本", 0), id: key, tags: labels }),
    libraryPreferences,
    "更新指定条目标签。"
  ),
  savePreset: operation(
    "保存命名预设",
    object({
      revision: int("配置版本", 0),
      name: str("预设名", { minLength: 1, maxLength: 80 }),
      members: { type: "array", uniqueItems: true, items: key },
    }),
    libraryPreferences,
    "保存预设成员，空成员删除预设。"
  ),
  listInstallations: operation(
    "查看项目安装位置",
    object({ projectId: key }, []),
    {
      type: "array",
      items: object({
        projectId: key,
        name: str("项目名"),
        error: str("错误"),
        items: {
          type: "array",
          items: object({
            name: str("目录名"),
            libraryId: str("库条目"),
            path: str("安装路径"),
            resolved: str("实际目录"),
            location: str("位置"),
            state: str("状态"),
          }),
        },
      }),
    },
    "盘点项目的实际目录和绑定。"
  ),
  previewUpdate: operation(
    "比较外部来源",
    object(
      {
        id: key,
        decisions: {
          type: "object",
          additionalProperties: { enum: ["local", "library"] },
        },
      },
      ["id"]
    ),
    object({
      previewId: token,
      ...Object.fromEntries(
        ["changes", "local", "conflicts", "affected"].map((key) => [
          key,
          { type: "array", items: str("文件或路径") },
        ])
      ),
    }),
    "比较基线、本地和上游。"
  ),
  applyUpdate: operation(
    "更新外部共享源",
    object({ previewId: token }),
    summary,
    "保存选定内容和来源修订。"
  ),
  libraryList: operation(
    "读取技能库",
    object(),
    object({
      globalDirectory: str("Moon 全局 Skill 目录"),
      authored: {
        type: "array",
        items: object({
          id: key,
          name: str("条目信息"),
          slug: key,
          description: str("说明"),
          history: str("历史来源证据"),
          version: int("版本", 0),
          source: str("条目信息"),
        }),
      },
      external: {
        type: "array",
        items: object({
          id: key,
          name: str("条目信息"),
          slug: key,
          description: str("说明"),
          origin: str("条目信息"),
          subdir: str("条目信息"),
          revision: str("条目信息"),
          source: str("条目信息"),
          kind: str("条目信息"),
        }),
      },
      authoredError: str("工作台错误"),
      externalError: str("外部库错误"),
    }),
    "读取两类条目。"
  ),
  previewImport: operation(
    "预览外部来源",
    object({ origin: str("本机绝对目录或 Git 仓库") }),
    object({
      previewId: token,
      revision: str("修订"),
      issues: { type: "array", items: str("成员读取错误") },
      candidates: {
        type: "array",
        items: object({
          key: token,
          slug: key,
          subdir: str("子目录"),
          name: str("名称"),
          description: str("说明"),
        }),
      },
    }),
    "暂存候选。"
  ),
  applyImport: operation(
    "收入外部库",
    object({
      previewId: token,
      keys: { type: "array", minItems: 1, uniqueItems: true, items: token },
    }),
    { type: "array", items: key },
    "复核选定原包并保存。"
  ),
  importResult: operation(
    "读取逐项入库回执",
    object({ previewId: token }),
    {
      type: "array",
      items: object({
        key: token,
        id: str("外部 ID"),
        outcome: str("状态"),
        reason: str("详情"),
      }),
    },
    "读取入库结果。"
  ),
  updateResult: operation(
    "读取外部更新回执",
    object({ previewId: token }),
    summary,
    "读取更新状态。"
  ),
  libraryDetail: operation(
    "查看外部原包",
    object({ id: key, file: str("相对路径") }, ["id"]),
    object({
      files: { type: "array", items: str("文件") },
      file: str("当前文件"),
      binary: { type: "boolean" },
      content: str("文本或 base64"),
    }),
    "读取原包文件。"
  ),
  sharedSources: operation(
    "读取共享源登记",
    object(),
    { type: "array", items: str("共享源路径") },
    "仅读取已登记的共享目录。"
  ),
  listProjectSkills: operation(
    "列出项目 Skill 库",
    object(),
    {
      type: "array",
      items: object({
        id: key,
        name: str("名称"),
        slug: key,
        version: int("已发布版本", 0),
        source: str("共享源路径"),
      }),
    },
    "查询工作台和共享源登记。"
  ),
  previewInstall: operation(
    "预览项目 Skill 操作",
    object(
      {
        projectId: key,
        libraryId: key,
        location: {
          type: "string",
          enum: [".agents/skills", ".claude/skills"],
        },
        mode: {
          type: "string",
          enum: ["source", "link", "unlink", "publish", "takeover"],
        },
        decisions: {
          type: "object",
          additionalProperties: { type: "string", enum: ["local", "library"] },
        },
      },
      ["projectId", "libraryId", "location", "mode"]
    ),
    {
      oneOf: [
        object({ previewId: token, diff: str("操作摘要") }),
        object({ conflicts: { type: "array", items: str("冲突文件") } }),
      ],
    },
    "检查项目目录、安装位置和共享源。"
  ),
  applyInstall: operation(
    "应用项目 Skill 操作",
    object({ previewId: token }),
    summary,
    "复核项目与共享源并更新安装关系。"
  ),
  installResult: operation(
    "读取项目 Skill 操作回执",
    object({ previewId: token }),
    summary,
    "读取原操作结果。"
  ),
  status: operation(
    "读取 Skill 工作台运行状态",
    object(),
    serviceStatus,
    "读取端口与运行状态。"
  ),
  save: operation(
    "保存 Skill 工作台端口",
    object({
      revision: int("读取时配置版本", 0),
      port: int("固定监听端口", 1024, 65535),
    }),
    serviceStatus,
    "端口变更先确认新监听可用，再一起切换笔记和 Skill 的地址。",
    { revision: 0, port: 19830 }
  ),
  reload: operation(
    "重启 Skill 工作台进程",
    object(),
    object({ version: int("重启后的实例版本", 0) }),
    "重启 Moon 启动的共享工作台，或重新连接匹配的服务。笔记和 Skill 会短暂中断。在线的外部工作台由原启动者重启。"
  ),
}
