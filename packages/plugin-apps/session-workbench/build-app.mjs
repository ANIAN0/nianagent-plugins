import { declareApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";
import { sessionWorkbenchOperations } from "./contract.mjs";
import { sessionTools } from "./tool-catalog.mjs";

const toolContract = declareApplicationTools(
  "session-workbench",
  "会话工作台",
  "record",
  sessionTools,
  () => ({ readOnlyHint: true }),
);

export const entry = "app-entry.mjs";
export const operations = {
  ...sessionWorkbenchOperations,
  ...toolContract.operations,
};
export const piTools = toolContract.piTools;
