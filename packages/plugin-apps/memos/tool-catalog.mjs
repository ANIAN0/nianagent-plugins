import { schema } from "@moon/plugin-app-kit/tools.mjs";
const { object, string: str, integer: int } = schema;
export const READ_ONLY_TOOLS = new Set([
  "list_memos",
  "search_memos",
  "get_memo",
  "list_comments",
  "list_attachments",
]);
export const DESTRUCTIVE_TOOLS = new Set(["delete_memo", "delete_attachment"]);
import { declareApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";

export const toolSpecifications = [
  {
    shareable: true,
    name: "list_memos",
    oversizedPageError: "结果过大，请减小 pageSize 从首页重读。单条长文请用 get_memo 分段读取。",
    description: "列出 Memos 备忘录，支持分页、过滤表达式与排序。",
    inputSchema: object({
      pageSize: int("每页条数（1-100）", 1, 100),
      pageToken: str("分页游标"),
      filter: str("Memos CEL 过滤表达式"),
      sort: str("排序方式"),
    }),
  },
  {
    shareable: true,
    name: "search_memos",
    oversizedPageError: "结果过大，请减小 pageSize 从首页重读。单条长文请用 get_memo 分段读取。",
    description: "按关键词全文搜索，保持 query 和 pageSize 不变，用 nextPageToken 续读。",
    inputSchema: object(
      {
        query: str("搜索关键词", { minLength: 1, maxLength: 500 }),
        pageToken: str("上一页的 nextPageToken"),
        pageSize: int("最多返回条数（1-100）", 1, 100),
      },
      ["query"],
    ),
  },
  {
    shareable: true,
    name: "get_memo",
    description: "按 ID 读取详情，长正文按返回的 nextOffset 继续读取。",
    inputSchema: object(
      {
        offset: int("正文起始位置，使用上次返回的 nextOffset", 0),
        memoId: str("备忘录 ID，如 123 或 memos/123", { minLength: 1 }),
      },
      ["memoId"],
    ),
  },
  {
    shareable: true,
    name: "list_comments",
    description:
      "按页列出指定备忘录的直接评论。若有 nextPageToken，使用同一 memoId 并将其原样作为 pageToken 继续读取。",
    inputSchema: object(
      {
        memoId: str("备忘录 ID，如 123 或 memos/123", { minLength: 1 }),
        pageSize: int("首次请求设置每页条数（1-100）", 1, 100),
        pageToken: str("上一页返回的 nextPageToken"),
      },
      ["memoId"],
    ),
    oversizedPageError:
      "评论结果超过工具输出上限。请保留 memoId、减小 pageSize 并省略 pageToken，从首页重读。",
  },
  {
    shareable: true,
    name: "list_attachments",
    description:
      "按页列出当前凭据可见的 Memos 附件。若有 nextPageToken，将其作为 pageToken 继续读取。",
    inputSchema: object({
      pageSize: int("首次请求设置每页条数（1-100）", 1, 100),
      pageToken: str("上一页返回的 nextPageToken"),
    }),
    oversizedPageError: "附件结果超过工具输出上限。请减小 pageSize 并省略 pageToken，从首页重读。",
  },
  {
    shareable: true,
    name: "create_memo",
    description:
      "创建备忘录，正文用 #标签。省略 visibility 使用配置默认值，私密内容指定 PRIVATE，公开需用户明确要求。",
    inputSchema: object(
      {
        content: str("Markdown 备忘录正文", { minLength: 1 }),
        visibility: str("可见性", {
          enum: ["PRIVATE", "PROTECTED", "PUBLIC"],
        }),
      },
      ["content"],
    ),
  },
  {
    shareable: true,
    name: "update_memo",
    description: "更新正文或可见性，公开需用户明确要求。标签由正文中的 #标签 生成。",
    inputSchema: object(
      {
        memoId: str("备忘录 ID", { minLength: 1 }),
        content: str("更新后的正文", { minLength: 1 }),
        visibility: str("更新后的可见性", {
          enum: ["PRIVATE", "PROTECTED", "PUBLIC"],
        }),
      },
      ["memoId"],
    ),
  },
  {
    shareable: true,
    name: "delete_memo",
    description: "永久删除指定的 Memos 备忘录（不可恢复）。",
    inputSchema: object(
      {
        memoId: str("备忘录 ID", { minLength: 1 }),
      },
      ["memoId"],
    ),
  },
  {
    shareable: true,
    name: "create_comment",
    description: "在指定 Memos 备忘录下发表一条评论。",
    inputSchema: object(
      {
        memoId: str("备忘录 ID", { minLength: 1 }),
        content: str("评论内容", { minLength: 1 }),
      },
      ["memoId", "content"],
    ),
  },
  {
    shareable: true,
    name: "upload_attachment",
    description: "从 Moon 本机读取文件并上传为独立附件，不自动关联备忘录。",
    inputSchema: object(
      {
        localPath: str("本机文件路径（会话内可相对工作区，外部调用需绝对路径）", {
          minLength: 1,
        }),
      },
      ["localPath"],
    ),
  },
  {
    shareable: true,
    name: "download_attachment",
    description: "下载附件到 Moon 本机，默认允许覆盖已有文件，传 override=false 时禁止覆盖。",
    inputSchema: object(
      {
        attachmentId: str("附件 ID，如 123 或 attachments/123", {
          minLength: 1,
        }),
        override: schema.boolean("目标已存在时是否覆盖，默认 true"),
        localPath: str("本机保存路径（会话内可相对工作区，外部调用需绝对路径）", {
          minLength: 1,
        }),
      },
      ["attachmentId", "localPath"],
    ),
  },
  {
    shareable: true,
    name: "delete_attachment",
    description: "永久删除指定的 Memos 附件（不可恢复）。",
    inputSchema: object(
      {
        attachmentId: str("附件 ID", { minLength: 1 }),
      },
      ["attachmentId"],
    ),
  },
];

export const toolContract = declareApplicationTools(
  "memos",
  "Memos",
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
