import { combineTools } from "@moon/plugin-app-kit/business-tools.mjs";
import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs";
import { declareApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";
import { business } from "./business.mjs";
import {
  managementTools,
  readOnlyTools,
  skillTools,
} from "@moon/workbench-shared/plugins/skill-workbench/tool-catalog.mjs";

const toolContract = declareApplicationTools(
  "skill-workbench", "Skill 工作台", "record", skillTools,
  (tool) => ({ readOnlyHint: readOnlyTools.has(tool.name) }),
);

const management = createCommandTools(declareApplicationTools(
  "skill-workbench", "技能库", "file", managementTools,
  (tool) => ({ readOnlyHint: readOnlyTools.has(tool.name) }),
), {
  id: "skill-workbench", label: "技能库", splitRead: true,
  summary: "Moon 本机技能库、导入和项目安装",
  scopes: {
    read: "查询本机技能库、安装列表和安装回执",
    run: "预览或执行本机技能导入和项目安装",
  },
  guide: {
    read: "查本机技能库用 list_library，查看外部原包文件用 library_detail，核对安装记录用 list_installations。",
    run: "导入先 preview_import，安装先 preview_project_install，核对目标与预览后再执行对应 apply 操作。",
  },
});

const commands = createCommandTools(toolContract, {
  id: "skill-workbench", label: "Skill 工作台",
  summary: "Skill 技能文档、内容块、资源与发布版本",
  guide: {
    read: "先 list_skills，再 read_skill_blocks。追溯用 get_block_lineage，比较用 compare_versions。",
    run: "修改前核对块与版本。只有需要发布时才调用 publish_version。",
  },
  scopes: {
    read: "列出 Skill、读取内容块、追溯历史和比较版本",
    run: "创建 Skill，增删、编辑或排序内容块，更新资源和发布版本",
  },
  splitRead: true,
});
export const tools = combineTools(combineTools(commands, management), business);
export const agentTools = tools;
