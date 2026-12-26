import { declareNamedTools } from "@moon/plugin-app-kit/named-tools.mjs";
import { fileOperations } from "./contract.mjs";
import { fileCapabilityOperations } from "./resource-contract.mjs";

const path = {
  type: "object",
  properties: {
    path: { type: "string", minLength: 1, description: "当前会话相对路径或明确文件绝对路径" },
  },
  required: ["path"],
  additionalProperties: false,
};
const tools = declareNamedTools("file", [
  {
    name: "open_file",
    shareable: false,
    label: "打开文件",
    description:
      "仅预览用 open_file，交付成果用 send_file_link。请求发起客户端在仍查看当前会话时打开当前文件预览。返回请求事实，不代表客户端实际打开；不覆盖展开或重播历史。",
    inputSchema: path,
    annotations: { readOnlyHint: true },
  },
  {
    name: "send_file_link",
    shareable: false,
    label: "交付文件链接",
    description:
      "明确将文件交付给用户，在本轮末尾的文件清单展示。查看、引用或下载时读取当前文件，不保存整文件历史快照。",
    inputSchema: path,
    annotations: { readOnlyHint: true },
  },
]);
const strict = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const captureTarget = {
  input: strict({ sessionId: { type: "string" } }),
  output: strict({
    value: {
      anyOf: [
        strict({ token: { type: "string" }, generation: { type: "integer", minimum: 1 } }),
        { type: "null" },
      ],
    },
  }),
  readOnly: true,
  toolOnly: true,
};

export const entry = "app-entry.mjs";
export const operations = {
  ...fileOperations,
  ...fileCapabilityOperations,
  ...tools.operations,
  captureTarget,
};
export const piTools = tools.piTools;
