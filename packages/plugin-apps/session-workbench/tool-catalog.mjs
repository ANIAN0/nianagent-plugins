// @ts-check
// 会话工作台只读 MCP 工具目录（L0–L3 渐进披露，总 Schema < 6 KiB）。

const obj = (properties, required = []) => ({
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

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
}

const safeId = (val) =>
  typeof val === "string" ? val.replace(/[^\w:-]/g, "").slice(0, 48) : ""

function makeSummarize(toolName, layer) {
  return ({ phase, input, result }) => {
    const sid = safeId(input?.session_id)
    if (phase === "input") {
      const target =
        typeof input?.target_type === "string"
          ? ` target=${input.target_type}`
          : ""
      const art = safeId(input?.artifact_id)
      const call = safeId(input?.call_id)
      return `tool=${toolName}${sid ? ` session=${sid}` : ""} layer=${layer}${target}${art ? ` artifact_id=${art}` : ""}${call ? ` call_id=${call}` : ""}`
    }
    const text = result?.content?.[0]?.text ?? ""
    const bytes = Buffer.byteLength(text, "utf8")
    const status = result?.isError ? "error" : "ok"
    return `status=${status} session=${sid || "-"} layer=${layer} bytes=${bytes}`
  }
}

export const sessionTools = [
  {
    name: "list_sessions",
    description:
      "发现与检索本机跨工具会话（默认包含刚结束的活跃会话）。返回规范 session_id、脱敏标题、项目与 web_url。",
    inputSchema: obj({
      source: str("来源过滤：moon | codex | antigravity", {
        enum: ["moon", "codex", "antigravity"],
      }),
      project: str("项目名或路径子串过滤", { maxLength: 120 }),
      query: str("关键词全文检索（支持中英文及 1-2 字短词）", {
        maxLength: 200,
      }),
      since: str("ISO 时间下界，如 2026-11-28T00:00:00Z", { maxLength: 64 }),
      current_session_id: str("可选：排除调用方自身会话 ID", {
        maxLength: 160,
      }),
      limit: int("每页条数（默认 15，最大 50）", 1, 50),
      cursor: str("分页游标", { maxLength: 512 }),
    }),
    shareable: true,
    annotations: readOnlyAnnotations,
    summarize: makeSummarize("list_sessions", "discover"),
  },
  {
    name: "get_session_outline",
    description:
      "L0 结构大纲/交接视图：返回会话元信息、改动文件（confirmed/attempted/failed）、产物列表与逐轮摘要。",
    inputSchema: obj(
      {
        session_id: str("规范 ID（如 moon:<id>）、裸 UUID 或 >=8 位前缀", {
          minLength: 8,
          maxLength: 160,
        }),
        turn_from: int("起始轮次（默认 1）", 1, 100000),
        limit: int("每页轮次数（默认 40，最大 100）", 1, 100),
        cursor: str("大纲续页游标", { maxLength: 512 }),
      },
      ["session_id"]
    ),
    shareable: true,
    annotations: readOnlyAnnotations,
    summarize: makeSummarize("get_session_outline", "L0"),
  },
  {
    name: "get_session_messages",
    description:
      "L1 纯对话层：分页读取脱敏后的 user/assistant 纯对话；支持按轮次或 ordinal 切片及 body_cursor 续读超长单条。",
    inputSchema: obj(
      {
        session_id: str("会话 ID 或前缀", { minLength: 8, maxLength: 160 }),
        from_ordinal: int("起始消息序号", 1, 1000000),
        turn_from: int("起始轮次", 1, 100000),
        turn_to: int("结束轮次", 1, 100000),
        direction: str("排序方向：asc | desc（默认 asc）", {
          enum: ["asc", "desc"],
        }),
        limit: int("每页条数（默认 12，最大 50）", 1, 50),
        max_chars_per_message: int(
          "单条最大字符数（默认 2000，最大 12000）",
          200,
          12000
        ),
        cursor: str("列表分页游标", { maxLength: 512 }),
        body_cursor: str("超长单条消息续读游标", { maxLength: 512 }),
      },
      ["session_id"]
    ),
    shareable: true,
    annotations: readOnlyAnnotations,
    summarize: makeSummarize("get_session_messages", "L1"),
  },
  {
    name: "get_session_tools",
    description:
      "L2 工具调用结构层：按轮次或类别分页查看工具调用摘要，返回可用于 L3 的稳定 call_id。",
    inputSchema: obj(
      {
        session_id: str("会话 ID 或前缀", { minLength: 8, maxLength: 160 }),
        turn_index: int("指定单轮次", 1, 100000),
        turn_from: int("起始轮次", 1, 100000),
        turn_to: int("结束轮次", 1, 100000),
        category: str(
          "类别：Read|Edit|Write|Search|Command|Browser|MCP|Other",
          {
            enum: [
              "Read",
              "Edit",
              "Write",
              "Search",
              "Command",
              "Browser",
              "MCP",
              "Other",
            ],
          }
        ),
        only_errors: bool("仅返回失败的工具调用"),
        limit: int("每页条数（默认 30，最大 100）", 1, 100),
        cursor: str("工具列表续页游标", { maxLength: 512 }),
      },
      ["session_id"]
    ),
    shareable: true,
    annotations: readOnlyAnnotations,
    summarize: makeSummarize("get_session_tools", "L2"),
  },
  {
    name: "get_session_detail",
    description:
      "L3 完整详情与产物层：按需读取单次 tool_call 完整脱敏入参输出、artifact 产物正文或 thinking 推理内容。",
    inputSchema: obj(
      {
        session_id: str("会话 ID 或前缀", { minLength: 8, maxLength: 160 }),
        target_type: str("目标类型：tool_call | artifact | thinking", {
          enum: ["tool_call", "artifact", "thinking"],
        }),
        call_id: str("target_type=tool_call 时的 call_id", { maxLength: 120 }),
        artifact_id: str("target_type=artifact 时的 artifact_id", {
          maxLength: 120,
        }),
        ordinal: int("target_type=thinking 时的消息 ordinal", 1, 1000000),
        detail_cursor: str("超长详情续读游标", { maxLength: 512 }),
        max_chars: int("单次最大字符数（默认 4000，最大 12000）", 200, 12000),
      },
      ["session_id", "target_type"]
    ),
    shareable: true,
    annotations: readOnlyAnnotations,
    summarize: makeSummarize("get_session_detail", "L3"),
  },
]
