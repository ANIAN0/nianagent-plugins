import { keydexOperations } from "./contract.mjs";
import { agentTools } from "./agent-tools.mjs";

export const entry = "app-entry.mjs";
export const operations = {
  ...keydexOperations,
  ...agentTools.operations,
};
for (const operation of Object.values(operations)) operation.timeoutMs = 135_000;
export const piTools = agentTools.piTools;
