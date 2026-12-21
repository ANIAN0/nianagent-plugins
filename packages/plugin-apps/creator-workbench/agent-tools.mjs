import { combineTools } from "@moon/plugin-app-kit/business-tools.mjs"
import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs"
import { declareApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs"
import { business } from "./business.mjs"

const object = (properties, required = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
})
const rootId = {
  type: "string",
  minLength: 1,
  maxLength: 64,
  description: "list_catalog 返回的当前创作根 ID。",
}
const path = {
  type: "string",
  maxLength: 2048,
  description: "创作根内相对目录，以 / 分隔。根目录用空字符串。",
}
const post = {
  ...path,
  minLength: 1,
  description: "作品相对目录，不含 index.html。",
}
const page = {
  offset: { type: "integer", minimum: 0, maximum: 10000000 },
  limit: {
    type: "integer",
    minimum: 1,
    maximum: 100,
    description: "每页条数，默认 50。",
  },
}
const range = {
  offset: {
    type: "integer",
    minimum: 0,
    description: "按上次 nextOffset 续读，默认从头开始。",
  },
  limit: {
    type: "integer",
    minimum: 1,
    maximum: 64000,
    description: "每段默认 32000 个 UTF-16 单元。",
  },
  revision: {
    type: "string",
    minLength: 1,
    maxLength: 64,
    description: "续读时传上次规范集合或 content 的 revision。",
  },
}
const read = (name, description, inputSchema) => ({
  name,
  description,
  inputSchema,
  shareable: true,
  annotations: {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
})
export const specs = [
  read(
    "list_catalog",
    "读取当前根路径、rootId 和指定目录下的账号、系列、作品摘要。首次可省略全部参数，按 nextOffset 翻页。",
    object({ rootId, path, ...page })
  ),
  read(
    "read_rules",
    "按根到目标目录顺序读取已有 AGENTS.md 正文与修订，缺失层跳过。",
    object({ rootId, path, ...range }, ["rootId", "path"])
  ),
  read(
    "read_post",
    "读取作品 content.md、修订、HTML 和有序发布图路径，不返回图片二进制。",
    object({ rootId, path: post, ...range }, ["rootId", "path"])
  ),
  read(
    "list_resources",
    "列出目标目录及其上级可用的 templates/ 与 resources/ 相对路径。",
    object({ rootId, path, ...page }, ["rootId", "path"])
  ),
  {
    name: "export",
    shareable: true,
    description:
      "使用本地浏览器将指定作品 index.html 的 data-page 按顺序导出到 images/ 并写批次清单。默认不覆盖。replace=true 仅替换校验通过的旧批次，可能移除旧批次多余页。返回 PNG 路径和尺寸。",
    inputSchema: object(
      {
        rootId,
        path: post,
        replace: {
          type: "boolean",
          description: "明确同意替换上批生成图片时才设为 true。",
        },
      },
      ["rootId", "path"]
    ),
    annotations: {
      readOnlyHint: false,
      idempotentHint: false,
      destructiveHint: true,
      openWorldHint: false,
    },
  },
]
const toolContract = declareApplicationTools(
  "creator-workbench",
  "创作工作台",
  "record",
  specs,
  (s) => s.annotations
)
toolContract.operations.tool_export.timeoutMs = 180000
const commands = createCommandTools(toolContract, {
  id: "creator-workbench",
  label: "创作工作台",
  splitRead: true,
  summary: "本地创作目录、分层规范、模板、素材与图文导出",
  scopes: {
    read: "查询当前创作根的本机路径、账号、系列、作品文稿、规范与资源路径",
    run: "将指定作品 index.html 导出为发布图",
  },
  guide: {
    read: "read_rules 的返回值和 read_post 的 content 若有 nextOffset，带上对应 revision 和 offset 继续读到 nextOffset 为空。先调用 read({operation:'list_catalog'}) 获取根目录和 rootId，逐层定位目标账号与系列。用 read_rules 读取沿途规范，list_resources 查素材，read_post 参考历史作品。",
    run: [
      "遵循全局硬约束和系列风格。通过你自己的文件工具在目标系列下创建独立作品目录，写 content.md（提纲、来源、正文、配文）和静态 index.html。将素材复制到本篇 assets/，使用相对路径，避免脚本和外链。",
      "图文用不嵌套的 <section data-page> 标记每页，明确尺寸，检查溢出。调用 run({operation:'export',args:{rootId,path}})，path 是作品相对目录。确认替换后才传 replace:true。核对返回图片，公众号连续长文可以不导出。",
    ].join("\n"),
  },
})
export const tools = combineTools(commands, business)
export const agentTools = tools
