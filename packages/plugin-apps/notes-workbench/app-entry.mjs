import { exposeApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";
import { activate as activateApplication } from "./host.mjs";

function withNotesDelivery(name, toolExecute) {
  return async (input, context, signal) => {
    const result = await toolExecute(input, context, signal);
    if (
      !result?.isError &&
      typeof result?.content?.[0]?.text === "string"
    ) {
      const data = JSON.parse(result.content[0].text);
      if (typeof data?.draftId === "string" && data.draftId) {
        const title =
          typeof data.title === "string" && data.title
            ? data.title
            : data.draftId;
        const summaryText =
          typeof input?.summary === "string" && input.summary
            ? input.summary
            : typeof data.sequence === "number"
              ? `v${data.sequence}`
              : data.versionId || "";
        return {
          ...result,
          details: {
            ...result.details,
            moonDelivery: {
              kind: "notes-page",
              version: 1,
              summary: summaryText ? `${title} · ${summaryText}` : title,
              payload: JSON.stringify({
                draftId: data.draftId,
                versionId: data.versionId,
                title,
                summary: summaryText || undefined,
              }),
            },
          },
        };
      }
    }
    return result;
  };
}

export async function activate(host) {
  const application = exposeApplicationTools(await activateApplication(host));
  return {
    ...application,
    operations: {
      ...application.operations,
      ...(application.operations.tool_publish_version
        ? {
            tool_publish_version: {
              ...application.operations.tool_publish_version,
              execute: withNotesDelivery(
                "publish_version",
                application.operations.tool_publish_version.execute,
              ),
            },
          }
        : {}),
      ...(application.operations.tool_open_version
        ? {
            tool_open_version: {
              ...application.operations.tool_open_version,
              execute: withNotesDelivery(
                "open_version",
                application.operations.tool_open_version.execute,
              ),
            },
          }
        : {}),
    },
  };
}
