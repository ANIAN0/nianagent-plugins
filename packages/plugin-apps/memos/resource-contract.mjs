import {
  resourceRefSchema as memoResourceRefSchema,
  resourcePurposeSchema,
  resourceResolutionSchema,
} from "../../workbench-shared/src/resource-schema.mjs"
import { isResourceRef } from "../../workbench-shared/src/resource-ref.mjs"
// @ts-check
export const MEMOS_PROVIDER_ID = "memos"
export const MEMOS_RESOURCE_KINDS = Object.freeze(["memo", "attachment"])

const kindSet = new Set(MEMOS_RESOURCE_KINDS)

export function memoToResourceRef(memo) {
  const id = String(memo?.name || memo?.id || "").trim()
  if (!id) throw new TypeError("备忘录缺少有效标识，无法生成 ResourceRef。")
  const firstLine =
    typeof memo?.content === "string"
      ? memo.content
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find(Boolean) || ""
      : ""
  const title = (firstLine || id).slice(0, 120)
  const revision =
    (typeof memo?.updateTime === "string" && memo.updateTime.trim()) ||
    undefined
  return {
    version: 1,
    provider: MEMOS_PROVIDER_ID,
    kind: "memo",
    id,
    ...(revision ? { revision } : {}),
    snapshot: {
      title,
      mimeType: "text/markdown",
    },
  }
}

export function attachmentToResourceRef(attachment) {
  const id = String(attachment?.name || attachment?.id || "").trim()
  if (!id) throw new TypeError("附件缺少有效标识，无法生成 ResourceRef。")
  const title =
    (typeof attachment?.filename === "string" && attachment.filename.trim()) ||
    id
  const mimeType =
    (typeof attachment?.type === "string" && attachment.type.trim()) ||
    undefined
  return {
    version: 1,
    provider: MEMOS_PROVIDER_ID,
    kind: "attachment",
    id,
    snapshot: {
      title: title.slice(0, 512),
      ...(mimeType ? { mimeType } : {}),
    },
  }
}

export function validateMemoRefInput(ref) {
  if (!isResourceRef(ref)) return "无效的 ResourceRef 对象。"
  if (ref.provider !== MEMOS_PROVIDER_ID) {
    return `ResourceRef 提供者不匹配：期望 ${MEMOS_PROVIDER_ID}，收到 ${String(ref.provider)}。`
  }
  if (typeof ref.kind !== "string" || !kindSet.has(ref.kind)) {
    return `不支持的 Memos 资源类型：${String(ref.kind)}。`
  }

  return ""
}

export const memosCapabilityOperations = {
  memoList: {
    title: "列出 Memos 备忘录并返回标准 ResourceRef",
    input: {
      type: "object",
      properties: {
        pageSize: { type: "integer", minimum: 1, maximum: 100 },
        pageToken: { type: "string", maxLength: 512 },
        filter: { type: "string", maxLength: 1024 },
        query: { type: "string", maxLength: 512 },
      },
      required: [],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: { ref: memoResourceRefSchema, memo: { type: "object" } },
            required: ["ref", "memo"],
            additionalProperties: false,
          },
        },
        nextPageToken: { type: "string" },
      },
      required: ["items", "nextPageToken"],
      additionalProperties: false,
    },
    readOnly: true,
    module: "Memos 插件",
    remote: false,
    effect: "只读列出或搜索 Memos 备忘录，并附带标准 ResourceRef。",
    example: {},
    condition: "Memos 插件已启用且已完成实例地址与凭据配置。",
    errors: "未配置实例、凭据失效或网络不可达。",
  },
  resourceResolve: {
    title: "解析单个 Memos ResourceRef",
    input: {
      type: "object",
      properties: {
        ref: memoResourceRefSchema,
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
    title: "批量解析 Memos ResourceRef",
    input: {
      type: "object",
      properties: {
        refs: {
          type: "array",
          items: memoResourceRefSchema,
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
    timeoutMs: 120000,
  },
}
