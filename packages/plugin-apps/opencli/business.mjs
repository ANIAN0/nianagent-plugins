import { declareOperationTools } from "@moon/plugin-app-kit/named-tools.mjs"
import { openCliOperations } from "./contract.mjs"

export function serviceStatus({ value: { daemon, bridge, browserSupport, version, issue, installation } }) {
  return { daemon, bridge, browserSupport, version, issue, installation }
}

export const business = declareOperationTools("service", [
  {
    name: "moon_ext__opencli__status",
    sharedName: "status",
    target: "status",
    label: openCliOperations.status.title,
    description: "OpenCLI · 读取服务运行状态。",
    inputSchema: openCliOperations.status.input,
    annotations: { readOnlyHint: true, destructiveHint: false },
    project: serviceStatus,
  },
])
