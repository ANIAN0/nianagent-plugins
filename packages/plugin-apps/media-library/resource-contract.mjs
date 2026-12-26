import {
  resourceRefSchema,
  resourcePurposeSchema,
} from "../../workbench-shared/src/resource-schema.mjs"
import { RESOURCE_RESOLVE_STATUSES } from "../../workbench-shared/src/resource-ref.mjs"
import {
  mediaAssetToResourceRef as assetToResourceRef,
  mediaRefInput,
} from "../../workbench-shared/src/media-ref.mjs"
export { assetToResourceRef, mediaRefInput }
export function normalizeMediaStatus(status) {
  return RESOURCE_RESOLVE_STATUSES.includes(status) ? status : "error"
}
export const mediaStatusMessages = Object.freeze({
  missing: "原件缺失",
  ambiguous: "有多个候选或文件身份已变化",
  modified: "原件已修改",
  offline: "媒体库离线",
  disabled: "媒体库已停用",
  error: "读取失败",
})

export function buildResolveResult(originalRef, purpose, resolved) {
  const status = normalizeMediaStatus(resolved?.status)
  const usable = status === "available" || status === "moved"
  if (usable) {
    const expected = mediaRefInput(originalRef)
    if (
      resolved.libraryId !== expected.libraryId ||
      resolved.kind !== originalRef.kind
    )
      return { status: "error", ref: originalRef, purpose }
    if (
      (expected.sha256 && expected.sha256 !== resolved.sha256) ||
      (originalRef.revision &&
        ![resolved.sha256, resolved.version].includes(originalRef.revision))
    )
      return { status: "modified", ref: originalRef, purpose }
  }
  const updatedRef =
    usable && purpose !== "preview" && resolved?.libraryId
      ? assetToResourceRef(resolved)
      : originalRef
  return {
    status,
    ref: updatedRef,
    purpose,
    ...(typeof resolved?.path === "string" && resolved.path
      ? { path: resolved.path }
      : {}),
    ...(typeof resolved?.mime === "string" && resolved.mime
      ? { mimeType: resolved.mime }
      : {}),
    ...(typeof resolved?.size === "number" ? { size: resolved.size } : {}),
    ...(typeof resolved?.width === "number" ? { width: resolved.width } : {}),
    ...(typeof resolved?.height === "number"
      ? { height: resolved.height }
      : {}),
    ...(typeof resolved?.sha256 === "string" && resolved.sha256
      ? { sha256: resolved.sha256 }
      : {}),
    ...(Array.isArray(resolved?.candidates)
      ? { candidates: resolved.candidates }
      : {}),
    ...(!usable
      ? {
          message:
            resolved?.error?.message ||
            mediaStatusMessages[status] ||
            "无法读取原件",
        }
      : {}),
    ...(resolved && typeof resolved === "object"
      ? {
          meta: {
            libraryId: resolved.libraryId,
            relPath: resolved.relPath,
            fileRef: resolved.fileRef,
            version: resolved.version,
            mediaId: resolved.mediaId,
            name: resolved.name,
            kind: resolved.kind,
          },
        }
      : {}),
  }
}

export const mediaCapabilityOperations = {
  mediaPick: {
    title: "选择媒体素材",
    input: {
      type: "object",
      properties: {
        multiple: { type: "boolean" },
        kind: { type: "string", enum: ["image", "gif", "video"] },
        formats: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 32 },
          maxItems: 16,
        },
        libraryId: { type: "string", maxLength: 128 },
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
            properties: {
              ref: resourceRefSchema,
              asset: { type: "object", additionalProperties: true },
            },
            required: ["ref", "asset"],
            additionalProperties: false,
          },
        },
      },
      required: ["items"],
      additionalProperties: false,
    },
    readOnly: false,
    timeoutMs: 600000,
  },
  resourceResolve: {
    title: "解析媒体素材",
    input: {
      type: "object",
      properties: {
        ref: resourceRefSchema,
        purpose: resourcePurposeSchema,
        maxEdge: { type: "integer", minimum: 16, maximum: 4096 },
      },
      required: ["ref", "purpose"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      additionalProperties: true,
    },
    readOnly: true,
    timeoutMs: 600000,
  },
  resourceResolveMany: {
    title: "批量解析媒体素材",
    input: {
      type: "object",
      properties: {
        refs: {
          type: "array",
          items: resourceRefSchema,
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
    timeoutMs: 600000,
  },
}
