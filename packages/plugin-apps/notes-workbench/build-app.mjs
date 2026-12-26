import { notesWorkbenchOperations } from "./contract.mjs";
import { notesCapabilityOperations } from "./resource-contract.mjs";
import { tools } from "./agent-tools.mjs";

export const entry = "app-entry.mjs";
export const operations = {
  ...notesWorkbenchOperations,
  ...notesCapabilityOperations,
  ...tools.operations,
};
export const piTools = tools.piTools;
