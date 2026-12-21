import { tools } from "./agent-tools.mjs"
import { projectManagerOperations } from "./contract.mjs"

export const operations = {
  ...projectManagerOperations,
  ...tools.operations,
}
export const piTools = tools.piTools
