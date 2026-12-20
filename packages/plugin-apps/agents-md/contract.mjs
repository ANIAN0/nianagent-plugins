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

const int = (description, minimum = 0, maximum) => ({
  type: "integer",
  description,
  minimum,
  ...(maximum === undefined ? {} : { maximum }),
})

const snippetSchema = object({
  id: str("片段唯一标识", { minLength: 1, maxLength: 128 }),
  name: str("片段名称", { minLength: 1, maxLength: 120 }),
  content: str("片段 Markdown 内容", { maxLength: 200_000 }),
  source: {
    type: "string",
    enum: ["manual", "plugin"],
    description: "来源（manual 手动添加，plugin 插件提供）",
  },
})

const templateSchema = object({
  id: str("模板唯一标识", { minLength: 1, maxLength: 128 }),
  name: str("模板名称", { minLength: 1, maxLength: 120 }),
  snippetIds: {
    type: "array",
    items: str("片段标识", { minLength: 1, maxLength: 128 }),
    maxItems: 64,
    uniqueItems: true,
    description: "按顺序引用的片段标识列表",
  },
})

const projectBindingStatusEnum = [
  "synced",
  "outdated",
  "drifted",
  "unbound",
  "missing",
  "unavailable",
]

const projectSummarySchema = object({
  id: str("项目唯一标识"),
  name: str("项目名称"),
  path: str("项目绝对路径"),
  source: {
    type: "string",
    enum: ["workspace", "custom"],
    description: "来源（workspace 已注册工作区，custom 手动登记）",
  },
  status: {
    type: "string",
    enum: projectBindingStatusEnum,
    description: "AGENTS.md 绑定与同步状态",
  },
  filePath: str("目标 AGENTS.md 绝对路径"),
  updatedAt: str("文件最后修改时间，无文件时为空"),
  lineCount: int("文件行数", 0),
  unavailableReason: str("目录不可访问时的原因"),
  templateId: str("绑定的模板标识，未绑定模板时为空"),
  templateName: str("绑定的模板名称，未绑定模板时为空"),
  snippetIds: {
    type: "array",
    items: str("片段标识"),
    description: "项目当前绑定的有序片段标识列表",
  },
})

export const agentsMdStatusSchema = object({
  revision: int("插件状态版本号", 0),
  updatedAt: str("资产库最近保存时间"),
  snippets: {
    type: "array",
    items: snippetSchema,
    maxItems: 128,
    description: "可复用片段库",
  },
  templates: {
    type: "array",
    items: templateSchema,
    maxItems: 64,
    description: "有序片段组合模板库",
  },
  projects: {
    type: "array",
    items: projectSummarySchema,
    description: "已登记项目的 AGENTS.md 绑定与同步状态列表",
  },
})

const projectDetailSchema = object({
  id: str("项目唯一标识"),
  name: str("项目名称"),
  path: str("项目绝对路径"),
  filePath: str("目标 AGENTS.md 绝对路径"),
  status: {
    type: "string",
    enum: projectBindingStatusEnum,
  },
  exists: { type: "boolean" },
  content: str("项目当前 AGENTS.md 全文"),
  updatedAt: str("文件最后修改时间"),
  lineCount: int("文件行数", 0),
  templateId: str("绑定的模板标识"),
  templateName: str("绑定的模板名称"),
  snippetIds: { type: "array", items: str("片段标识") },
  diff: str("与绑定目标同步后的行级差异（legacy unified 行格式）"),
})

const publicationId = str("发布预览和结果查询 ID", {
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
})

const publicationInput = {
  revision: int("预览时的资产库版本", 0),
  paths: {
    type: "array",
    items: str("目标项目绝对路径", { minLength: 1, maxLength: 4096 }),
    minItems: 1,
    maxItems: 256,
  },
}

const publicationTarget = { path: str("目标项目路径"), name: str("项目名称") }

const previewSchema = object({
  publicationId,
  targets: {
    type: "array",
    items: object({
      ...publicationTarget,
      exists: { type: "boolean" },
      composed: { type: "boolean" },
      actionLabel: str("本次目标操作说明"),
      conflict: str("非空时跳过本项目"),
      canMerge: { type: "boolean" },
      warning: str("需要确认的风险"),
      unchanged: { type: "boolean" },
      added: int("新增行数"),
      removed: int("删除行数"),
    }),
  },
})
const detailInput = { publicationId, path: publicationTarget.path }
const replaceResultSchema = object({
  publicationId,
  state: { type: "string", enum: ["previewed", "finished"] },
  results: {
    type: "array",
    items: object({
      ...publicationTarget,
      outcome: {
        type: "string",
        enum: [
          "pending",
          "created",
          "replaced",
          "unchanged",
          "conflict",
          "failed",
          "stopped",
          "unknown",
        ],
      },
      reason: str("冲突、失败、停止或待核对的原因"),
    }),
  },
})

const operation = (title, input, value, effect, example = {}) => ({
  title,
  input,
  output: object({ value }),
  documentationOutput: object({ value }),
  module: "AGENTS.md 管理",
  remote: false,
  effect,
  example,
  condition: "仅本机工作台或 Moon 调用，托管运行时需启用 AGENTS.md 管理。",
  errors:
    "状态版本冲突、目录不可访问、未登记路径、片段定位冲突或磁盘写入失败。",
})

