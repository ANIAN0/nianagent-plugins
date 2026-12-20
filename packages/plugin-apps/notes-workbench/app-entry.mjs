import { agentTools } from "./agent-tools.mjs";
import { exposeApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";
import { activate as activateApplication } from "./host.mjs";

function withNotesDelivery(toolExecute) {
  return async (input, context, signal) => {
    const result = await toolExecute(input, context, signal);
    if (
      !result?.isError &&
      typeof result?.content?.[0]?.text === "string"
    ) {
      const data = JSON.parse(result.content[0].text);
      if (data?.openUrl && data.documentId && data.versionId) {
        const title =
          typeof data.title === "string" && data.title
            ? data.title
            : data.documentId;
        const summaryText = data.sequence === 0
          ? "工作稿"
          : [typeof data.sequence === "number" ? `V${data.sequence}` : "",
             typeof input?.summary === "string" ? input.summary.trim() : ""]
              .filter(Boolean).join(" · ");
        return {
          ...result,
          details: {
            ...result.details,
            moonDelivery: {
              kind: "notes-page",
              version: 1,
              summary: summaryText ? `${title} · ${summaryText}` : title,
              payload: JSON.stringify({
                draftId: data.documentId,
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
  const operations = { ...application.operations };
  for (const name of ["tool_write_document", "tool_create_version"]) {
    const operation = operations[name];
    operations[name] = { ...operation, execute: withNotesDelivery(operation.execute) };
  }
  return agentTools.bind({ ...application, operations });
}
