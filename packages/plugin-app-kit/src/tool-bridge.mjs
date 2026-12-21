export const resultSchema = {
  type: "object",
  properties: {
    content: { type: "array", items: { type: "object" } },
    details: { type: "object" },
    structuredContent: { type: "object" },
    isError: { type: "boolean" },
  },
  required: ["content"],
  additionalProperties: false,
};

const operationName = (name) => `tool_${name}`;

export function declareApplicationTools(id, label, resource, specs, policy) {
  const operations = {};
  const piTools = specs.map((tool) => {
    const annotations = policy(tool);
    const operation = operationName(tool.name);
    operations[operation] = {
      input: tool.inputSchema,
      output: resultSchema,
      readOnly: annotations.readOnlyHint,
      toolOnly: true,
    };
    return {
      name: `moon_ext__${id}__${tool.name}`,
      label: `${label} · ${tool.name}`,
      operation,
      description: tool.description,
      resource,
      effect: annotations.readOnlyHint ? "read" : "write",
      ...(tool.pi === false && { pi: false }),
      shareable: tool.shareable ?? true,
      sharedName: tool.name,
      annotations,
    };
  });
  return { operations, piTools };
}

export function exposeApplicationTools(application) {
  return {
    ...application,
    operations: {
      ...application.operations,
      ...Object.fromEntries(
        (application.tools || application.sharedTools).map((tool) => [
          operationName(tool.name),
          { execute: tool.execute },
        ]),
      ),
    },
  };
}
