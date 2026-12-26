import { join } from "node:path"
import {
  buildSkillPagePath,
  skillToResourceRef,
  validateSkillRefInput,
} from "@moon/workbench-shared/plugins/skill-workbench/resource-contract.mjs"

function truncatePreview(markdown, maxChars = 1200) {
  if (typeof markdown !== "string") return ""
  return markdown.length <= maxChars
    ? markdown
    : markdown.slice(0, maxChars) + "\n…"
}

export function createSkillResourceResolver({ authored, external, projects }) {
  async function findAuthored(id) {
    const service = await authored()
    try {
      return await service.getSkillDetail(id)
    } catch (error) {
      if (error?.status === 404 || error?.code === "NOT_FOUND") return null
      throw error
    }
  }

  async function findExternal(id, file) {
    const rows = await external.list()
    const entry = rows.find((item) => item.id === id)
    if (!entry) return null
    const detail = await external.detail(file ? { id, file } : { id })
    return { entry, detail }
  }

  async function inspect({ id, file, includeBlocks = false }, signal) {
    signal?.throwIfAborted()
    if (id.startsWith("external--")) {
      const found = await findExternal(id, file)
      if (!found) {
        throw Object.assign(new Error(`外部 Skill 不存在：${id}`), {
          status: 404,
          code: "SKILL_NOT_FOUND",
        })
      }
      const { entry, detail } = found
      const ref = skillToResourceRef(entry)
      return {
        ref,
        kind: "external",
        skill: {
          id: entry.id,
          slug: entry.slug,
          name: entry.name,
          description: entry.description || "",
          origin: entry.origin || "",
          subdir: entry.subdir || "",
          revision: entry.revision || "",
          source: entry.source || "",
        },
        pagePath: buildSkillPagePath({ id: entry.id, view: "external" }),
        files: detail?.files ?? [],
        file: detail?.file ?? "",
        binary: Boolean(detail?.binary),
        content: detail && !detail.binary ? detail.content : "",
      }
    }

    const detail = await findAuthored(id)
    if (!detail) {
      throw Object.assign(new Error(`自建 Skill 不存在：${id}`), {
        status: 404,
        code: "SKILL_NOT_FOUND",
      })
    }
    const catalog = await projects.catalog(signal)
    const catalogEntry = catalog.authored.find((item) => item.id === id)
    const ref = skillToResourceRef({
      id: detail.skill.id,
      slug: detail.skill.slug,
      name: detail.skill.name,
      version: detail.skill.currentVersion,
      revision: detail.skill.revision,
    })
    return {
      ref,
      kind: "authored",
      skill: {
        id: detail.skill.id,
        slug: detail.skill.slug,
        name: detail.skill.name,
        description: detail.skill.description || "",
        version: detail.skill.currentVersion,
        revision: detail.skill.revision,
        source: catalogEntry?.source || "",
        updatedAt: detail.skill.updatedAt,
      },
      pagePath: buildSkillPagePath({ id: detail.skill.id, view: "authored" }),
      compiledMd: detail.compiledMd,
      assets: detail.assets.map((asset) => asset.relPath),
      ...(includeBlocks ? { blocks: detail.blocks } : {}),
    }
  }

  async function resolveCurrent(ref, purpose, signal) {
    signal?.throwIfAborted()
    const validationError = validateSkillRefInput(ref)
    if (validationError) {
      return {
        status: "error",
        ref,
        purpose,
        message: validationError,
      }
    }

    const id = ref.id
    if (id.startsWith("external--")) {
      const found = await findExternal(id, "SKILL.md")
      if (!found) {
        return {
          status: "missing",
          ref,
          purpose,
          message: `外部 Skill「${ref.snapshot?.title || id}」已删除或不存在。`,
        }
      }
      const { entry, detail } = found
      const nextRef = skillToResourceRef(entry)
      const compiledMd = detail && !detail.binary ? detail.content : ""
      const manifestPath = entry.source
        ? join(entry.source, detail?.file || "SKILL.md")
        : undefined
      const pagePath = buildSkillPagePath({ id: entry.id, view: "external" })
      const size = compiledMd
        ? Buffer.byteLength(compiledMd, "utf8")
        : undefined

      if (purpose === "preview") {
        return {
          status: "available",
          ref: nextRef,
          purpose,
          url: pagePath,
          mimeType: "text/markdown",
          ...(size !== undefined ? { size } : {}),
          data: {
            kind: "external",
            id: entry.id,
            slug: entry.slug,
            name: entry.name,
            description: entry.description || "",
            origin: entry.origin || "",
            revision: entry.revision || "",
            previewMd: truncatePreview(compiledMd),
            files: detail?.files ?? [],
          },
          meta: {
            kind: "external",
            slug: entry.slug,
            source: entry.source || "",
          },
        }
      }

      if (purpose === "open") {
        return {
          status: "available",
          ref: nextRef,
          purpose,
          url: pagePath,
          ...(entry.source ? { path: entry.source } : {}),
          mimeType: "text/markdown",
          meta: {
            kind: "external",
            slug: entry.slug,
            source: entry.source || "",
          },
        }
      }

      // read | attach
      return {
        status: "available",
        ref: nextRef,
        purpose,
        ...(manifestPath ? { path: manifestPath } : {}),
        url: pagePath,
        mimeType: "text/markdown",
        ...(size !== undefined ? { size } : {}),
        data: {
          kind: "external",
          id: entry.id,
          slug: entry.slug,
          name: entry.name,
          description: entry.description || "",
          origin: entry.origin || "",
          revision: entry.revision || "",
          source: entry.source || "",
          compiledMd,
          files: detail?.files ?? [],
        },
        meta: {
          kind: "external",
          slug: entry.slug,
          source: entry.source || "",
        },
      }
    }

    const detail = await findAuthored(id)
    if (!detail) {
      return {
        status: "missing",
        ref,
        purpose,
        message: `自建 Skill「${ref.snapshot?.title || id}」已删除或不存在。`,
      }
    }
    const catalog = await projects.catalog(signal)
    const catalogEntry = catalog.authored.find((item) => item.id === id)
    const sourceDir = catalogEntry?.source || ""
    const manifestPath = sourceDir ? join(sourceDir, "SKILL.md") : undefined
    const nextRef = skillToResourceRef({
      id: detail.skill.id,
      slug: detail.skill.slug,
      name: detail.skill.name,
      version: detail.skill.currentVersion,
      revision: detail.skill.revision,
    })
    const pagePath = buildSkillPagePath({
      id: detail.skill.id,
      view: "authored",
    })
    const compiledMd = detail.compiledMd || ""
    const size = Buffer.byteLength(compiledMd, "utf8")

    if (purpose === "preview") {
      return {
        status: "available",
        ref: nextRef,
        purpose,
        url: pagePath,
        mimeType: "text/markdown",
        size,
        data: {
          kind: "authored",
          id: detail.skill.id,
          slug: detail.skill.slug,
          name: detail.skill.name,
          description: detail.skill.description || "",
          version: detail.skill.currentVersion,
          revision: detail.skill.revision,
          previewMd: truncatePreview(compiledMd),
          blockCount: detail.blocks.length,
          assetCount: detail.assets.length,
        },
        meta: {
          kind: "authored",
          slug: detail.skill.slug,
          version: detail.skill.currentVersion,
          source: sourceDir,
        },
      }
    }

    if (purpose === "open") {
      return {
        status: "available",
        ref: nextRef,
        purpose,
        url: pagePath,
        ...(sourceDir ? { path: sourceDir } : {}),
        mimeType: "text/markdown",
        meta: {
          kind: "authored",
          slug: detail.skill.slug,
          version: detail.skill.currentVersion,
          source: sourceDir,
        },
      }
    }

    // read | attach
    return {
      status: "available",
      ref: nextRef,
      purpose,
      ...(manifestPath ? { path: manifestPath } : {}),
      url: pagePath,
      mimeType: "text/markdown",
      size,
      data: {
        kind: "authored",
        id: detail.skill.id,
        slug: detail.skill.slug,
        name: detail.skill.name,
        description: detail.skill.description || "",
        version: detail.skill.currentVersion,
        revision: detail.skill.revision,
        source: sourceDir,
        compiledMd,
        assets: detail.assets.map((asset) => asset.relPath),
      },
      meta: {
        kind: "authored",
        slug: detail.skill.slug,
        version: detail.skill.currentVersion,
        source: sourceDir,
      },
    }
  }

  async function resolveOne(ref, purpose, signal) {
    try {
      const result = await resolveCurrent(ref, purpose, signal)
      if (
        result.status === "available" &&
        ref.revision &&
        result.ref.revision !== ref.revision
      )
        return { status: "modified", ref, purpose }
      return result
    } catch (error) {
      signal?.throwIfAborted()
      return {
        ref,
        purpose,
        status: error?.status === 404 ? "missing" : "error",
        message: "无法读取技能内容。",
      }
    }
  }
  async function resolveMany({ refs, purpose }, signal) {
    const items = []
    for (const ref of refs) {
      items.push(await resolveOne(ref, purpose, signal))
    }
    return { items }
  }

  function openPage({ id, view, search, projectId, workspaceId } = {}) {
    const path = buildSkillPagePath({
      id,
      view,
      search,
      projectId: projectId || workspaceId,
    })
    const resolvedView =
      typeof view === "string" && view.trim()
        ? view.trim()
        : typeof id === "string" && id.startsWith("external--")
          ? "external"
          : "authored"
    return {
      path,
      view: resolvedView,
      ...(id ? { id } : {}),
    }
  }

  return {
    inspect,
    resolveOne,
    resolveMany,
    openPage,
  }
}
