import { declareOperationTools } from "@moon/plugin-app-kit/named-tools.mjs"
import { boardOperations } from "./contract.mjs"

export const business = declareOperationTools("service", [
  {
    name: "moon_ext__board__status",
    sharedName: "status",
    target: "status",
    label: boardOperations.status.title,
    description: "看板 · 读取默认频道、任务数量与看板状态。",
    inputSchema: boardOperations.status.input,
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
])
