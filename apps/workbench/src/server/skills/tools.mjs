import { skillTools } from "@moon/workbench-shared/plugins/skill-workbench/tool-catalog.mjs"

export function buildSharedTools(service) {
  const actorFrom = (moon) =>
    moon?.actorId ? `agent:${moon.actorId}` : "agent:moon"

  const ok = (value) => ({
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  })

  const handlers = {
    async list_skills() {
      return ok({ skills: service.listSkills() })
    },
    async read_skill_blocks(input) {
      const detail = service.getSkillDetail(input.skillId)
      const asset =
        input.assetPath === undefined
          ? undefined
          : detail.assets.find((a) => a.relPath === input.assetPath)
      if (input.assetPath !== undefined && !asset)
        throw new Error("附属文件不存在，请重新读取文件列表。")
      return ok({
        asset,
        ...(input.historyOffset === undefined
          ? {}
          : service.history(input.skillId, input.historyOffset)),
        skill: detail.skill,
        blocks: detail.blocks,
        assets: detail.assets.map((a) => ({ relPath: a.relPath })),
      })
    },
    async get_block_lineage(input) {
      return ok(service.getBlockLineage(input.skillId, input.blockId))
    },
    async compare_versions(input) {
      return ok(
        service.compareVersions(
          input.skillId,
          input.fromVersion,
          input.toVersion,
          input.offset
        )
      )
    },
    async create_skill(input, moon) {
      return ok(
        await service.createSkill({
          ...input,
          actor: actorFrom(moon),
        })
      )
    },
    async add_block(input, moon) {
      return ok(
        service.addBlock(input.skillId, {
          ...input,
          actor: actorFrom(moon),
        })
      )
    },
    async update_block(input, moon) {
      return ok(
        service.updateBlock(input.skillId, input.blockId, {
          ...input,
          actor: actorFrom(moon),
        })
      )
    },
    async delete_block(input, moon) {
      return ok(
        service.deleteBlock(input.skillId, input.blockId, {
          revision: input.revision,
          actor: actorFrom(moon),
          reason: input.reason,
        })
      )
    },
    async reorder_blocks(input, moon) {
      return ok(
        service.reorderBlocks(input.skillId, {
          orderedBlockIds: input.orderedBlockIds,
          revision: input.revision,
          actor: actorFrom(moon),
          reason: input.reason,
        })
      )
    },
    async upsert_asset(input, moon) {
      return ok(
        service.upsertAsset(input.skillId, {
          relPath: input.relPath,
          content: input.content,
          revision: input.revision,
          actor: actorFrom(moon),
          reason: input.reason,
        })
      )
    },
    async publish_version(input, moon) {
      return ok(
        service.publishVersion(input.skillId, {
          summary: input.summary,
          revision: input.revision,
          actor: actorFrom(moon),
        })
      )
    },
  }
  return skillTools.map((spec) => ({ ...spec, execute: handlers[spec.name] }))
}
