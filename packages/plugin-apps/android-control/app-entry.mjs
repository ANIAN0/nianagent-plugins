import { exposeApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";
import { activate as activateApplication } from "./host.mjs";

export async function activate(host) {
  return exposeApplicationTools(await activateApplication(host));
}
