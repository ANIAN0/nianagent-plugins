import { resultSchema } from "./tool-bridge.mjs";

export function declareNamedTools(resource, specs) {
  return {
    operations: Object.fromEntries(
      specs.map(({ name, inputSchema, annotations, timeoutMs }) => [
        `tool_${name}`,
        {
          input: inputSchema,
          ...(timeoutMs !== undefined && { timeoutMs }),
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

// Internal lifecycle operation, never published as a Pi or MCP tool.
export const shutdownTask = { ...shutdownSession, timeoutMs: 5000 };
