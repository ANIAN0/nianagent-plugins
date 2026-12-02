import { activate as activateApplication } from "./host.mjs";
import { toolResult } from "./tool-result.mjs";

export async function activate(host) {
  const application = await activateApplication(host);
  return {
    ...application,
    operations: {
      ...application.operations,
      tool_opencli: {
        async execute(input, context, signal) {
          const result = await application.execute(input.arguments, context, signal);
          return {
            ...toolResult(result),
            details: { source: result.profile, capturedAt: result.capturedAt },
          };
        },
      },
      tool_run: { execute: application.sharedTools[0].execute },
    },
  };
}
