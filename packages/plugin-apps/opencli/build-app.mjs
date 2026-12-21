import { business } from "./business.mjs"
import { taskOperations } from "./task-contract.mjs";
import {
  declareNamedTools,
  shutdownSession,
  shutdownTask,
} from "@moon/plugin-app-kit/named-tools.mjs";
import { openCliOperations } from "./contract.mjs";
import { openCliArguments } from "./tool-result.mjs";

const executionInput = {
  type: "object",
  properties: {
    ...openCliArguments.properties,
    operation: { type: "string", enum: ["connect"], description: "复用或启动官方后台，返回连接状态。与 arguments 互斥。" },
  },
  additionalProperties: false,
};

const tools = declareNamedTools("browser", [
  {
    name: "opencli_help",
    timeoutMs: 180000,
    sharedName: "help",
    shareable: true,
    label: "OpenCLI 使用指南",
    description:
      "发现 OpenCLI 网站命令和浏览器自动化用法。无参数查看指南，topic 选 list、browser 或 cli 获取原生帮助。",
    inputSchema: {
      type: "object",
      properties: { topic: { type: "string", enum: ["list", "browser", "cli"] } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "opencli",
    shareable: false,
    timeoutMs: 180000,
    label: "OpenCLI",
    description:
      "调用官方OpenCLI网站命令与浏览器操作，可读取、下载、点击、填表、执行脚本或关闭页面，具有写入影响。用 opencli_help 发现命令，用具体命令 --help 读取参数。Moon为内部聊天注入原生session与已配置profile；浏览器参数为browser <command>，保留--tab。传 arguments 执行命令，或只传 operation=connect 连接或启动后台。",
    inputSchema: {
      ...executionInput,
      properties: {
        ...executionInput.properties,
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
    timeoutMs: 180000,
    summaryCommands: [
      "browser",
      "list",
      "doctor",
      "skills",
      "plugin",
      "adapter",
      ...[
        "state",
        "open",
        "click",
        "type",
        "fill",
        "scroll",
        "screenshot",
        "eval",
        "extract",
        "snapshot",
        "tab",
        "close",
        "wait",
        "press",
        "hover",
        "back",
        "forward",
        "reload",
        "upload",
        "download",
        "get",
        "find",
        "bind",
        "unbind",
        "chrome",
      ].map((name) => "browser " + name),
    ],
    pi: false,
    shareable: true,
    description:
      "运行官方 OpenCLI 原生 argv。可读取、下载，也可点击、填表、执行脚本、打开或关闭网站页面，具有写入影响；客户端自行审批。浏览器命令使用 browser <command> --session <name>，保留原生 --tab；先用同插件 help 发现命令，用具体命令 --help 核对参数。外部调用自行选择原生 session，Moon 不注入、不创建业务上下文、不在断连或停用时关闭外部页面。profile 沿用插件配置。传 arguments 执行命令，或只传 operation=connect 连接或启动后台。",
    inputSchema: executionInput,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  },
]);

export const entry = "app-entry.mjs";
export const operations = {
  ...openCliOperations,
  ...tools.operations,
  ...taskOperations,
  endChatSession: shutdownSession,
  endTask: shutdownTask,
  ...business.operations,
};
export const piTools = [...tools.piTools, ...business.piTools];
