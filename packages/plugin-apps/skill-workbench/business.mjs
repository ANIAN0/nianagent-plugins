import { schema } from "@moon/plugin-app-kit/tools.mjs"
import { businessTools, workbenchCommand } from "@moon/plugin-app-kit/business-tools.mjs"
import { skillWorkbenchOperations } from "@moon/workbench-shared/plugins/skill-workbench/contract.mjs"

const text = { type: "string" }
const number = { type: "integer", minimum: 0 }
const skillId = { ...text, pattern: "^[a-zA-Z0-9_-]+$" }
function skill(method, suffix, description, properties = {}, required = []) {
  return workbenchCommand(
    description,
    schema.object({ skillId, ...properties }, ["skillId", ...required]),
    ({ skillId, version, ...args }) => ({
      path: "/api/skills/" + skillId + suffix + (version === undefined ? "" : "/" + version),
      method,
      ...(method === "GET" || (!suffix && method === "DELETE") ? { query: args } : { body: args }),
    })
  )
}

export const business = businessTools({
  id: "skill-workbench",
  label: "技能库管理",
  operations: skillWorkbenchOperations,
  guide: {
    run: "先核对技能和安装位置。迁移、库操作和外部更新均先 preview 再按 previewId 提交，冲突时重新预览。",
  },
  groups: {
    authored: [
      "read",
      "自编技能详情和历史版本",
      {
        detail: skill("GET", "", "查看技能详情和修订号。"),
        history: skill("GET", "/history", "分页查询修订记录。", { offset: number }),
        version: skill("GET", "/versions", "按版本号读取快照。", { version: number }, ["version"]),
      },
    ],
    metadata: [
      "write",
      "修改自编技能元数据",
      {
        update_meta: skill(
          "PATCH",
          "",
          "按修订号更新名称、描述或导出目录，说明原因。",
          { reason: text, revision: text, name: text, description: text, exportDir: text },
          ["revision", "reason"]
        ),
      },
    ],
    remove: [
      "write",
      "删除技能或资源",
      {
        delete_asset: skill(
          "DELETE",
          "/assets",
          "删除指定相对路径的资源。",
          { revision: text, reason: text, relPath: text },
          ["revision", "reason", "relPath"]
        ),
        delete_skill: skill("DELETE", "", "按当前修订号删除自编技能。", { revision: text }, [
          "revision",
        ]),
      },
    ],
    export: [
      "write",
      "导出技能目录",
      {
        export_skill: skill(
          "POST",
          "/export",
          "将版本导出到目标绝对路径。导出草稿时传 revision。",
          { revision: text, versionNumber: number, targetDir: text }
        ),
      },
    ],
    catalog: [
      "read",
      "查询条目、来源、市场和回执",
      {
        activity: "activity",
        market_search: "marketSearch",
        preferences: "preferences",
        import_result: "importResult",
        update_result: "updateResult",
        library_detail: "libraryDetail",
        shared_sources: "sharedSources",
        list_project_skills: "listProjectSkills",
      },
    ],
    labels: [
      "write",
      "更新标签和命名预设",
      {
        save_labels: "saveLabels",
        save_preset: "savePreset",
      },
    ],
    library_actions: [
      "write",
      "预览或执行技能库条目操作",
      {
        preview_library_action: "previewLibraryAction",
        apply_library_action: "applyLibraryAction",
      },
    ],
    location: [
      "write",
      "预览及迁移全局技能目录",
      {
        preview_location: "previewLocation",
        apply_location: "applyLocation",
      },
    ],
    updates: [
      "write",
      "比较及更新外部共享来源",
      {
        preview_update: "previewUpdate",
        apply_update: "applyUpdate",
      },
    ],
  },
})
