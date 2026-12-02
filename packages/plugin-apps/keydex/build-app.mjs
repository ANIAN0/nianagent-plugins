import { keydexOperations } from "./contract.mjs";
import { toolContract } from "./tool-catalog.mjs";

export const entry = "app-entry.mjs";
export const operations = { ...keydexOperations, ...toolContract.operations };
export const piTools = toolContract.piTools;
