import { sessionWorkbenchOperations } from "./contract.mjs";
import { tools } from "./agent-tools.mjs";

export const entry = "app-entry.mjs";
export const operations = {
  ...sessionWorkbenchOperations,
  ...tools.operations,
};
export const piTools = tools.piTools;
