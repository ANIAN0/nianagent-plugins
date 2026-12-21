import { business } from "./business.mjs"
import { exposeApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";
import { activate as activateApplication } from "./host.mjs";

export async function activate(host) {
  const application = exposeApplicationTools(await activateApplication(host));
  return business.bind({
    ...application,
    operations: {
      ...application.operations,
      endChatSession: {
        async execute(_input, context) {
          await application.endChatSession(context);
          return {};
        },
      },
    },
  });
}
