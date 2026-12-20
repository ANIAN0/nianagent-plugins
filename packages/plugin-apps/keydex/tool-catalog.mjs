import { schema } from "@moon/plugin-app-kit/tools.mjs";
const { object, string: str, integer: int, boolean: bool } = schema;
export const READ_ONLY_TOOLS = new Set([
  "get_status",
  "pm_list_projects",
  "pm_query_workbench",
  "pm_get_project_metadata",
  "pm_query_issues",
  "pm_get_issue",
  "pm_query_iterations",
  "pm_query_docs",
  "pm_get_doc",
  "pm_query_affairs",
  "kb_list_spaces",
  "kb_search",
  "kb_get_tree",
  "kb_read_file",
  "collaboration_query_items",
  "notice_list",
  "api_read",
]);
export const DESTRUCTIVE_TOOLS = new Set(["api_write"]);
import { declareApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";

const projectPaging = object({
  offset: int("从第几项开始，默认 0", 0),
  limit: int("返回数量，默认 100", 1, 100),
});
export const toolSpecifications = [
  {
    shareable: true,
    name: "get_status",
    description: "检查本机 Keydex 服务连通性、当前登录身份、PM 平台登录状态及已加入的项目列表。",
    inputSchema: projectPaging,
  },
  {
    shareable: true,
    name: "pm_list_projects",
    description: "列出当前用户在 Keydex PM 平台已加入的所有项目（含 projectKey 与名称）。",
    inputSchema: projectPaging,
  },
  {
    shareable: true,
    name: "pm_query_workbench",
    description: "跨项目查询个人工作台中的事项、待办或风险（按 start/doing/done 状态分组）。",
    inputSchema: object({
      stateCategory: str("状态大类：start（待开始）、doing（进行中）、done（已完成）", {
        enum: ["start", "doing", "done"],
      }),
      keyword: str("关键词模糊搜索", { maxLength: 128 }),
      projectKeys: {
        type: "array",
        description: "按项目 key 过滤",
        items: str("项目 key"),
        maxItems: 50,
      },
      itemTypes: {
        type: "array",
        description: "按对象类型过滤：issue / todo / risk",
        items: str("对象类型", { enum: ["issue", "todo", "risk"] }),
        maxItems: 3,
      },
      issueTypes: {
        type: "array",
        description: "按事项类型过滤：requirement / task / bug",
        items: str("事项类型", { enum: ["requirement", "task", "bug"] }),
        maxItems: 3,
      },
      priorities: {
        type: "array",
        description: "按优先级过滤：urgent / high / medium / low",
        items: str("优先级", { enum: ["urgent", "high", "medium", "low"] }),
        maxItems: 4,
      },
      dueDateFrom: str("截止日期下界，格式 YYYY-MM-DD"),
      dueDateTo: str("截止日期上界，格式 YYYY-MM-DD"),
      page: int("页码（从 1 开始）", 1, 1000),
    }),
  },
  {
    shareable: true,
    name: "pm_get_project_metadata",
    description:
      "获取指定 PM 项目的状态字典、标签、迭代候选、项目成员与可选字段元数据，用于准确构造筛选或写入参数。",
    inputSchema: object(
      {
        projectKey: str("项目标识 key，例如 yongcepro", { minLength: 1 }),
        includeMembers: bool("是否同时获取项目成员列表（默认 true）"),
        includeFieldMetadata: bool("是否同时获取事项字段元数据（默认 false）"),
      },
      ["projectKey"],
    ),
  },
  {
    shareable: true,
    name: "pm_query_issues",
    description: "查询指定 PM 项目下的需求、任务、缺陷列表，支持关键词、筛选条件、排序与分页。",
    inputSchema: object(
      {
        projectKey: str("项目标识 key，例如 yongcepro", { minLength: 1 }),
        keyword: str("按标题或正文模糊搜索"),
        filters: {
          type: "array",
          description:
            "筛选条件，between 同时提供 value 和 valueEnd。gte 和 lte 仅限服务明确支持时使用",
          items: object(
            {
              field: str("字段", { minLength: 1 }),
              operator: str("运算符", {
                enum: ["eq", "ne", "contains", "empty", "in", "between", "gte", "lte"],
              }),
              value: {},
              valueEnd: {},
            },
            ["field", "operator"],
          ),
          maxItems: 20,
        },
        sorts: {
          type: "array",
          description: "排序规则，提供 field 和 order",
          items: object(
            {
              field: str("字段", { minLength: 1 }),
              order: str("排序方向", { enum: ["asc", "desc"] }),
              direction: str("排序方向，与 order 二选一", { enum: ["asc", "desc"] }),
            },
            ["field"],
          ),
          maxItems: 6,
        },
        page: int("页码（从 1 开始）", 1, 1000),
        pageSize: int("每页条数（1-200，默认 20）", 1, 200),
      },
      ["projectKey"],
    ),
  },
  {
    shareable: true,
    name: "pm_get_issue",
    description: "读取指定 PM 事项的完整详情，可选附带评论与活动记录。",
    inputSchema: object(
      {
        projectKey: str("项目标识 key", { minLength: 1 }),
        issueId: int("事项数字 ID", 1),
        includeComments: bool("是否附带评论列表"),
        includeActivity: bool("是否附带活动日志"),
      },
      ["projectKey", "issueId"],
    ),
  },
  {
    shareable: true,
    name: "pm_query_iterations",
    description: "查询指定 PM 项目的迭代列表与进度。",
    inputSchema: object(
      {
        projectKey: str("项目标识 key", { minLength: 1 }),
        keyword: str("按迭代名称搜索"),
        includeArchived: bool("是否包含已归档迭代（默认 false）"),
        page: int("页码（从 1 开始）", 1, 1000),
        pageSize: int("每页条数（1-200，默认 20）", 1, 200),
      },
      ["projectKey"],
    ),
  },
  {
    shareable: true,
    name: "pm_query_docs",
    description: "查询指定 PM 项目的项目文档列表。",
    inputSchema: object(
      {
        projectKey: str("项目标识 key", { minLength: 1 }),
        keyword: str("按文档关键词搜索"),
        folderId: int("目录 ID", 1),
        tagId: int("标签 ID", 1),
        iterationId: int("关联迭代 ID", 1),
        page: int("页码（从 1 开始）", 1, 1000),
        pageSize: int("每页条数（1-200，默认 20）", 1, 200),
      },
      ["projectKey"],
    ),
  },
  {
    shareable: true,
    name: "pm_get_doc",
    description: "读取指定 PM 项目文档的详细内容。",
    inputSchema: object(
      {
        projectKey: str("项目标识 key", { minLength: 1 }),
        docId: int("文档数字 ID", 1),
      },
      ["projectKey", "docId"],
    ),
  },
  {
    shareable: true,
    name: "pm_query_affairs",
    description:
      "查询指定 PM 项目的待办（todos）、风险（risks）、会议（meetings）或发布单（releases）。",
    inputSchema: object(
      {
        projectKey: str("项目标识 key", { minLength: 1 }),
        kind: str("查询对象类型", {
          enum: ["todos", "risks", "meetings", "releases"],
        }),
        keyword: str("关键词搜索"),
        iterationId: int("按迭代 ID 过滤", 1),
        statuses: {
          type: "array",
          description: "状态数组过滤",
          items: str("状态值"),
          maxItems: 10,
        },
        status: str("单个状态值过滤"),
        priority: str("待办优先级：urgent/high/medium/low", {
          enum: ["urgent", "high", "medium", "low"],
        }),
        level: str("风险等级：high/medium/low", {
          enum: ["high", "medium", "low"],
        }),
        assigneeUserId: int("负责人用户 ID", 1),
        meetingType: str("会议类型：晨会/评审/复盘", {
          enum: ["晨会", "评审", "复盘"],
        }),
        versionNo: str("发布单版本号"),
        issueId: int("按关联事项反查发布单", 1),
        page: int("页码（从 1 开始）", 1, 1000),
        pageSize: int("每页条数（1-200，默认 30）", 1, 200),
      },
      ["projectKey", "kind"],
    ),
  },
  {
    shareable: true,
    name: "pm_create_issue",
    description:
      "在指定 PM 项目中创建新事项（需求、任务或缺陷），扩展字段依赖服务支持，负责人、截止日期和正文可能分步提交。部分完成时请核对已有事项，不要重复创建。",
    inputSchema: object(
      {
        projectKey: str("项目标识 key", { minLength: 1 }),
        issueType: str("事项类型", { enum: ["requirement", "task", "bug"] }),
        title: str("事项标题（2-100 字符）", {
          minLength: 2,
          maxLength: 100,
        }),
        iterationId: int("迭代 ID", 1),
        priority: str("优先级", {
          enum: ["urgent", "high", "medium", "low"],
        }),
        parentId: int("父事项 ID", 1),
        assigneeUserId: int("负责人用户 ID", 1),
        contentText: str("事项正文内容", { maxLength: 20000 }),
        endDate: str("截止日期 YYYY-MM-DD"),
        stateId: int("初始状态 ID", 1),
        customFields: {
          type: "object",
          description: "可选自定义字段键值对象",
        },
      },
      ["projectKey", "issueType", "title"],
    ),
  },
  {
    shareable: true,
    name: "pm_update_issue",
    description:
      "至少提供一个变更字段。修复人、验证人和自定义字段依赖服务支持。更新指定 PM 事项的标题、优先级、负责人、日期或工时等字段，属于写入操作。",
    inputSchema: object(
      {
        projectKey: str("项目标识 key", { minLength: 1 }),
        issueId: int("事项数字 ID", 1),
        title: str("新标题（2-100 字符）", { minLength: 2, maxLength: 100 }),
        priority: str("优先级", {
          enum: ["urgent", "high", "medium", "low"],
        }),
        assigneeUserId: { anyOf: [int("负责人 ID", 1), { type: "null" }] },
        fixerUserId: {
          anyOf: [int("修复人 ID（仅 bug）", 1), { type: "null" }],
        },
        verifierUserId: {
          anyOf: [int("验证人 ID（仅 bug）", 1), { type: "null" }],
        },
        startDate: { anyOf: [str("开始日期 YYYY-MM-DD"), { type: "null" }] },
        endDate: { anyOf: [str("截止日期 YYYY-MM-DD"), { type: "null" }] },
        estimateHours: {
          anyOf: [{ type: "number", minimum: 0 }, { type: "null" }],
        },
        actualHours: {
          anyOf: [{ type: "number", minimum: 0 }, { type: "null" }],
        },
        customFields: {
          type: "object",
          description: "可选自定义字段键值对象",
        },
      },
      ["projectKey", "issueId"],
    ),
  },
  {
    shareable: true,
    name: "pm_transition_issue",
    description: "流转指定 PM 事项的状态，属于写入操作。",
    inputSchema: object(
      {
        projectKey: str("项目标识 key", { minLength: 1 }),
        issueId: int("事项数字 ID", 1),
        toStateId: int("目标状态数字 ID（可先通过 pm_get_project_metadata 查询）", 1),
      },
      ["projectKey", "issueId", "toStateId"],
    ),
  },
  {
    shareable: true,
    name: "pm_add_issue_comment",
    description: "在指定 PM 事项下发表评论，属于写入操作。",
    inputSchema: object(
      {
        projectKey: str("项目标识 key", { minLength: 1 }),
        issueId: int("事项数字 ID", 1),
        contentText: str("评论正文", { minLength: 1, maxLength: 10000 }),
        parentId: int("回复的父评论 ID", 1),
        mentionUserIds: {
          type: "array",
          description: "@ 提及的用户 ID 列表",
          items: int("用户 ID", 1),
          maxItems: 50,
        },
      },
      ["projectKey", "issueId", "contentText"],
    ),
  },
  {
    shareable: true,
    name: "kb_list_spaces",
    description: "列出当前用户在 Keydex 知识库/资料库中可见的所有空间。",
    inputSchema: object(),
  },
  {
    shareable: true,
    name: "kb_search",
    description: "按关键词搜索 Keydex 知识库/资料库中的文档与文件。",
    inputSchema: object(
      {
        query: str("搜索关键词", { minLength: 1, maxLength: 500 }),
        spaceId: str("可选限定空间 ID"),
      },
      ["query"],
    ),
  },
  {
    shareable: true,
    name: "kb_get_tree",
    description: "获取指定 Keydex 知识库空间的目录与文件树结构。",
    inputSchema: object(
      {
        spaceId: str("知识库空间 ID", { minLength: 1 }),
      },
      ["spaceId"],
    ),
  },
  {
    shareable: true,
    name: "kb_read_file",
    description: "分页读取 Keydex 知识库中指定文档节点的文本内容。",
    inputSchema: object(
      {
        nodeId: str("知识库文件节点 ID", { minLength: 1 }),
        offset: int("起始行偏移（默认 0）", 0),
        limit: int("最多读取行数（1-500，默认 200）", 1, 500),
      },
      ["nodeId"],
    ),
  },
  {
    shareable: true,
    name: "collaboration_query_items",
    description: "查询 Keydex 协作空间中的协作事项列表。",
    inputSchema: object({
      keyword: str("关键词搜索"),
      spaceKey: str("协作空间标识，如 company"),
      status: str("状态过滤"),
      page: int("页码", 1, 1000),
      pageSize: int("每页条数（1-100）", 1, 100),
    }),
  },
  {
    shareable: true,
    name: "notice_list",
    description: "读取 Keydex 站内消息通知列表与未读计数。",
    inputSchema: object({
      cursor: int("分页游标（默认 0）", 0),
      limit: int("返回条数（1-100，默认 20）", 1, 100),
      unreadOnly: bool("是否仅返回未读消息（默认 false）"),
    }),
  },
  {
    shareable: true,
    name: "api_read",
    description:
      "调用 Keydex 本地只读 HTTP 接口（用于专用工具未覆盖的只读查询，允许 /api/... 的 GET/HEAD 或只读查询型 POST，范围可跨模块）。",
    inputSchema: object(
      {
        method: str("HTTP 方法，默认 GET", { enum: ["GET", "HEAD", "POST"] }),
        path: str("以 /api/ 开头的接口路径，例如 /api/modules/project/projects/yongcepro/roles", {
          minLength: 5,
        }),
        query: {
          type: "object",
          description: "可选 URL 查询参数键值对象",
        },
        body: {
          type: "object",
          description: "POST 查询请求体 JSON 对象",
        },
      },
      ["path"],
    ),
  },
  {
    shareable: true,
    name: "api_write",
    description:
      "调用 Keydex 本地写入 HTTP 接口（用于专用工具未覆盖的写入/变更操作，可跨模块修改数据，包括删除和账号操作，允许 /api/... 的 POST/PUT/PATCH/DELETE，受只读模式限制）。",
    inputSchema: object(
      {
        method: str("HTTP 方法", {
          enum: ["POST", "PUT", "PATCH", "DELETE"],
        }),
        path: str("以 /api/ 开头的接口路径", { minLength: 5 }),
        query: {
          type: "object",
          description: "可选 URL 查询参数键值对象",
        },
        body: {
          type: "object",
          description: "请求体 JSON 对象",
        },
      },
      ["method", "path"],
    ),
  },
];

export const toolContract = declareApplicationTools(
  "keydex",
  "Keydex",
  "record",
  toolSpecifications,
  (spec) => {
    const readOnly = READ_ONLY_TOOLS.has(spec.name);
    return {
      readOnlyHint: readOnly,
      destructiveHint: DESTRUCTIVE_TOOLS.has(spec.name),
      idempotentHint: readOnly,
      openWorldHint: true,
    };
  },
);
