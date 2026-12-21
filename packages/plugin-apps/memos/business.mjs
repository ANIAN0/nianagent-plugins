import { declareOperationTools } from "@moon/plugin-app-kit/named-tools.mjs"
import { memosOperations } from "./contract.mjs"

export const business = declareOperationTools("service", [
  {
    name: "moon_ext__memos__status",
    sharedName: "status",
    target: "status",
    label: memosOperations.status.title,
    description: "Memos · 读取服务运行状态。",
    inputSchema: memosOperations.status.input,
    annotations: { readOnlyHint: true, destructiveHint: false },
    project: ({ value: { configured, hasCredentials, readOnly } }) => ({
      configured,
      hasCredentials,
      readOnly,
    }),
  },
  {
    name: "moon_ext__memos__test_connection",
    sharedName: "test_connection",
    target: "testConnection",
    label: memosOperations.testConnection.title,
    description: "Memos · 使用已配置凭据检查连接并刷新连通状态。",
    inputSchema: memosOperations.testConnection.input,
    annotations: { readOnlyHint: false, destructiveHint: false },
    timeoutMs: memosOperations.testConnection.timeoutMs ?? 135000,
  },
])
