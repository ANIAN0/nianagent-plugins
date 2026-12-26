import { memosOperations } from "./contract.mjs";
import { memosCapabilityOperations } from "./resource-contract.mjs";
import { agentTools } from "./agent-tools.mjs";

export const entry = "app-entry.mjs";
export const operations = {
  ...memosOperations,
  ...memosCapabilityOperations,
  ...agentTools.operations,
};
// Allow the configured HTTP timeout (up to 120s) to expire before the worker deadline.
for (const tool of agentTools.piTools) {
  operations[tool.operation].timeoutMs = Math.max(operations[tool.operation].timeoutMs ?? 0, 125000);
}
export const piTools = agentTools.piTools;
