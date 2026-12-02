import { declareNamedTools } from "@moon/plugin-app-kit/named-tools.mjs";
import { openCliOperations } from "./contract.mjs";
import { openCliArguments } from "./tool-result.mjs";

const tools = declareNamedTools("browser", [
  {
    name: "opencli",
    label: "OpenCLI",
    description:
      "调用官方OpenCLI网站命令与浏览器操作，可读取、下载、点击、填表、执行脚本或关闭页面，具有写入影响。用list发现命令，用具体命令--help读取参数。Moon为内部聊天注入原生session与已配置profile；浏览器参数为browser <command>，保留--tab。安装和后台管理从插件详情操作。",
    inputSchema: {
      ...openCliArguments,
      properties: {
        arguments: {
          ...openCliArguments.properties.arguments,
          description:
            "Moon内部简写argv，例如browser state、browser open https://example.com、browser screenshot；Moon自动注入当前聊天的原生session，不传--session或--profile。",
        },
      },
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: "run",
    pi: false,
    shareable: true,
    description:
      "运行官方 OpenCLI 原生 argv。可读取、下载，也可点击、填表、执行脚本、打开或关闭网站页面，具有写入影响；客户端自行审批。浏览器命令使用 browser <command> --session <name>，保留原生 --tab；用具体命令 --help 核对参数。外部调用自行选择原生 session，Moon 不注入、不创建业务上下文、不在断连或停用时关闭外部页面。profile 沿用插件配置。全局安装、后台和连接管理在 Moon 插件详情。",
    inputSchema: openCliArguments,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  },
]);

export const entry = "app-entry.mjs";
export const operations = { ...openCliOperations, ...tools.operations };
export const piTools = tools.piTools;
