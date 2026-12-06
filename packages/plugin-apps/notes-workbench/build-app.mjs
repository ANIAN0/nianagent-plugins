import { declareApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";
import { notesWorkbenchOperations } from "./contract.mjs";
import {
  noteTools,
  readOnlyTools,
} from "@moon/workbench-shared/plugins/notes-workbench/tool-catalog.mjs";

const toolContract = declareApplicationTools(
  "notes-workbench",
  "笔记工作台",
  "record",
  noteTools.map((tool) => tool.spec),
  (tool) => ({ readOnlyHint: readOnlyTools.has(tool.name) }),
);

export const entry = "app-entry.mjs";
export const operations = { ...notesWorkbenchOperations, ...toolContract.operations };
export const piTools = toolContract.piTools;
