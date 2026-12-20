import { skillWorkbenchOperations } from "@moon/workbench-shared/plugins/skill-workbench/contract.mjs";
import { agentTools } from "./agent-tools.mjs";

export const entry = "app-entry.mjs";
export const operations = { ...skillWorkbenchOperations, ...agentTools.operations };
export const piTools = agentTools.piTools;
