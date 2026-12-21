import { formatToolResult } from "@moon/plugin-app-kit/tools.mjs";
import { business, serviceStatus } from "./business.mjs"
import { browserActions } from "./task-actions.mjs";
import { activate as activateApplication } from "./host.mjs";
import { toolResult } from "./tool-result.mjs";

export async function activate(host) {
  const application = await activateApplication(host);
  async function executeCommand(input, context, signal, external) {
    if (input.operation === "connect") {
      if (input.arguments !== undefined) throw new Error("connect 不能同时传 arguments。");
      const status = await application.operations.connect.execute({}, context, signal);
      return formatToolResult(serviceStatus(status), { maxChars: 1024 * 1024 });
    }
    if (input.operation !== undefined || !input.arguments)
      throw new Error("请传 arguments 或 operation=connect。");
    const result = await application.execute(input.arguments, external ? undefined : context, signal, external);
    if (external) return toolResult(result);
    return {
      ...toolResult(result),
      details: { source: result.profile, capturedAt: result.capturedAt },
    };
  }
  return business.bind({
    ...application,
    operations: {
      ...application.operations,
      ...browserActions(application),
      tool_opencli_help: {
        async execute({ topic }, _context, signal) {
          if (!topic)
            return {
              content: [
                {
                  type: "text",
                  text: [
                    "网站命令用 topic=list 查找，浏览器命令用 topic=browser，通用选项用 topic=cli。",
                    '查询后台状态用 status。连接或启动后台只传 operation=connect。执行原生命令只传 arguments 字符串数组。先用 ["站点", "命令", "--help"] 核对参数。',
                    "Moon 聊天自动注入 session。外部 MCP 调用 browser <command> --session <name>，同一任务复用名称，切换标签用 --tab。不要传 --profile。",
                  ].join("\n"),
                },
              ],
            };
          // Only fixed discovery argv may pass through this read-only entry.
          const argv = new Map([
            ["list", ["list"]],
            ["browser", ["browser", "--help"]],
            ["cli", ["--help"]],
          ]).get(topic);
          if (!argv) throw new Error("未知帮助主题。");
          return toolResult(await application.execute(argv, undefined, signal, true));
        },
      },
      tool_opencli: {
        execute: (input, context, signal) => executeCommand(input, context, signal, false),
      },
      tool_run: {
        execute: (input, context, signal) => executeCommand(input, context, signal, true),
      },
    },
  });
}
