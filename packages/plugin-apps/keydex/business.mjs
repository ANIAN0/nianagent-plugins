import { declareOperationTools } from "@moon/plugin-app-kit/named-tools.mjs"
import { keydexOperations } from "./contract.mjs"

export const business = declareOperationTools("service", [
  {
    name: "moon_ext__keydex__test_connection",
    sharedName: "test_connection",
    target: "testConnection",
    label: keydexOperations.testConnection.title,
    description: "Keydex · 使用已配置凭据检查连接并刷新连通状态。",
    inputSchema: keydexOperations.testConnection.input,
    annotations: { readOnlyHint: false, destructiveHint: false },
    timeoutMs: keydexOperations.testConnection.timeoutMs ?? 135000,
  },
])
