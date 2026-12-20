import { resultSchema } from "./tool-bridge.mjs";

export function declareNamedTools(resource, specs) {
  return {
    operations: Object.fromEntries(
      specs.map(({ name, inputSchema, annotations }) => [
        `tool_${name}`,
        {
          input: inputSchema,
          output: resultSchema,
          readOnly: annotations.readOnlyHint === true,
          toolOnly: true,
        },
      ]),
    ),
    piTools: specs.map(
      ({
        name,
        label,
        description,
        annotations,
        shareable,
        pi,
        sharedName,
        disabledWhenReadOnly,
        summaryCommands,
      }) => ({
        name,
        label,
        description,
        annotations,
        resource,
        shareable,
        pi,
        sharedName,
        ...(disabledWhenReadOnly && { disabledWhenReadOnly: true }),
        ...(summaryCommands && { summaryCommands }),
        effect: annotations.readOnlyHint === true ? "read" : "write",
        operation: `tool_${name}`,
      }),
    ),
  };
}

export const shutdownSession = {
  input: { type: "object", properties: {}, additionalProperties: false },
  output: { type: "object", properties: {}, additionalProperties: false },
  toolOnly: true,
};
