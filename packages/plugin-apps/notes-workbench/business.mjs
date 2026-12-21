import { businessTools } from "@moon/plugin-app-kit/business-tools.mjs"
import { noteOperations } from "@moon/workbench-shared/plugins/notes-workbench/tool-catalog.mjs"

export const business = businessTools({
  id: "notes-workbench",
  label: "笔记工作台",
  operations: noteOperations,
  guide: {
    run: "内容包先 stage_package 后 publish_version。版本处理前核对版本号，永久删除仅适用于已归档草稿。",
  },
  groups: {
    drafts: [
      "write",
      "新建草稿",
      {
        create_draft: "v2_create_draft",
      },
    ],
    packages: [
      "write",
      "导入本机目录内容包",
      {
        stage_package: "v2_stage_package",
      },
    ],
    publication: [
      "write",
      "发布内容包或内联版本",
      {
        publish_version: "v2_publish_version",
        publish_inline: "v2_publish_inline",
      },
    ],
    versions: [
      "write",
      "删除或恢复指定版本",
      {
        set_version_deleted: "v2_set_version_deleted",
      },
    ],
    delete_draft: [
      "write",
      "永久删除已归档草稿",
      {
        delete_draft: "v2_delete_draft",
      },
    ],
  },
})
