import { formatToolResult } from "./tools.mjs";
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

// Only explicitly mapped operations get a tool. Keep the original API and result intact.
export function declareOperationTools(resource, specs) {
  const contract = declareNamedTools(resource, specs);
  return {
    ...contract,
    bind(application, handlers = application.operations) {
      const operations = { ...application.operations };
      for (const [index, { target, project }] of specs.entries()) {
        const handler = handlers[target];
        if (typeof handler?.execute !== "function") throw new Error("工具操作不存在：" + target);
        operations[contract.piTools[index].operation] = {
          async execute(input, context, signal) {
            const value = await handler.execute(input, context, signal);
            return formatToolResult(project ? project(value) : value, { maxChars: 1024 * 1024 });
          },
        };
      }
      return { ...application, operations };
    },
    _operationMeta: { resource, specs },
  };
}
