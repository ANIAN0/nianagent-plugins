import {gitReposCapabilityOperations} from "./resource-contract.mjs";
import { gitReposOperations } from "./contract.mjs";
import { tools } from "./agent-tools.mjs";

export const entry = "app-entry.mjs";
export const operations = {
  ...gitReposOperations,
  ...gitReposCapabilityOperations,
  ...tools.operations,
};
export const piTools = tools.piTools;
