import { noteOperations } from "../../workbench-shared/src/plugins/notes-workbench/tool-catalog.mjs"
import {
  resourceRefSchema as noteResourceRefSchema,
  resourcePurposeSchema,
  resourceResolutionSchema,
} from "../../workbench-shared/src/resource-schema.mjs"
import { isResourceRef } from "../../workbench-shared/src/resource-ref.mjs"
// @ts-check
export const NOTES_PROVIDER_ID = "notes-workbench"
export const NOTES_RESOURCE_KINDS = Object.freeze([
  "note",
  "markdown",
  "board",
  "ui",
])

const kindSet = new Set(NOTES_RESOURCE_KINDS)

export function mimeTypeForNoteKind(kind) {
  if (kind === "board") return "application/json"
  if (kind === "ui") return "text/html"
  return "text/markdown"
}

export function noteToResourceRef(note) {
  const id = String(note?.id || note?.draftId || "").trim()
  if (!id) throw new TypeError("笔记缺少有效标识，无法生成 ResourceRef。")
  const kind =
    typeof note?.kind === "string" && kindSet.has(note.kind)
      ? note.kind
      : "markdown"
  const title = (typeof note?.title === "string" && note.title.trim()) || id
  const revision =
    (typeof note?.revision === "string" && note.revision.trim()) || undefined
  return {
    version: 1,
    provider: NOTES_PROVIDER_ID,
    kind,
    id,
    ...(revision ? { revision } : {}),
    snapshot: {
      title: title.slice(0, 512),
      mimeType: mimeTypeForNoteKind(kind),
    },
  }
}

export function validateNoteRefInput(ref) {
  if (!isResourceRef(ref)) return "无效的 ResourceRef 对象。"
  if (ref.provider !== NOTES_PROVIDER_ID) {
    return `ResourceRef 提供者不匹配：期望 ${NOTES_PROVIDER_ID}，收到 ${String(ref.provider)}。`
  }
  if (typeof ref.kind !== "string" || !kindSet.has(ref.kind)) {
    return `不支持的笔记资源类型：${String(ref.kind)}。`
  }
  if (!/^[-\w]+(?::[-\w]+)?$/.test(ref.id)) return "笔记标识无效。"
  return ""
}

export function buildNotesPagePath({
  documentId,
  versionId,
  projectId,
  intent,
} = {}) {
  const query = new URLSearchParams()
  if (typeof projectId === "string" && projectId.trim()) {
    query.set("projectId", projectId.trim())
  }
  if (typeof intent === "string" && intent.trim()) {
    query.set("intent", intent.trim())
  }
  const hashParams = new URLSearchParams()
  if (typeof documentId === "string" && documentId.trim()) {
    hashParams.set("draft", documentId.trim())
  }
  if (typeof versionId === "string" && versionId.trim()) {
    hashParams.set("version", versionId.trim())
  }
  const searchStr = query.toString()
  const hashStr = hashParams.toString()
  return `/notes${searchStr ? `?${searchStr}` : ""}${hashStr ? `#v2?${hashStr}` : ""}`
}

const versionOutput = noteOperations.v2_read_version.output.properties.value
const listOutput = noteOperations.v2_list_drafts.output.properties.value

export const notesCapabilityOperations = {
  notesList: {
    title: "列出笔记文档并返回标准 ResourceRef",
    input: {
      type: "object",
      properties: {
        projectId: { type: "string", maxLength: 64 },
        kind: { type: "string", enum: ["markdown", "board", "ui"] },
        archived: { type: "boolean" },
        cursor: { type: "string", maxLength: 256 },
      },
      required: [],
      additionalProperties: false,
    },
    output: {
      ...listOutput,
      properties: {
        ...listOutput.properties,
        items: {
          type: "array",
          items: {
            type: "object",
            properties: { ref: noteResourceRefSchema, draft: { type: "object" } },
            required: ["ref", "draft"],
            additionalProperties: false,
          },
        },
      },
    },
    readOnly: true,
    module: "Moon 笔记工作台",
    remote: false,
    effect: "只读列出笔记文档列表及对应的标准 ResourceRef。",
    example: {},
    condition: "笔记工作台服务已就绪。",
    errors: "工作台服务未运行或读取失败。",
  },
  notesRead: {
    title: "读取笔记详情与标准 ResourceRef",
    input: {
      type: "object",
      properties: {
        documentId: { type: "string", minLength: 1, maxLength: 64 },
        versionId: { type: "string", minLength: 1, maxLength: 64 },
      },
      required: ["documentId"],
      additionalProperties: false,
    },
    output: {
      ...versionOutput,
      properties: { ...versionOutput.properties, ref: noteResourceRefSchema },
      required: [...versionOutput.required, "ref"],
    },
    readOnly: true,
    module: "Moon 笔记工作台",
    remote: false,
    effect: "只读获取笔记文档正文/画布内容、修订信息与标准 ResourceRef。",
    example: {},
    condition: "笔记工作台服务已就绪。",
    errors: "文档不存在或工作台服务未运行。",
  },
  openNotesPage: {
    title: "定位笔记工作台页面路由",
    input: {
      type: "object",
      properties: {
        documentId: { type: "string", maxLength: 64 },
        versionId: { type: "string", maxLength: 64 },
        projectId: { type: "string", maxLength: 128 },
      },
      required: [],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        path: { type: "string" },
        url: { type: "string" },
        documentId: { type: "string" },
      },
      required: ["path", "url"],
      additionalProperties: false,
    },
    readOnly: true,
    module: "Moon 笔记工作台",
    remote: false,
    effect: "返回目标笔记或工作台页面的深链路径与地址。",
    example: {},
    condition: "笔记工作台插件已启用。",
    errors: "工作台服务未运行。",
  },
  resourceResolve: {
    title: "解析单个笔记 ResourceRef",
    input: {
      type: "object",
      properties: {
        ref: noteResourceRefSchema,
        purpose: resourcePurposeSchema,
        maxEdge: { type: "integer", minimum: 16, maximum: 4096 },
      },
      required: ["ref", "purpose"],
      additionalProperties: false,
    },
    output: resourceResolutionSchema,
    readOnly: true,
    timeoutMs: 60000,
  },
  resourceResolveMany: {
    title: "批量解析笔记 ResourceRef",
    input: {
      type: "object",
      properties: {
        refs: {
          type: "array",
          items: noteResourceRefSchema,
          maxItems: 256,
        },
        purpose: resourcePurposeSchema,
        maxEdge: { type: "integer", minimum: 16, maximum: 4096 },
      },
      required: ["refs", "purpose"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: { type: "object", additionalProperties: true },
        },
      },
      required: ["items"],
      additionalProperties: false,
    },
    readOnly: true,
    timeoutMs: 60000,
  },
}
