import { tools } from "./agent-tools.mjs"
import { agentsMdOperations } from "./contract.mjs"

export const operations = {
  ...agentsMdOperations,
  ...tools.operations,
}
export const piTools = tools.piTools
