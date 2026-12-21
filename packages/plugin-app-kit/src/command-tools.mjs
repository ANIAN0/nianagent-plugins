import Ajv from "ajv";
import { declareApplicationTools } from "./tool-bridge.mjs";
import { schema } from "./tools.mjs";

const validator = new Ajv({ strict: false, ownProperties: true });
const operation = schema.string("操作名。用本插件的 help 查看目录。", {
  minLength: 1,
  maxLength: 128,
});
const helpInput = schema.object({ operation });
const commandInput = schema.object(
  {
    operation,
    args: {
      type: "object",
      additionalProperties: true,
      description: "符合该操作 Schema 的参数对象，无参数时可省略。",
    },
  },
  ["operation"],
);

function result(text, data) {
  return {
    content: [{ type: "text", text }],
    ...(data ? { structuredContent: data } : { isError: true }),
  };
}

function argumentIssue({ instancePath, keyword, params, message }) {
  const path = ("args" + instancePath).slice(0, 160);
  if (keyword === "required")
    return (path + "/" + params.missingProperty).slice(0, 160) + " 为必填字段";
  if (keyword === "type") return path + " 的类型应为 " + params.type;
  if (keyword === "additionalProperties") {
    // Only echo short field identifiers, never arbitrary input or argument values.
    const field = params.additionalProperty;
    return path + " 包含未声明的字段" + (/^[a-zA-Z_][\w-]{0,63}$/.test(field) ? " " + field : "");
  }
  if (keyword === "enum") {
    const choices = params.allowedValues.map((value) => JSON.stringify(value)).join("、");
    return path + " 的值不在允许范围内" + (choices.length <= 160 ? "，可选值为 " + choices : "");
  }
  return path + " " + message;
}

