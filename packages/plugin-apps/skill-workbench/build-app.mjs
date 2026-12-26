import { skillWorkbenchOperations } from "@moon/workbench-shared/plugins/skill-workbench/contract.mjs";
import { skillCapabilityOperations } from "@moon/workbench-shared/plugins/skill-workbench/resource-contract.mjs";
import { tools } from "./agent-tools.mjs";

export const entry = "app-entry.mjs";
export const operations = {
  ...skillWorkbenchOperations,
  ...skillCapabilityOperations,
  ...tools.operations,
};
export const piTools = tools.piTools;
