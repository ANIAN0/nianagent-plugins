import { business } from "./business.mjs"
import { exposeApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";
import { activate as activateApplication } from "./host.mjs";

export async function activate(host) {
  return business.bind(exposeApplicationTools(await activateApplication(host)));
}
