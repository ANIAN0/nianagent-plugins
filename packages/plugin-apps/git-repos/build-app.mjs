import { gitReposOperations } from "./contract.mjs";
import { toolContract } from "./tool-catalog.mjs";

export const entry = "app-entry.mjs";
export const operations = { ...gitReposOperations, ...toolContract.operations };
export const piTools = toolContract.piTools;
