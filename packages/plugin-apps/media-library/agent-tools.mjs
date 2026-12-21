import { createCommandTools } from "../../plugin-app-kit/src/command-tools.mjs"
import { resultSchema } from "../../plugin-app-kit/src/tool-bridge.mjs"

const rawSpecs = [
  {
    "name": "media_help",
    "operation": "tool_media_help",
    "description": "操作媒体库前可按需查询工具、素材身份、查询示例、全局标签影响及冲突恢复。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "topic": {
          "type": "string",
          "enum": [
            "overview",
            "query",
            "catalog",
            "organize",
            "recovery"
          ]
        }
      },
      "required": [],
      "additionalProperties": false
    },
    "annotations": {
      "readOnlyHint": true,
      "destructiveHint": false,
      "openWorldHint": false
    },
    "timeoutMs": 10000,
    "effect": "read"
  },
  {
    "name": "media_libraries",
    "operation": "tool_media_libraries",
    "description": "列出已登记的媒体库及其 ID、根目录。unknown 表示未探测磁盘。",
    "inputSchema": {
      "type": "object",
      "properties": {},
      "required": [],
      "additionalProperties": false
    },
    "annotations": {
      "readOnlyHint": true,
      "destructiveHint": false,
      "openWorldHint": false
    },
    "timeoutMs": 60000,
    "effect": "read"
  },
  {
    "name": "media_search",
    "operation": "tool_media_search",
    "description": "按关键词、目录、类型、作者、作品或附件 ID 检索本地媒体。postId 需配合 platform。用 cursor 翻页。 可用 collectionId 筛选，复杂规则及跨库检索用 media_query。 默认只返回摘要。原件状态以 media_info 为准。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "libraryId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2048
        },
        "keyword": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2048
        },
        "scope": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2048
        },
        "kind": {
          "type": "string",
          "enum": [
            "image",
            "gif",
            "video"
          ]
        },
        "authorId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2048
        },
        "platform": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2048
        },
        "postId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2048
        },
        "assetId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2048
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 40
        },
        "cursor": {
          "type": "string",
          "maxLength": 8192
        },
        "collectionId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2048
        },
        "summary": {
          "type": "boolean"
        }
      },
      "required": [
        "libraryId"
      ],
      "additionalProperties": false
    },
    "annotations": {
      "readOnlyHint": true,
      "destructiveHint": false,
      "openWorldHint": false
    },
    "timeoutMs": 330000,
    "effect": "read"
  },
  {
    "name": "media_info",
    "operation": "tool_media_info",
    "description": "读取已索引附件元数据。需要素材引用与内容校验时传 sha256=true。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "libraryId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2048
        },
        "relPath": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2048
        },
        "sha256": {
          "type": "boolean"
        }
      },
      "required": [
        "libraryId",
        "relPath"
      ],
      "additionalProperties": false
    },
    "annotations": {
      "readOnlyHint": true,
      "destructiveHint": false,
      "openWorldHint": false
    },
    "timeoutMs": 330000,
    "effect": "read"
  },
  {
    "name": "media_open",
    "operation": "tool_media_open",
    "description": "用户要求浏览时打开或聚焦桌面窗口。可指定库内相对路径，或按平台作品、附件 ID 定位。 collectionId 需指定 libraryId。路径与作品定位互斥。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "libraryId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2048
        },
        "relPath": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2048
        },
        "platform": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2048
        },
        "postId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2048
        },
        "assetId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2048
        },
        "collectionId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2048
        }
      },
      "required": [],
      "additionalProperties": false
    },
    "annotations": {
      "readOnlyHint": false,
      "destructiveHint": false,
      "openWorldHint": false
    },
    "timeoutMs": 60000,
    "effect": "write"
  },
  {
    "name": "media_query",
    "operation": "tool_media_query",
    "description": "查询 JSON 支持 libraryIds、collectionId、scopeRel、keyword、limit、cursor、filter。filter 递归使用 all/any 数组、not 对象或 {field,op,value}。tags 使用 all/any/none 和标签 ID 数组，或 empty。rating/size/width 用 gte/lte/eq。返回 mediaId。 默认只返回摘要。原件状态以 media_info 为准。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "request": {
          "type": "string",
          "minLength": 2,
          "maxLength": 131072,
          "description": "单个请求 JSON 对象序列化后的字符串。"
        }
      },
      "required": [
        "request"
      ],
      "additionalProperties": false
    },
    "annotations": {
      "readOnlyHint": true,
      "destructiveHint": false,
      "openWorldHint": false
    },
    "timeoutMs": 330000,
    "effect": "read"
  },
  {
    "name": "media_tags",
    "operation": "tool_media_tags",
    "description": "创建或完整更新标签及分组。entries 传数组，更新需 id 和 metadataRevision。查阅 media_help catalog。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "create",
            "update"
          ]
        },
        "request": {
          "type": "string",
          "minLength": 2,
          "maxLength": 131072,
          "description": "单个请求 JSON 对象序列化后的字符串。"
        },
        "kind": {
          "type": "string",
          "enum": [
            "tag",
            "tag-group"
          ]
        }
      },
      "required": [
        "action",
        "request",
        "kind"
      ],
      "additionalProperties": false
    },
    "annotations": {
      "readOnlyHint": false,
      "destructiveHint": true,
      "openWorldHint": false
    },
    "timeoutMs": 330000,
    "effect": "write"
  },
  {
    "name": "media_collections",
    "operation": "tool_media_collections",
    "description": "创建或完整更新智能集合及分组。entries 传数组，集合必填 filter，更新带 id、metadataRevision。查阅 media_help catalog。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "create",
            "update"
          ]
        },
        "request": {
          "type": "string",
          "minLength": 2,
          "maxLength": 131072,
          "description": "单个请求 JSON 对象序列化后的字符串。"
        },
        "kind": {
          "type": "string",
          "enum": [
            "collection",
            "collection-group"
          ]
        }
      },
      "required": [
        "action",
        "request",
        "kind"
      ],
      "additionalProperties": false
    },
    "annotations": {
      "readOnlyHint": false,
      "destructiveHint": true,
      "openWorldHint": false
    },
    "timeoutMs": 330000,
    "effect": "write"
  },
  {
    "name": "media_organize",
    "operation": "tool_media_organize",
    "description": "先用 media_read 预览 metadata 并确认涉及的库及数量，再传 snapshot、metadataRevision、唯一 requestId 和 change。undo 传原 requestId。详见 media_help organize。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "tags",
            "update",
            "undo"
          ]
        },
        "request": {
          "type": "string",
          "minLength": 2,
          "maxLength": 131072,
          "description": "单个请求 JSON 对象序列化后的字符串。"
        }
      },
      "required": [
        "action",
        "request"
      ],
      "additionalProperties": false
    },
    "annotations": {
      "readOnlyHint": false,
      "destructiveHint": true,
      "openWorldHint": false
    },
    "timeoutMs": 330000,
    "effect": "write"
  },
  {
    "name": "media_read",
    "operation": "tool_media_read",
    "description": "查询标签、集合及分组，预览批改、查看回执或失联项。用 media_help 查询 kind 与 action 对应关系。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "request": {
          "type": "string",
          "minLength": 2,
          "maxLength": 131072,
          "description": "单个请求 JSON 对象序列化后的字符串。"
        },
        "kind": {
          "type": "string",
          "enum": [
            "tag",
            "tag-group",
            "collection",
            "collection-group",
            "metadata"
          ]
        },
        "action": {
          "type": "string",
          "enum": [
            "list",
            "get",
            "usage",
            "query",
            "preview",
            "status",
            "missing"
          ]
        }
      },
      "required": [
        "kind",
        "action",
        "request"
      ],
      "additionalProperties": false
    },
    "annotations": {
      "readOnlyHint": true,
      "destructiveHint": false,
      "openWorldHint": false
    },
    "timeoutMs": 330000,
    "effect": "read"
  },
  {
    "name": "media_manage",
    "operation": "tool_media_manage",
    "description": "全局删除或合并会影响所有图库。先用 media_read 查看影响，传 metadataRevision。仅用户明确指定新目标时可执行 metadata relink。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "delete",
            "merge",
            "relink"
          ]
        },
        "request": {
          "type": "string",
          "minLength": 2,
          "maxLength": 131072,
          "description": "单个请求 JSON 对象序列化后的字符串。"
        },
        "kind": {
          "type": "string",
          "enum": [
            "tag",
            "tag-group",
            "collection",
            "collection-group",
            "metadata"
          ]
        }
      },
      "required": [
        "kind",
        "action",
        "request"
      ],
      "additionalProperties": false
    },
    "annotations": {
      "readOnlyHint": false,
      "destructiveHint": true,
      "openWorldHint": false
    },
    "timeoutMs": 330000,
    "effect": "write"
  }
]

