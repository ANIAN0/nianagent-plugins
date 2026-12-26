const object = (properties = {}, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
})
const text = { type: "string" }
const id = { type: "string", minLength: 1, maxLength: 128 }
const array = (items) => ({ type: "array", items })
const flag = { type: "boolean" }
const int = (description, minimum = 0, maximum) => ({
  type: "integer",
  description,
  minimum,
  ...(maximum === undefined ? {} : { maximum }),
})
const str = (description, extra = {}) => ({
  type: "string",
  description,
  ...extra,
})

const workspaceMetadataSchema = object(
  {
    workspaceId: str("关联的 Moon 工作区 ID"),
    label: str("项目展示标签", { maxLength: 128 }),
    tags: {
      type: "array",
      items: str("项目标签", { maxLength: 64 }),
      maxItems: 32,
    },
    plugins: {
      type: "object",
      additionalProperties: {
        type: "object",
        additionalProperties: true,
      },
    },
    updatedAt: str("元数据更新时间"),
  },
  []
)

const project = object(
  {
    id,
    name: text,
    path: text,
    sources: array(text),
    aliases: array(text),
    available: flag,
    workspaceId: text,
    metadata: workspaceMetadataSchema,
  },
  ["id", "name", "path", "sources", "aliases", "available"]
)

const identity = { projectId: id }
const operation = (title, input, value, effect) => ({
  title,
  input,
  output: object({ value }),
  documentationOutput: object({ value }),
  effect,
  module: "项目管理",
  remote: false,
  example: {},
  condition: "本机项目管理插件已启用。",
  errors: "项目不可访问、资源不可用或预览已失效。",
})
const uuid = {
  type: "string",
  pattern: "^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$",
}
const client = {
  type: "string",
  enum: ["Moon / Pi", "Codex", "Claude Code", "Antigravity"],
}
const section = (row) => object({ items: array(row), error: text })
const skillSection = section(
  object(
    {
      name: text,
      path: text,
      libraryId: text,
      resolved: text,
      location: text,
      state: {
        type: "string",
        enum: [
          "missing",
          "redirected",
          "copy",
          "unknownLink",
          "local",
          "sharedLink",
          "source",
          "missingManifest",
          "broken",
          "unreadable",
        ],
      },
    },
    ["name", "path", "resolved", "location", "state"]
  )
)
const mcpSection = section(
  object({
    name: text,
    path: text,
    client,
    scope: { enum: ["personal", "project"] },
    state: { const: "unverified" },
  })
)

const projectBindingStatusEnum = [
  "synced",
  "outdated",
  "drifted",
  "unbound",
  "missing",
  "unavailable",
]

