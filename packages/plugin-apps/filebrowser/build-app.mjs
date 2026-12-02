import { filebrowserOperations } from "./contract.mjs";
import { toolContract } from "./tool-catalog.mjs";

export const entry = "app-entry.mjs";
export const operations = { ...filebrowserOperations, ...toolContract.operations };
export const piTools = toolContract.piTools;
