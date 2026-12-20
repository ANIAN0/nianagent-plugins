import { agentTools } from "./agent-tools.mjs";
import { exposeApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";
import { activate as activateApplication } from "./host.mjs";

export async function activate(host) {
  return agentTools.bind(exposeApplicationTools(await activateApplication(host)));
}