const bindingSchema = object({
  status: {
    type: "string",
    enum: projectBindingStatusEnum,
  },
  templateId: text,
  templateName: text,
  snippetIds: array(id),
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

const agentsProjectSummarySchema = object({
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

const agentsStatusSchema = object({
  revision: int("资产库版本号", 0),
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
    items: agentsProjectSummarySchema,
    description: "已登记项目的 AGENTS.md 绑定与同步状态列表",
  },
})

const agentsProjectDetailSchema = object({
  id: str("项目唯一标识"),
  name: str("项目名称"),
  path: str("项目绝对路径"),
  filePath: str("目标 AGENTS.md 绝对路径"),
  status: {
    type: "string",
    enum: projectBindingStatusEnum,
  },
  exists: flag,
  content: str("项目当前 AGENTS.md 全文"),
  updatedAt: str("文件最后修改时间"),
  lineCount: int("文件行数", 0),
  templateId: str("绑定的模板标识"),
  templateName: str("绑定的模板名称"),
  snippetIds: { type: "array", items: str("片段标识") },
  diff: str("与绑定目标同步后的行级差异"),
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

const agentsPreviewSchema = object({
  publicationId,
  targets: {
    type: "array",
    items: object({
      ...publicationTarget,
      exists: flag,
      composed: flag,
      actionLabel: str("本次目标操作说明"),
      conflict: str("非空时跳过本项目"),
      canMerge: flag,
      warning: str("需要确认的风险"),
      unchanged: flag,
      added: int("新增行数"),
      removed: int("删除行数"),
    }),
  },
})

const agentsDetailInput = { publicationId, path: publicationTarget.path }

const agentsReplaceResultSchema = object({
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

const entryName = { type: "string", pattern: "^[A-Za-z0-9_-]{1,128}$" }
const change = {
  oneOf: [
    object({ kind: { const: "mcp.cleanup" }, entryName }),
    object(
      {
        kind: { const: "skill.bind" },
        libraryId: id,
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
      ["kind", "libraryId", "location", "mode"]
    ),
    object(
      {
        kind: { const: "mcp.update" },
        definitionId: id,
        definitionSource: { type: "string", enum: ["moon", "definition"] },
        target: client,
        entryName,
      },
      ["kind", "definitionId", "target", "entryName"]
    ),
    object(
      {
        kind: { const: "mcp.bind" },
        definitionId: id,
        definitionSource: { type: "string", enum: ["moon", "definition"] },
        targets: { ...array(client), minItems: 1, uniqueItems: true },
        entryName,
      },
      ["kind", "definitionId", "targets", "entryName"]
    ),
    object({ kind: { const: "mcp.remove" }, target: client, entryName }),
    object({
      kind: { const: "agents.edit" },
      content: { type: "string", maxLength: 500000 },
    }),
    object(
      {
        kind: { const: "agents.compose" },
        templateId: { type: "string", maxLength: 128 },
        snippetIds: { ...array(id), uniqueItems: true },
        resolution: text,
      },
      ["kind", "snippetIds"]
    ),
    object({
      kind: { const: "agents.sync" },
    }),
  ],
}
export const projectManagerModule = {
  source: "backend/plugins/project-manager/host.mjs",
  storage:
    "projects.json、plugins/project-manager/（含 agents-state.json 与 agents-publications/）",
  responsibility:
    "统一管理项目目录登记、工作区元数据、Skills、MCP 与 AGENTS.md 片段/模板库及批量同步。",
}
export const projectManagerOperations = {
  inheritedMcp: operation(
    "读取个人服务来源",
    object(identity),
    mcpSection,
    "仅返回名称、客户端及来源文件。"
  ),
  importMcp: operation(
    "从项目配置登记服务定义",
    object({ ...identity, target: client, entryName }),
    id,
    "登记可转换的基本定义。"
  ),
  listSkills: operation(
    "列出 Skill 库",
    object(identity),
    array(
      object({
        id,
        name: text,
        slug: text,
        version: { type: "integer" },
        source: text,
      })
    ),
    "从 Skill 工作台读取。"
  ),
  listDefinitions: operation(
    "读取 MCP 定义库",
    object(),
    array(id),
    "列出被动定义。"
  ),
  listMoonMcps: operation(
    "读取 Moon 已配置的 MCP 服务",
    object(),
    array(
      object({
        name: text,
        transport: { type: "string", enum: ["stdio", "http"] },
        command: text,
        url: text,
        description: text,
        enabled: flag,
      })
    ),
    "直接读取 Moon 设置中的全局 MCP 服务列表。"
  ),
  readDefinition: operation(
    "读取服务定义",
    object({ name: entryName }),
    object({
      name: entryName,
      command: text,
      url: text,
      args: array(text),
      envRefs: { type: "object", additionalProperties: text },
      headerRefs: { type: "object", additionalProperties: text },
      revision: { type: "integer" },
    }),
    "读取定义与凭据引用。"
  ),
  saveDefinition: operation(
    "登记 MCP 定义",
    object(
      {
        name: entryName,
        command: text,
        args: array(text),
        url: text,
        envRefs: { type: "object", additionalProperties: id },
        headerRefs: { type: "object", additionalProperties: id },
        expectedRevision: { type: "integer", minimum: 1 },
      },
      ["name", "command", "args", "url"]
    ),
    id,
    "写入定义库，不启用个人服务。"
  ),
  projectTrust: operation(
    "查看或更新 Pi 项目信任",
    object({ ...identity, trusted: flag }, ["projectId"]),
    flag,
    "显式确认后更新 Pi 信任记录。"
  ),
  verifyMcp: operation(
    "验证项目 MCP",
    object({ ...identity, entryName: id }),
    object({ state: text, testedAt: text, error: text }),
    "验证已信任的 Pi 项目服务并记录工具目录。"
  ),
  listProjects: operation(
    "列出项目",
    object({ query: text }, []),
    array(project),
    "合并手动登记目录、聊天工作区与增量工作区元数据。"
  ),
  updateProjectMetadata: operation(
    "更新项目工作区元数据",
    object(
      {
        ...identity,
        label: str("项目展示标签", { maxLength: 128 }),
        tags: {
          type: "array",
          items: str("项目标签", { maxLength: 64 }),
          maxItems: 32,
        },
      },
      ["projectId"]
    ),
    workspaceMetadataSchema,
    "更新 projects.json 中该项目的增量工作区元数据（workspaceMeta）。"
  ),
  chooseDirectory: operation(
    "通过系统目录选择器登记目录",
    object(),
    object({ cancelled: flag, path: text }),
    "经宿主选择器登记项目目录。"
  ),
  addDirectory: operation(
    "按路径登记项目目录",
    object({ path: { type: "string", minLength: 1, maxLength: 4096 } }),
    object({ path: text }),
    "校验绝对路径为可读目录后登记到项目清单。"
  ),
  relocateProject: operation(
    "重新关联项目目录",
    object(
      {
        ...identity,
        newPath: str("新目录的绝对路径", { minLength: 1, maxLength: 4096 }),
        expectedOldPath: str("预期的原登记路径", { minLength: 1, maxLength: 4096 }),
      },
      ["projectId", "newPath"]
    ),
    object({ ...identity, path: text }),
    "保留手动登记项目的 ID、标签和模板绑定，仅更新目录，不迁移工作区或信任。"
  ),
  unregister: operation(
    "取消登记",
    object(identity),
    object({ removed: flag }),
    "移除手动来源。"
  ),
  inspectProject: operation(
    "读取项目配置",
    object(identity),
    object({
      revision: uuid,
      skills: skillSection,
      mcp: mcpSection,
      agents: object(
        {
          content: text,
          exists: flag,
          error: text,
          binding: bindingSchema,
          libraryError: text,
        },
        ["content", "exists", "error"]
      ),
    }),
    "读取磁盘配置与 AGENTS.md 绑定状态，不执行项目服务。"
  ),
  listLibrary: operation(
    "读取可用片段与模板库",
    object(identity),
    object({
      snippets: array(object({ id, name: text, content: text })),
      templates: array(object({ id, name: text, snippetIds: array(id) })),
      binding: bindingSchema,
    }),
    "读取内置 AGENTS.md 片段库、模板库与当前项目绑定状态。"
  ),
  agentsStatus: operation(
    "读取 AGENTS.md 片段库、模板库与项目同步状态",
    object({ libraryOnly: flag }, []),
    agentsStatusSchema,
    "读取片段库、模板库及所有已登记项目的 AGENTS.md 绑定与同步状态。"
  ),
  saveSnippets: operation(
    "保存 AGENTS.md 片段库",
    object({
      revision: int("读取时状态版本", 0),
      snippets: {
        type: "array",
        items: snippetSchema,
        maxItems: 128,
      },
    }),
    agentsStatusSchema,
    "保存片段的新增、编辑或删除，自动清理模板中的失效引用并重新计算项目同步状态。"
  ),
  saveTemplates: operation(
    "保存 AGENTS.md 模板库",
    object({
      revision: int("读取时状态版本", 0),
      templates: {
        type: "array",
        items: templateSchema,
        maxItems: 64,
      },
    }),
    agentsStatusSchema,
    "保存模板的新增、编辑、重排或删除，并重新计算项目同步状态。"
  ),
  readAgentsProject: operation(
    "读取指定项目的 AGENTS.md 内容与同步差异",
    object({
      path: str("已登记项目绝对路径", { minLength: 1, maxLength: 4096 }),
    }),
    agentsProjectDetailSchema,
    "读取已登记项目的 AGENTS.md 全文、绑定信息及与上游最新片段的差异。"
  ),
  previewAgentsSync: operation(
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
    agentsPreviewSchema,
    "为目标项目逐一计算合并后的 AGENTS.md 并记录快照，预览保留 30 分钟。"
  ),
  previewAgentsDetail: operation(
    "查看 AGENTS.md 发布差异",
    object(agentsDetailInput),
    object({
      original: str("当前正文"),
      proposed: str("拟写入正文"),
      template: str("模板或片段全文"),
      diff: str("逐行差异"),
    }),
    "读取预览时已冻结的目标内容。"
  ),
  resolveAgentsPreview: operation(
    "合并 AGENTS.md 冲突并重新预览",
    object({
      ...agentsDetailInput,
      resolution: str("合并后的完整文件", { maxLength: 16000000 }),
    }),
    agentsPreviewSchema,
    "在原快照上合并并返回新的预览编号。"
  ),
  applyAgentsSync: operation(
    "执行已预览的 AGENTS.md 批量写入",
    object(
      {
        ...publicationInput,
        publicationId,
        confirmedPaths: { ...publicationInput.paths, minItems: 0 },
      },
      ["revision", "paths", "publicationId"]
    ),
    agentsReplaceResultSchema,
    "凭预览 ID 逐项复核磁盘快照并写入。同一 ID 重试只读取原结果。"
  ),
  agentsSyncResult: operation(
    "查询 AGENTS.md 发布结果",
    object({ publicationId }),
    agentsReplaceResultSchema,
    "读取预览状态或本次操作的每项目标结果。"
  ),
  recentAgentsPublication: operation(
    "恢复并读取最近 AGENTS.md 发布",
    object(),
    object({ id: str("最近完成发布的编号，尚无时为空") }),
    "核对中断的发布并恢复已写入的绑定。"
  ),
  previewChange: operation(
    "预览项目修改",
    object({ ...identity, expectedRevision: uuid, change }),
    {
      oneOf: [
        object({ previewId: uuid, diff: text, warning: text, reveal: flag }, [
          "previewId",
          "diff",
        ]),
        object({ conflicts: array(text) }),
      ],
    },
    "记录修改前提并返回差异，未提交的预览保留 30 分钟。"
  ),
  revealChange: operation(
    "查看本次 MCP 预览中变更字段的原值和新值",
    object({ ...identity, previewId: uuid }),
    text,
    "仅在本机按需读取未完成目标的变更字段。"
  ),
  applyChange: operation(
    "应用预览",
    object({ previewId: uuid, requestId: uuid }),
    object({ outcome: text, reason: text, written: array(text) }, [
      "outcome",
      "reason",
    ]),
    "重核磁盘并提交原预览。"
  ),
  getReceipt: operation(
    "查询操作回执",
    object({ requestId: uuid }),
    object(
      {
        outcome: text,
        reason: text,
        written: array(text),
        diff: text,
        warning: text,
        reveal: flag,
        format: text,
        previewId: uuid,
      },
      ["outcome", "reason", "previewId", "diff", "format", "warning", "reveal"]
    ),
    "查询最近 30 天的操作回执。"
  ),
  readMoonProjectConfig: operation(
    "读取项目 .moon-project.json 配置",
    object(identity),
    object(
      {
        exists: flag,
        version: int("配置契约版本", 1),
        purpose: str("项目用途摘要", { maxLength: 500 }),
        inheritGlobal: object({
          instructions: flag,
          skills: flag,
          mcp: flag,
        }),
      },
      ["exists", "version", "purpose", "inheritGlobal"]
    ),
    "读取项目目录中的可选 .moon-project.json 调度元数据与全局继承策略。"
  ),
  saveMoonProjectConfig: operation(
    "保存项目 .moon-project.json 配置",
    object(
      {
        ...identity,
        purpose: str("项目用途摘要", { maxLength: 500 }),
        inheritGlobal: object(
          {
            instructions: flag,
            skills: flag,
            mcp: flag,
          },
          []
        ),
      },
      ["projectId"]
    ),
    object(
      {
        exists: flag,
        version: int("配置契约版本", 1),
        purpose: str("项目用途摘要", { maxLength: 500 }),
        inheritGlobal: object({
          instructions: flag,
          skills: flag,
          mcp: flag,
        }),
      },
      ["exists", "version", "purpose", "inheritGlobal"]
    ),
    "保存项目目录的 .moon-project.json（用途摘要与全局继承开关）。"
  ),
}
