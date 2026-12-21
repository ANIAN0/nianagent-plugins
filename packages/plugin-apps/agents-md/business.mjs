import { businessTools } from "@moon/plugin-app-kit/business-tools.mjs"
import { agentsMdOperations } from "./contract.mjs"

export const business = businessTools({
  id: "agents-md",
  label: "AGENTS.md",
  operations: agentsMdOperations,
  guide: {
    read: "先取 status 和版本，提交结果未知时查 replace_result。",
    run: "保存库需传完整列表。写项目先预览、核对路径和差异，再按 publicationId 提交。",
  },
  groups: {
    read: [
      "read",
      "模板库、片段与发布记录",
      {
        status: "status",
        preview_detail: "previewDetail",
        recent_publication: "recentPublication",
        replace_result: "replaceResult",
      },
    ],
    library: [
      "write",
      "修改片段或模板库",
      {
        save_snippets: "saveSnippets",
        save_templates: "saveTemplates",
      },
    ],
    preview: [
      "write",
      "生成预览及解决冲突",
      {
        preview_project_edit: "previewProjectEdit",
        preview_sync: "previewSync",
        resolve_preview: "resolvePreview",
      },
    ],
    publish: [
      "write",
      "按预览更新项目文件",
      {
        replace_projects: "replaceProjects",
      },
    ],
  },
})
