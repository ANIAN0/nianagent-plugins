import { operations as base } from "./contract.mjs"
import { tools } from "./agent-tools.mjs"

export const entry = "app-entry.mjs"
export const operations = {
  ...base,
  ...tools.operations,
}
export const piTools = tools.piTools
