import { schema } from "@moon/plugin-app-kit/tools.mjs"
import { businessTools, workbenchCommand } from "@moon/plugin-app-kit/business-tools.mjs"
import { sessionWorkbenchOperations } from "./contract.mjs"

const text = { type: "string" }
const integer = { type: "integer", minimum: 0 }
const flag = { type: "boolean" }
const ids = schema.array(text, { minItems: 1, maxItems: 200 })
const path = "/api/sessions/library"
function read(description, properties, required = []) {
  return workbenchCommand(description, schema.object(properties, required), (query) => ({
    path,
    method: "GET",
    query,
    document: !!query.export,
  }))
}

export const business = businessTools({
  id: "session-workbench",
  label: "会话索引",
  operations: sessionWorkbenchOperations,
  guide: {
    read: "仅看最近 20 条用 recent，查星标或隐藏会话用 library。需要完整时间线用 transcript（mode=all），按序号读取单条正文用 message。",
    run: "修改索引前先读取索引策略。更新来源、排除路径或可见性可能清理索引，保存后核对同步状态。",
  },
  groups: {
    library: [
      "read",
      "检索会话库及分页读取消息",
      {
        recent: workbenchCommand(
          "最近会话，最多 20 条。",
          schema.object({ source: text, limit: integer }),
          (query) => ({ path: "/api/sessions/recent", method: "GET", query })
        ),
        library: read("按来源、时间、项目、关键词和游标查询。", {
          source: text,
          since: text,
          project: text,
          q: text,
          cursor: text,
          view: { ...text, enum: ["starred", "hidden"] },
        }),
        transcript: read(
          "按会话 ID 分页，mode=all 包含工具消息。",
          {
            id: text,
            revision: text,
            mode: text,
            start: integer,
            find: text,
            hitQuery: text,
            hitRevision: text,
            refresh: { ...text, enum: ["1"] },
          },
          ["id"]
        ),
        message: read("读取指定序号消息正文。", { id: text, revision: text, body: integer }, [
          "id",
          "body",
          "revision",
        ]),
      },
    ],
    organize: [
      "write",
      "修改会话别名、星标、隐藏或消息置顶",
      {
        edit: workbenchCommand(
          "按完整 ID 整理会话，pin 要求 ordinal 与 revision。",
          schema.object(
            {
              ids,
              change: schema.object(
                {
                  field: { ...text, enum: ["alias", "starred", "hidden", "pin"] },
                  value: { anyOf: [text, flag] },
                  ordinal: integer,
                  revision: text,
                },
                ["field", "value"]
              ),
            },
            ["ids", "change"]
          ),
          (body) => ({ path, body })
        ),
      },
    ],
    export: [
      "read",
      "导出会话文档",
      {
        export_session: read(
          "导出单条会话。",
          { id: text, export: { ...text, enum: ["md", "html"] }, mode: text },
          ["id", "export"]
        ),
        export_many: workbenchCommand(
          "合并导出多条会话为 Markdown。",
          schema.object({ ids }, ["ids"]),
          (body) => ({ path, query: { export: "md" }, body, document: true })
        ),
      },
    ],
    policy: [
      "read",
      "索引策略和同步状态",
      {
        get_config: "getConfig",
      },
    ],
    configure: [
      "write",
      "变更会话采集和可见性策略",
      {
        save_config: {
          target: "saveConfig",
          description:
            "先查 get_config，按 policyVersion 更新索引策略。更改来源、可见性或排除路径会影响数据访问并清理缓存。",
          input: schema.object(
            {
              policyVersion: integer,
              sources: schema.object({ moon: flag, codex: flag, antigravity: flag }),
              excludePaths: schema.array(text, { maxItems: 64 }),
              l3Visibility: schema.object({
                allowToolDetail: flag,
                allowArtifacts: flag,
                allowThinking: flag,
              }),
              overlayCopyMode: { ...text, enum: ["prompt", "id"] },
            },
            ["policyVersion"]
          ),
        },
      },
    ],
    reindex: [
      "write",
      "全量重建会话索引",
      {
        reindex: "reindex",
      },
    ],
  },
})
