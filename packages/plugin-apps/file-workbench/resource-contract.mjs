import {
  resourceRefSchema as fileResourceRefSchema,
  resourcePurposeSchema,
  resourceResolutionSchema,
} from "../../workbench-shared/src/resource-schema.mjs"
import { isResourceRef } from "../../workbench-shared/src/resource-ref.mjs"
// @ts-check
import { basename } from "node:path"

export const FILE_PROVIDER_ID = "file-workbench"
export const FILE_RESOURCE_KINDS = Object.freeze([
  "file",
  "directory",
  "selection",
])

const kindSet = new Set(FILE_RESOURCE_KINDS)

export function fileToResourceRef({
  path,
  name,
  kind = "file",
  mimeType,
  version,
}) {
  const id = String(path || "").trim()
  if (!id) throw new TypeError("文件缺少有效路径，无法生成 ResourceRef。")
  const resolvedKind = kindSet.has(kind) ? kind : "file"
  const title = (typeof name === "string" && name.trim()) || basename(id) || id
  return {
    version: 1,
    provider: FILE_PROVIDER_ID,
    kind: resolvedKind,
    id,
    ...(typeof version === "string" && version.trim()
      ? { revision: version.trim().slice(0, 512) }
      : {}),
    snapshot: {
      title: title.slice(0, 512),
      ...(typeof mimeType === "string" && mimeType.trim()
        ? { mimeType: mimeType.trim() }
        : {}),
    },
  }
}

export function validateFileRefInput(ref) {
  if (!isResourceRef(ref)) return "无效的 ResourceRef 对象。"
  if (ref.provider !== FILE_PROVIDER_ID) {
    return `ResourceRef 提供者不匹配：期望 ${FILE_PROVIDER_ID}，收到 ${String(ref.provider)}。`
  }
  if (typeof ref.kind !== "string" || !kindSet.has(ref.kind)) {
    return `不支持的文件资源类型：${String(ref.kind)}。`
  }
  if (ref.id.includes("\0")) return "文件标识无效。"
  return ""
}

export const fileCapabilityOperations = {
  openFile: {
    title: "按路径或 ResourceRef 打开文件预览",
    input: {
      type: "object",
      properties: {
        path: { type: "string", minLength: 1, maxLength: 4096 },
        ref: fileResourceRefSchema,
      },
      required: [],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        ...resourceResolutionSchema.properties,
        requested: { type: "boolean" },
        requestedPath: { type: "string" },
        name: { type: "string" },
      },
      required: ["ref", "requested"],
      additionalProperties: false,
    },
    readOnly: false,
    module: "文件工作栏",
    remote: false,
    effect: "按意图打开文件预览或返回文件标准 ResourceRef 信息。",
    example: { path: "README.md" },
    condition: "文件插件已启用。",
    errors: "路径无效或文件不存在。",
  },
  resourceResolve: {
    title: "解析单个文件 ResourceRef",
    input: {
      type: "object",
      properties: {
        ref: fileResourceRefSchema,
        purpose: resourcePurposeSchema,
        maxEdge: { type: "integer", minimum: 16, maximum: 4096 },
      },
      required: ["ref", "purpose"],
      additionalProperties: false,
    },
    output: resourceResolutionSchema,
    readOnly: true,
    timeoutMs: 30000,
  },
  resourceResolveMany: {
    title: "批量解析文件 ResourceRef",
    input: {
      type: "object",
      properties: {
        refs: {
          type: "array",
          items: fileResourceRefSchema,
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
