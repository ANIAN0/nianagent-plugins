import {
  resourceRefSchema as gitReposResourceRefSchema,
  resourcePurposeSchema,
} from "../../workbench-shared/src/resource-schema.mjs"

// @ts-check
export const GIT_REPOS_PROVIDER_ID = "git-repos"
export const GIT_REPOS_RESOURCE_KINDS = Object.freeze(["git-repo", "project"])

/** @param {unknown} value */

/** @param {{ id?: string, name?: string, ownerRepo?: string, updatedAt?: string } | null | undefined} repo */
export function repoToResourceRef(repo) {
  const id = String(repo?.id || "").trim()
  if (!id) throw new TypeError("仓库缺少有效 ID，无法生成 ResourceRef。")
  const title =
    (typeof repo?.name === "string" && repo.name.trim()) ||
    (typeof repo?.ownerRepo === "string" && repo.ownerRepo.trim()) ||
    id
  const revision =
    typeof repo?.updatedAt === "string" && repo.updatedAt.trim()
      ? repo.updatedAt.trim().slice(0, 512)
      : undefined
  return {
    version: 1,
    provider: GIT_REPOS_PROVIDER_ID,
    kind: "git-repo",
    id,
    ...(revision ? { revision } : {}),
    snapshot: {
      title: title.slice(0, 512),
      mimeType: "inode/directory",
    },
  }
}

export const gitReposCapabilityOperations = {
  resourceResolve: {
    title: "解析单个 Git 仓库或项目 ResourceRef",
    input: {
      type: "object",
      properties: {
        ref: gitReposResourceRefSchema,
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
    timeoutMs: 30000,
  },
  resourceResolveMany: {
    title: "批量解析 Git 仓库或项目 ResourceRef",
    input: {
      type: "object",
      properties: {
        refs: {
          type: "array",
          items: gitReposResourceRefSchema,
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
