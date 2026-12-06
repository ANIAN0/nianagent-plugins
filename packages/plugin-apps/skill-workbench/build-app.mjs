import { declareApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";
import { skillWorkbenchOperations } from "@moon/workbench-shared/plugins/skill-workbench/contract.mjs";
import {
  managementTools,
  readOnlyTools,
  skillTools,
} from "@moon/workbench-shared/plugins/skill-workbench/tool-catalog.mjs";

const managementNames = new Set(managementTools.map((tool) => tool.name));
const toolContract = declareApplicationTools(
  "skill-workbench",
  "Skill 工作台",
  "record",
  [...skillTools, ...managementTools],
  (tool) => ({ readOnlyHint: readOnlyTools.has(tool.name) }),
);

export const entry = "app-entry.mjs";
export const operations = { ...skillWorkbenchOperations, ...toolContract.operations };
export const piTools = toolContract.piTools.map((tool) =>
  managementNames.has(tool.sharedName) ? { ...tool, resource: "file" } : tool,
);
