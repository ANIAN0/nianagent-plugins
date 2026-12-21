import { declareOperationTools } from "@moon/plugin-app-kit/named-tools.mjs"
import { openCliOperations } from "./contract.mjs"

export const business = declareOperationTools("service", [
  {
    name: "moon_ext__opencli__status",
    sharedName: "status",
    target: "status",
    label: openCliOperations.status.title,
    description: "OpenCLI · 读取服务运行状态。",
    inputSchema: openCliOperations.status.input,
    annotations: { readOnlyHint: true, destructiveHint: false },
    project: ({ value: { daemon, bridge, browserSupport, version, issue, installation } }) => ({
      daemon,
      bridge,
      browserSupport,
      version,
      issue,
      installation,
    }),
  },
  {
    name: "moon_ext__opencli__connect",
    sharedName: "connect",
    target: "connect",
    label: openCliOperations.connect.title,
    description: "OpenCLI · 复用或启动本机官方后台，返回连接状态。",
    inputSchema: openCliOperations.connect.input,
    annotations: { readOnlyHint: false, destructiveHint: false },
    project: ({ value: { daemon, bridge, browserSupport, version, issue, installation } }) => ({
      daemon,
      bridge,
      browserSupport,
      version,
      issue,
      installation,
    }),
  },
])
