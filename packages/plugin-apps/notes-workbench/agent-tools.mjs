import { combineTools } from "@moon/plugin-app-kit/business-tools.mjs"
import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs"
import { declareApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs"
import { business } from "./business.mjs"
import {
  noteTools,
  readOnlyTools,
} from "@moon/workbench-shared/plugins/notes-workbench/tool-catalog.mjs"

const toolContract = declareApplicationTools(
  "notes-workbench",
  "笔记工作台",
  "record",
  noteTools.map((tool) => tool.spec),
  (tool) => ({ readOnlyHint: readOnlyTools.has(tool.name) })
)

const commands = createCommandTools(toolContract, {
  id: "notes-workbench",
  label: "笔记工作台",
  summary: "项目文档、Markdown 笔记、画布、版本和评论",
  guide: {
    read: "先 list_catalog 定位文档，已知 documentId 直接 read_document。定位评论时读取 targets，读取附件时传入对应版本的 revision。",
    run: "修改时把最新 revision 作为 write_document 的 baseRevision，冲突后重读合并。保存工作稿不会创建版本。创建评论时传入对应版本的 revision。归档后只读。",
  },
  scopes: {
    read: "查找笔记目录、读取文档与附件、比较版本和查看评论",
    run: "管理笔记目录、新建或修改文档、保存版本和处理评论",
  },
  splitRead: true,
})

export const tools = combineTools(commands, business)
export const agentTools = tools
