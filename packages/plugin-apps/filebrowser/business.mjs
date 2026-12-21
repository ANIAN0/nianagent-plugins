import { declareOperationTools } from "@moon/plugin-app-kit/named-tools.mjs"
import { filebrowserOperations } from "./contract.mjs"

export const business = declareOperationTools("service", [
  {
    name: "moon_ext__filebrowser__status",
    sharedName: "status",
    target: "status",
    label: filebrowserOperations.status.title,
    description: "FileBrowser · 读取服务运行状态。",
    inputSchema: filebrowserOperations.status.input,
    annotations: { readOnlyHint: true, destructiveHint: false },
    project: ({ value: { configured, hasCredentials, readOnly } }) => ({
      configured,
      hasCredentials,
      readOnly,
    }),
  },
  {
    name: "moon_ext__filebrowser__test_connection",
    sharedName: "test_connection",
    target: "testConnection",
    label: filebrowserOperations.testConnection.title,
    description: "FileBrowser · 使用已配置凭据检查连接并刷新连通状态。",
    inputSchema: filebrowserOperations.testConnection.input,
    annotations: { readOnlyHint: false, destructiveHint: false },
    timeoutMs: filebrowserOperations.testConnection.timeoutMs ?? 135000,
  },
])
