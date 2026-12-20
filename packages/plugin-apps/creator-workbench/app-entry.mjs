import { exposeApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs"
import { agentTools } from "./agent-tools.mjs"
import { activate as activateApplication } from "./host.mjs"

export async function activate(host) {
  const application = agentTools.bind(
    exposeApplicationTools(await activateApplication(host))
  )
  // Standalone tools keep their own authorization even when described by help.
  const help = application.operations.tool_help
  application.operations.tool_help = {
    execute(input, context, signal) {
      if (input.operation !== "export")
        return help.execute(input, context, signal)
      const tool = agentTools.piTools.find(
        (item) => item.sharedName === "export"
      )
      const data = {
        entry: tool.sharedName,
        description: tool.description,
        inputSchema: agentTools.operations[tool.operation].input,
        annotations: tool.annotations,
      }
      return {
        content: [{ type: "text", text: JSON.stringify(data) }],
        structuredContent: data,
      }
    },
  }
  return application
}
