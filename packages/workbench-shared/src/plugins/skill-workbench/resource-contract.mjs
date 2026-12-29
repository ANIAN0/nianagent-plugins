import {
  resourceRefSchema as skillResourceRefSchema,
  resourcePurposeSchema,
  resourceResolutionSchema,
} from "../../resource-schema.mjs"
// @ts-check
import {
  RESOURCE_REF_VERSION,
  isResourceRef,
  RESOURCE_RESOLVE_STATUSES,
} from "../../resource-ref.mjs"

export const SKILL_PROVIDER_ID = "skill-workbench"
export const SKILL_RESOURCE_KIND = "skill"

/** @param {unknown} value @returns {value is Record<string, unknown>} */

/**
 * Build a stable ResourceRef (v1) for an authored or external Skill entry.
 * Contains no host-private absolute paths.
 * @param {{ id?: string, name?: string, slug?: string, revision?: string, version?: number }} skill
 */
export function skillToResourceRef(skill) {
  const id = String(skill?.id || "").trim()
  if (!id) throw new TypeError("Skill 缺少有效标识，无法生成 ResourceRef。")
  const title =
    (typeof skill?.name === "string" && skill.name.trim()) ||
    (typeof skill?.slug === "string" && skill.slug.trim()) ||
    id
  const revision =
    (typeof skill?.revision === "string" && skill.revision.trim()) ||
    (typeof skill?.version === "number" && skill.version > 0
      ? `v${skill.version}`
      : undefined)
  return {
    version: RESOURCE_REF_VERSION,
    provider: SKILL_PROVIDER_ID,
    kind: SKILL_RESOURCE_KIND,
    id,
    ...(revision ? { revision } : {}),
    snapshot: {
      title,
      mimeType: "text/markdown",
    },
  }
}

/** @param {string} status */
export function normalizeSkillResolveStatus(status) {
  return RESOURCE_RESOLVE_STATUSES.includes(
    /** @type {typeof RESOURCE_RESOLVE_STATUSES[number]} */ (status),
  )
    ? status
    : "error"
}

/**
 * @param {{ id?: string, view?: string, search?: string, projectId?: string }} [options]
 */
export function buildSkillPagePath({ id, view, search, projectId } = {}) {
  const params = new URLSearchParams()
  const safeId = typeof id === "string" ? id.trim() : ""
  const isExternal = safeId.startsWith("external--")
  const resolvedView =
    typeof view === "string" && view.trim()
      ? view.trim()
      : isExternal
        ? "external"
        : "authored"
  params.set("view", resolvedView)
  if (typeof search === "string" && search.trim()) {
    params.set("q", search.trim())
  }
  if (typeof projectId === "string" && projectId.trim()) {
    params.set("projectId", projectId.trim())
  }
  if (safeId) {
    if (isExternal) params.set("inspect", safeId)
    else params.set("id", safeId)
  }
  return `/skills?${params.toString()}`
}

/** @param {unknown} ref */
export function validateSkillRefInput(ref) {
  if (!isResourceRef(ref)) return "无效的 ResourceRef 对象。"
  if (ref.provider !== SKILL_PROVIDER_ID) {
    return `ResourceRef 提供者不匹配：期望 ${SKILL_PROVIDER_ID}，收到 ${String(ref.provider)}。`
  }
  if (ref.kind !== SKILL_RESOURCE_KIND) {
    return `不支持的资源类型：${String(ref.kind)}（仅支持 ${SKILL_RESOURCE_KIND}）。`
  }

  return ""
}

export const skillCapabilityOperations = {
  skillInspect: {
    title: "检视 Skill 详情与标准引用",
    input: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Skill 库标识（自建 ID 或 external--*）",
          pattern: "^[a-zA-Z0-9_-]{1,128}$",
        },
        file: {
          type: "string",
          description: "外部原包可选相对路径",
          maxLength: 512,
        },
        includeBlocks: {
          type: "boolean",
          description: "自建 Skill 是否附带结构化段落列表",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        ref: skillResourceRefSchema,
        kind: { type: "string", enum: ["authored", "external"] },
        skill: { type: "object" },
        pagePath: { type: "string" },
        files: { type: "array", items: { type: "string" } },
        file: { type: "string" },
        binary: { type: "boolean" },
        content: { type: "string" },
        compiledMd: { type: "string" },
        assets: { type: "array", items: { type: "string" } },
        blocks: { type: "array", items: { type: "object" } },
      },
      required: ["ref", "kind", "skill", "pagePath"],
      additionalProperties: false,
    },
    readOnly: true,
    module: "Moon Skill 工作台",
    remote: false,
    effect: "只读检视自建或外部 Skill 详情、内容与标准 ResourceRef。",
    example: {},
    condition: "Skill 工作台服务已就绪。",
    errors: "条目不存在、文件不可读或服务未启动。",
  },
  openSkillPage: {
    title: "定位 Skill 工作台页面路由",
    input: {
      type: "object",
      properties: {
        id: {
          type: "string",
          pattern: "^[a-zA-Z0-9_-]{1,128}$",
        },
        view: {
          type: "string",
          enum: [
            "authored",
            "external",
            "import",
            "positions",
            "distribute",
            "activity",
            "settings",
          ],
        },
        search: {
          type: "string",
          maxLength: 200,
        },
        workspaceId: { type: "string", maxLength: 128 },
        projectId: {
          type: "string",
          maxLength: 128,
        },
      },
      required: [],
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        path: { type: "string" },
        url: { type: "string" },
        view: { type: "string" },
        id: { type: "string" },
      },
      required: ["path", "view"],
      additionalProperties: false,
    },
    readOnly: true,
    module: "Moon Skill 工作台",
    remote: false,
    effect: "返回目标 Skill 或视图的工作台页面路径与地址。",
    example: {},
    condition: "Skill 工作台服务已就绪。",
    errors: "参数无效或服务未启动。",
  },
  resourceResolve: {
    title: "解析单个 Skill ResourceRef",
    input: {
      type: "object",
      properties: {
        ref: skillResourceRefSchema,
        purpose: resourcePurposeSchema,
        maxEdge: {
          type: "integer",
          minimum: 16,
          maximum: 4096,
        },
      },
      required: ["ref", "purpose"],
      additionalProperties: false,
    },
    output: resourceResolutionSchema,
    readOnly: true,
    timeoutMs: 60000,
  },
  resourceResolveMany: {
    title: "批量解析 Skill ResourceRef",
    input: {
      type: "object",
      properties: {
        refs: {
          type: "array",
          items: skillResourceRefSchema,
          maxItems: 256,
        },
        purpose: resourcePurposeSchema,
        maxEdge: {
          type: "integer",
          minimum: 16,
          maximum: 4096,
        },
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
