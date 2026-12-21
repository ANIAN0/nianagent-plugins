import { boardOperations } from "./contract.mjs";
import { tools } from "./agent-tools.mjs";

export const entry = "app-entry.mjs";
export const operations = {
  ...boardOperations,
  ...tools.operations,
};
export const piTools = tools.piTools;
