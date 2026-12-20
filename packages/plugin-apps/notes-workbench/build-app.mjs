import { notesWorkbenchOperations } from "./contract.mjs";
import { agentTools } from "./agent-tools.mjs";

export const entry = "app-entry.mjs";
export const operations = { ...notesWorkbenchOperations, ...agentTools.operations };
export const piTools = agentTools.piTools;
