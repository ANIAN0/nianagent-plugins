import { operations as base } from "./contract.mjs"
import { agentTools } from "./agent-tools.mjs"

export const entry = "app-entry.mjs"
export const operations = { ...base, ...agentTools.operations }
export const piTools = agentTools.piTools