// Plugins opt into grouping. Keep the original executors private to this closure.
export function createCommandTools(
  source,
  {
    id,
    label,
    summary,
    guide,
    scopes = {},
    splitRead = false,
    respectReadOnly = false,
    standalone = [],
    prefix = "",
    groups,
    includeStandaloneHelp = false,
  },
) {
  const direct = new Set(standalone);
  const grouped = source.piTools.filter((t) => !direct.has(t.sharedName));
  const first = grouped[0];
  const sameVisibility = (tool) => (tool.shareable === false) === (first.shareable === false);
  if (
    !first ||
    grouped.some(
      (t) => t.resource !== first.resource || !sameVisibility(t) || t.pi === false,
    )
  )
    throw new Error("同一命令组必须具有相同的资源和共享范围。");

  const help = prefix + "help";
  const commands = new Map();
  const routes = new Map();
  const assignments = new Map();
  for (const [entry, names] of Object.entries(groups ?? {})) {
    if (
      !/^[a-z][a-z0-9_-]{0,127}$/.test(entry) ||
      entry === help ||
      !Array.isArray(names) ||
      !names.length
    )
      throw new Error("命令入口名称或操作清单无效：" + entry);
    for (const name of names) {
      if (assignments.has(name)) throw new Error("命令重复分组：" + name);
      assignments.set(name, entry);
    }
  }
  for (const tool of grouped) {
    const name = tool.sharedName;
    if (!name || commands.has(name)) throw new Error("命令名缺失或重复。");
    const entry = groups
      ? assignments.get(name)
      : prefix + (splitRead && tool.effect === "read" ? "read" : "run");
    if (!entry) throw new Error("未指定命令入口：" + name);
    assignments.delete(name);
    // Match the JSON contract shipped in the manifest (omit undefined bounds).
    const input = JSON.parse(JSON.stringify(source.operations[tool.operation].input));
    if (input.type !== "object" || input.additionalProperties !== false)
      throw new Error("命令必须声明严格的对象参数：" + name);
    const command = { tool, name, entry, input };
    commands.set(name, command);
    if (!routes.has(entry)) routes.set(entry, []);
    routes.get(entry).push(command);
  }

  if (assignments.size) throw new Error("分组包含未知或独立操作：" + [...assignments]);
  const specs = [
    {
      name: help,
      shareable: first.shareable,
      inputSchema: helpInput,
      description: summary + "。查询工作流与操作目录，传 operation 读取参数、效果和调用入口。",
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
  ];
  for (const [entry, group] of routes) {
    const readOnly = group.every(({ tool }) => tool.effect === "read");
    if (groups && !readOnly && group.some(({ tool }) => tool.effect === "read"))
      throw new Error("显式命令组须区分读写：" + entry);
    const annotations = {
      readOnlyHint: readOnly,
      destructiveHint: group.some(
        ({ tool }) => tool.effect === "write" && tool.annotations?.destructiveHint !== false,
      ),
      idempotentHint: group.every(({ tool }) => tool.annotations?.idempotentHint === true),
      openWorldHint: group.some(({ tool }) => tool.annotations?.openWorldHint !== false),
    };
    specs.push({
      name: entry,
      shareable: first.shareable,
      inputSchema: commandInput,
      annotations,
      description:
        (scopes[entry] || summary) +
        (readOnly ? "。只读。" : "。可修改数据。") +
        "用同插件 " +
        help +
        " 查询操作名和参数。",
    });
  }

  const contract = declareApplicationTools(id, label, first.resource, specs, (s) => s.annotations);
  const entries = new Map(contract.piTools.map((tool) => [tool.sharedName, tool.operation]));
  for (const tool of source.piTools) {
    if (!direct.delete(tool.sharedName)) continue;
    if (Object.hasOwn(contract.operations, tool.operation))
      throw new Error("独立工具与命令入口重名。");
    contract.operations[tool.operation] = source.operations[tool.operation];
    contract.piTools.push({ ...tool });
    if (includeStandaloneHelp) {
      if (tool.pi === false || !sameVisibility(tool))
        throw new Error("帮助目录不可混合共享范围");
      commands.set(tool.sharedName, {
        tool,
        name: tool.sharedName,
        entry: tool.sharedName,
        input: source.operations[tool.operation].input,
        direct: true,
      });
    }
  }
  if (direct.size) throw new Error("独立工具不存在：" + [...direct].join(", "));

  // Settings use the same routes as help and execution. Never send this catalog in tools/list.
  for (const tool of contract.piTools) {
    if (tool.shareable === false) continue;
    const group = routes.get(tool.sharedName);
    if (group) {
      tool.commands = group.map(({ name, input, tool: original }) => ({
        name,
        description: original.description,
        effect: original.effect,
        inputSchema: input,
      }));
    }
    if (respectReadOnly && tool.effect === "write") tool.disabledWhenReadOnly = true;
  }

  function describe({ operation }) {
    if (operation === undefined) {
      const items = [...commands.values()].map(({ name, entry, tool, input, direct }) => ({
        ...(direct && { direct: true }),
        operation: name,
        entry,
        required: input.required ?? [],
        description: tool.description.split(/[。\n]/)[0].slice(0, 80),
      }));
      return result(
        [
          guide,
          "按目录选择同插件已启用的入口，传 operation 和 args，括号内为 args 的必填字段。参数不明时向 " +
            help +
            " 传 operation。",
          ...items.map(({ entry, operation, required, description, direct }) =>
            direct
              ? entry + "(" + required.join(", ") + ") [直接调用] — " + description
              : entry + " / " + operation + "(" + required.join(", ") + ") — " + description,
          ),
        ].join("\n"),
        { guide, items },
      );
    }
    const command = commands.get(operation);
    if (!command) return result("未知操作。调用 " + help + "({}) 查看目录。");
    const { tool, entry, input } = command;
    const data = {
      ...(command.direct && { direct: true }),
      entry,
      operation,
      description: tool.description,
      inputSchema: input,
      annotations: tool.annotations,
    };
    return result(JSON.stringify(data), data);
  }

  function bind(application) {
    const operations = { ...application.operations };
    const handlers = new Map();
    for (const { name, tool, direct } of commands.values()) {
      if (direct) continue;
      const handler = operations[tool.operation];
      if (!handler?.execute) throw new Error("缺少操作实现：" + name);
      handlers.set(name, handler);
      delete operations[tool.operation];
    }
    operations[entries.get(help)] = { execute: describe };
    for (const entry of routes.keys()) {
      operations[entries.get(entry)] = {
        async execute({ operation, args = {} }, context, signal) {
          const command = commands.get(operation);
          if (!command || command.direct || command.entry !== entry)
            return result("该入口不支持此操作。调用 " + help + "({}) 查看操作及对应入口。");
          signal?.throwIfAborted();
          const validate = validator.compile(command.input);
          if (!validate(args)) {
            return result(
              argumentIssue(validate.errors[0]) +
                "。请用 " +
                help +
                '({ operation: "' +
                operation +
                '" }) 核对参数。',
            );
          }
          return handlers.get(operation).execute(args, context, signal);
        },
      };
    }
    const bound = { ...application, operations };
    // The worker exports only the manifest operations, never the ungrouped registry.
    delete bound.tools;
    delete bound.sharedTools;
    return bound;
  }
  function describeTools(readOnly) {
    return contract.piTools.map((tool) => ({
      name: tool.sharedName,
      description: tool.description,
      effect: tool.effect,
      destructive: tool.annotations?.destructiveHint === true,
      enabled: tool.effect === "read" || !readOnly,
    }));
  }
  return {
    ...contract,
    bind,
    describeTools,
    _commandMeta: {
      source,
      options: {
        id,
        label,
        summary,
        guide,
        scopes,
        splitRead,
        respectReadOnly,
        standalone,
        prefix,
        groups,
        includeStandaloneHelp,
      },
    },
  };
}