const source = {
  operations: Object.fromEntries(
    rawSpecs.map((spec) => [
      spec.operation,
      {
        input: spec.inputSchema,
        ...(spec.timeoutMs !== undefined && { timeoutMs: spec.timeoutMs }),
        output: resultSchema,
        readOnly: spec.effect === "read",
        toolOnly: true,
      },
    ])
  ),
  piTools: rawSpecs.map((spec) => ({
    name: spec.name,
    sharedName: spec.name,
    label: "媒体库",
    description: spec.description,
    annotations: spec.annotations,
    resource: "file",
    effect: spec.effect,
    operation: spec.operation,
  })),
}

export const agentTools = createCommandTools(source, {
  id: "media-library",
  label: "媒体库",
  summary: "本机媒体库检索、素材元数据、标签、智能合集、整理与桌面定位",
  guide: {
    read: "先查 media_libraries 获取库 ID，按主题用 media_help 查阅指引。",
    run: "整理或打开桌面定位前核对库 ID，批改先预览再提交。",
  },
  scopes: {
  "read": "查询媒体库列表、搜索素材、读取详情与元数据、执行结构化查询与帮助说明",
  "run": "整理素材标签与元数据、管理标签与合集、在桌面端打开定位"
},
  splitRead: true,
})

const maxTimeoutMs = Math.max(0, ...rawSpecs.map((s) => s.timeoutMs ?? 0))
if (maxTimeoutMs > 0) {
  for (const op of Object.values(agentTools.operations)) {
    op.timeoutMs = Math.max(op.timeoutMs ?? 0, maxTimeoutMs)
  }
}
