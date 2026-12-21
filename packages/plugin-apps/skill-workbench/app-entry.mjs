import { tools } from "./agent-tools.mjs";
import { exposeApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";
import { activate as activateApplication } from "./host.mjs";

export async function activate(host) {
  const application = exposeApplicationTools(await activateApplication(host));
  return tools.bind(application, application.workbench);
}
