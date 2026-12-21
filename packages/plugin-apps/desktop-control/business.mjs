import { businessTools } from "@moon/plugin-app-kit/business-tools.mjs"
import { desktopControlOperations } from "./contract.mjs"

export const business = businessTools({
  id: "desktop-control",
  label: "桌面控制",
  operations: desktopControlOperations,
  respectReadOnly: true,
  guide: {
    read: "查看桌面控制服务和窗口探测结果。",
    run: "导出跟踪记录前核对目标会话。",
  },
  groups: {
    diagnostics: [
      "read",
      "服务状态与窗口探测",
      {
        status: "status",
        probe_windows: "probe-windows",
      },
    ],
    traces: [
      "write",
      "导出本机桌面操作跟踪报告",
      {
        export_trace: {
          target: "export-trace",
          description: "仅导出当前身份的活动桌面会话，返回本机报告路径。",
          input: { type: "object", properties: {}, additionalProperties: false },
        },
      },
    ],
    cleanup: [
      "write",
      "清理过期桌面控制会话",
      {
        gc_sessions: "gc-sessions",
      },
    ],
  },
})
