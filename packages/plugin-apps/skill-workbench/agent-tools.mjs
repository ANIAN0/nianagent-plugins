import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs";
import { declareApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";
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
  id: "skill-workbench", label: "技能库", prefix: "library_", splitRead: true,
  summary: "Moon 本机技能库、导入和项目安装",
  scopes: {
    library_read: "查询本机技能库、安装列表和安装回执",
    library_run: "预览或执行本机技能导入和项目安装",
  },
  guide: "先查 list_library 和 list_installations。导入先 preview_import，安装先 preview_project_install，核对目标与预览后再执行对应 apply 操作。",
});

const commands = createCommandTools(toolContract, {
  id: "skill-workbench", label: "Skill 工作台",
  summary: "Skill 技能文档、内容块、资源与发布版本",
  guide: "先 list_skills，再 read_skill_blocks。修改前核对块与版本，追溯用 get_block_lineage，比较用 compare_versions。只有需要发布时才调用 publish_version。",
  scopes: {
    read: "列出 Skill、读取内容块、追溯历史和比较版本",
    run: "创建 Skill，增删、编辑或排序内容块，更新资源和发布版本",
  },
  splitRead: true,
});
export const agentTools = {
  operations: { ...commands.operations, ...management.operations },
  piTools: [...commands.piTools, ...management.piTools],
  bind: (app) => management.bind(commands.bind(app)),
};
