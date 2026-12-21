import { createCommandTools } from "../../plugin-app-kit/src/command-tools.mjs"
import { resultSchema } from "../../plugin-app-kit/src/tool-bridge.mjs"

const rawSpecs = [
  {
    "name": "eagle_help",
    "operation": "tool_eagle_help",
    "description": "操作 Eagle（含直接调用 API、自编脚本）前按需查阅。先核对当前库和素材 ID，保护原件，保留已有归属、标签和备注，写入结果不明先查询。无参数看目录。无需启动 Eagle。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "topic": {
          "type": "string",
          "enum": [
            "overview",
            "api",
            "library",
            "review",
            "develop",
            "import",
            "organize",
            "archive",
            "troubleshooting"
          ],
          "description": "省略时返回通用注意事项及主题目录。"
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
    "timeoutMs": 90000,
    "effect": "read"
  },
  {
    "name": "eagle_library",
    "operation": "tool_eagle_library",
    "description": "列出当前 Eagle 库、文件夹 ID 和标签组。 操作指引见 eagle_help 的 library 主题。",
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
    "timeoutMs": 90000,
    "effect": "read"
  },
  {
    "name": "eagle_review",
    "operation": "tool_eagle_review",
    "description": "限定直接所属文件夹，按拍摄时间分页。根据编号预览判断题材、构图、连拍优选与待复核问题，给出标签建议。缩略图无法确认精确对焦或 RAW 可恢复性。按 nextOffset 翻页，limit=1 单独查看原有缩略图，images=false 仅元数据。 操作指引见 eagle_help 的 review 主题。预览会进入模型上下文。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "folderId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        },
        "offset": {
          "type": "integer",
          "minimum": 0
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 30
        },
        "images": {
          "type": "boolean"
        }
      },
      "required": [
        "folderId"
      ],
      "additionalProperties": false
    },
    "annotations": {
      "readOnlyHint": true,
      "destructiveHint": false,
      "openWorldHint": false
    },
    "timeoutMs": 90000,
    "effect": "read"
  },
  {
    "name": "eagle_quality",
    "operation": "tool_eagle_quality",
    "description": "只读分析本机 JPEG，默认一次 100 组，最多 500。返回亮度、近黑近白百分比、中心细节和同批次 60 秒内相似构图的 scene 与技术首选 pick（均为照片编号）。跨页应重叠取样。结合 eagle_review 查看表情和构图，不能据数值推断 RAW 恢复空间或删除。 操作指引见 eagle_help 的 review 主题。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "folderId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        },
        "offset": {
          "type": "integer",
          "minimum": 0
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "maximum": 500
        }
      },
      "required": [
        "folderId"
      ],
      "additionalProperties": false
    },
    "annotations": {
      "readOnlyHint": true,
      "destructiveHint": false,
      "openWorldHint": false
    },
    "timeoutMs": 240000,
    "effect": "read"
  },
  {
    "name": "eagle_raw",
    "operation": "tool_eagle_raw",
    "description": "输入文件夹及 1–150 个 RAW ID，读取同名配对的 Bayer 传感器数据。返回接近白位、低信号比例和 P99 余量，不能推断真实信噪比或焦点。 操作指引见 eagle_help 的 review 主题。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "folderId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        },
        "ids": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 128
          },
          "minItems": 1,
          "maxItems": 150
        }
      },
      "required": [
        "folderId",
        "ids"
      ],
      "additionalProperties": false
    },
    "annotations": {
      "readOnlyHint": true,
      "destructiveHint": false,
      "openWorldHint": false
    },
    "timeoutMs": 240000,
    "effect": "read"
  },
  {
    "name": "eagle_develop",
    "operation": "tool_eagle_develop",
    "description": "输入 Sony ZV-E10 ARW 的 Eagle ID、文件夹 ID、曝光模块绝对 EV。临时复制原片，返回长边 1920 JPG、XMP 和配方，不导入或写回。 操作指引见 eagle_help 的 develop 主题。预览会进入模型上下文。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "folderId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        },
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        },
        "ev": {
          "type": "number",
          "minimum": -2,
          "maximum": 5
        }
      },
      "required": [
        "folderId",
        "id",
        "ev"
      ],
      "additionalProperties": false
    },
    "annotations": {
      "readOnlyHint": true,
      "destructiveHint": false,
      "openWorldHint": false
    },
    "timeoutMs": 240000,
    "effect": "read"
  },
  {
    "name": "eagle_iterate",
    "operation": "tool_eagle_iterate",
    "description": "输入 Sony ZV-E10 RAW ID、文件夹 ID、初始曝光 ev 和 intent。用临时副本迭代三版，按 camera、sony、soft、sigmoid 返回四图。逐张评估肤色、主体、光影、噪点和气氛，记录首选与其他版取舍。技术建议仅供参考，可选直出。 操作指引见 eagle_help 的 develop 主题。预览会进入模型上下文。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "folderId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        },
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        },
        "ev": {
          "type": "number",
          "minimum": -2,
          "maximum": 5
        },
        "intent": {
          "type": "string",
          "enum": [
            "portrait",
            "highlights",
            "night"
          ],
          "description": "人像、保护高光或低调夜景，默认 portrait。"
        }
      },
      "required": [
        "folderId",
        "id",
        "ev"
      ],
      "additionalProperties": false
    },
    "annotations": {
      "readOnlyHint": true,
      "destructiveHint": false,
      "openWorldHint": false
    },
    "timeoutMs": 600000,
    "effect": "read"
  },
  {
    "name": "eagle_evaluate",
    "operation": "tool_eagle_evaluate",
    "description": "查看 eagle_iterate 四图后录入视觉评估。每版按主体表现 subject、色彩自然度 color、细节与噪点 detail、现场氛围 mood 各评 1–5 分，高分更好，并给具体画面理由 reason。按拍摄意图加权排名，closeCall 提醒相近版本。 操作指引见 eagle_help 的 develop 主题。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "id": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        },
        "intent": {
          "type": "string",
          "enum": [
            "portrait",
            "highlights",
            "night"
          ],
          "description": "与本次 eagle_iterate 的意图一致"
        },
        "reviews": {
          "type": "object",
          "properties": {
            "camera": {
              "type": "object",
              "properties": {
                "subject": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 5
                },
                "color": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 5
                },
                "detail": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 5
                },
                "mood": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 5
                },
                "reason": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 500
                }
              },
              "required": [
                "subject",
                "color",
                "detail",
                "mood",
                "reason"
              ],
              "additionalProperties": false
            },
            "sony": {
              "type": "object",
              "properties": {
                "subject": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 5
                },
                "color": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 5
                },
                "detail": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 5
                },
                "mood": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 5
                },
                "reason": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 500
                }
              },
              "required": [
                "subject",
                "color",
                "detail",
                "mood",
                "reason"
              ],
              "additionalProperties": false
            },
            "soft": {
              "type": "object",
              "properties": {
                "subject": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 5
                },
                "color": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 5
                },
                "detail": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 5
                },
                "mood": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 5
                },
                "reason": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 500
                }
              },
              "required": [
                "subject",
                "color",
                "detail",
                "mood",
                "reason"
              ],
              "additionalProperties": false
            },
            "sigmoid": {
              "type": "object",
              "properties": {
                "subject": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 5
                },
                "color": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 5
                },
                "detail": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 5
                },
                "mood": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 5
                },
                "reason": {
                  "type": "string",
                  "minLength": 1,
                  "maxLength": 500
                }
              },
              "required": [
                "subject",
                "color",
                "detail",
                "mood",
                "reason"
              ],
              "additionalProperties": false
            }
          },
          "required": [
            "camera",
            "sony",
            "soft",
            "sigmoid"
          ],
          "additionalProperties": false
        }
      },
      "required": [
        "id",
        "intent",
        "reviews"
      ],
      "additionalProperties": false
    },
    "annotations": {
      "readOnlyHint": true,
      "destructiveHint": false,
      "openWorldHint": false
    },
    "timeoutMs": 10000,
    "effect": "read"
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
    label: "Eagle 审片",
    description: spec.description,
    annotations: spec.annotations,
    resource: "file",
    effect: spec.effect,
    operation: spec.operation,
  })),
}

export const agentTools = createCommandTools(source, {
  id: "eagle",
  label: "Eagle 审片",
  summary: "Eagle 图库只读审片、画质评估、RAW 试渲染与操作指引",
  guide: "先查 eagle_library 或 eagle_help 获取图库文件夹与指引，再用 read 执行审片、画质分析、RAW 渲染与评估。",
  scopes: {
  "read": "读取 Eagle 图库结构、审片拼图、画质分析、RAW 试渲染、评估与操作指引"
},
  splitRead: true,
})

const maxTimeoutMs = Math.max(0, ...rawSpecs.map((s) => s.timeoutMs ?? 0))
if (maxTimeoutMs > 0) {
  for (const op of Object.values(agentTools.operations)) {
    op.timeoutMs = Math.max(op.timeoutMs ?? 0, maxTimeoutMs)
  }
}