export const agentsMdModule = {
  source: "backend/plugins/agents-md/host.mjs",
  storage: "plugins/agents-md/state.json、plugins/agents-md/publications/",
  responsibility:
    "统一维护 AGENTS.md 片段库与模板库，消费已登记项目列表并按绑定关系同步或应用模板。",
}

export const agentsMdOperations = {
  status: operation(
    "读取 AGENTS.md 片段库、模板库与项目同步状态",
    object({ libraryOnly: { type: "boolean" } }, []),
    agentsMdStatusSchema,
    "读取片段库、模板库及所有已登记项目的 AGENTS.md 绑定与同步状态。"
  ),
  saveSnippets: operation(
    "保存片段库",
    object({
      revision: int("读取时状态版本", 0),
      snippets: {
        type: "array",
        items: snippetSchema,
        maxItems: 128,
      },
    }),
    agentsMdStatusSchema,
    "保存片段的新增、编辑或删除，自动清理模板中的失效引用并重新计算项目同步状态。",
    { revision: 0, snippets: [] }
  ),
  saveTemplates: operation(
    "保存模板库",
    object({
      revision: int("读取时状态版本", 0),
      templates: {
        type: "array",
        items: templateSchema,
        maxItems: 64,
      },
    }),
    agentsMdStatusSchema,
    "保存模板的新增、编辑、重排或删除，并重新计算项目同步状态。",
    { revision: 0, templates: [] }
  ),
  readProject: operation(
    "读取指定项目的 AGENTS.md 内容与同步差异",
    object({
      path: str("已登记项目绝对路径", { minLength: 1, maxLength: 4096 }),
    }),
    projectDetailSchema,
    "读取已登记项目的 AGENTS.md 全文、绑定信息及与上游最新片段的差异。",
    { path: "C:\\workspace\\demo" }
  ),
  projectLibrary: operation(
    "读取项目可用的片段库、模板库及当前绑定状态",
    object({ projectId: str("项目 ID") }),
    object({
      snippets: { type: "array", items: snippetSchema },
      templates: { type: "array", items: templateSchema },
      binding: object({
        status: { type: "string", enum: projectBindingStatusEnum },
        templateId: str("绑定的模板标识"),
        templateName: str("绑定的模板名称"),
        snippetIds: { type: "array", items: str("片段标识") },
      }),
    }),
    "供项目管理插件只读消费片段库、模板库及当前项目的绑定状态。"
  ),
  previewProjectEdit: operation(
    "预览单项目指令编辑或模板片段组合",
    object(
      {
        projectId: str("项目 ID"),
        original: str("打开时原文"),
        exists: { type: "boolean" },
        content: str("拟写入正文", { maxLength: 500000 }),
        templateId: str("应用的模板 ID", { maxLength: 128 }),
        snippetIds: {
          type: "array",
          items: str("片段 ID"),
          uniqueItems: true,
        },
        sync: {
          type: "boolean",
          description: "是否按当前绑定同步上游最新片段",
        },
        resolution: str("手工合并全文", { maxLength: 500000 }),
      },
      ["projectId", "original", "exists"]
    ),
    object({
      publicationId,
      revision: int("配置版本"),
      path: str("项目路径"),
      diff: str("正文差异"),
      warning: str("清空内容或变更绑定的提示"),
    }),
    "记录磁盘基线并计算目标正文与行级差异。"
  ),
  previewDetail: operation(
    "查看发布差异",
    object(detailInput),
    object({
      original: str("当前正文"),
      proposed: str("拟写入正文"),
      template: str("模板或片段全文"),
      diff: str("逐行差异"),
    }),
    "读取预览时已冻结的目标内容。"
  ),
  resolvePreview: operation(
    "合并冲突并重新预览",
    object({
      ...detailInput,
      resolution: str("合并后的完整文件", { maxLength: 16000000 }),
    }),
    previewSchema,
    "在原快照上合并并返回新的预览编号。"
  ),
  recentPublication: operation(
    "恢复并读取最近发布",
    object(),
    object({ id: str("最近完成发布的编号，尚无时为空") }),
    "核对中断的发布并恢复已写入的绑定。"
  ),
  previewSync: operation(
    "预览批量同步或应用模板到项目",
    object(
      {
        ...publicationInput,
        templateId: str("要应用的模板 ID，省略时按各项目现有绑定同步", {
          maxLength: 128,
        }),
      },
      ["revision", "paths"]
    ),
    previewSchema,
    "为目标项目逐一计算合并后的 AGENTS.md 并记录快照，预览保留 30 分钟。",
    { revision: 0, paths: ["C:\\workspace\\demo"] }
  ),
  replaceProjects: operation(
    "执行已预览的 AGENTS.md 写入",
    object(
      {
        ...publicationInput,
        publicationId,
        confirmedPaths: { ...publicationInput.paths, minItems: 0 },
      },
      ["revision", "paths", "publicationId"]
    ),
    replaceResultSchema,
    "凭预览 ID 逐项复核磁盘快照并写入。同一 ID 重试只读取原结果。",
    {
      revision: 0,
      paths: ["C:\\workspace\\demo"],
      publicationId: "01234567-89ab-4cde-8012-3456789abcde",
    }
  ),
  replaceResult: operation(
    "查询 AGENTS.md 发布结果",
    object({ publicationId }),
    replaceResultSchema,
    "读取预览状态或本次操作的每项目标结果。",
    { publicationId: "01234567-89ab-4cde-8012-3456789abcde" }
  ),
}
