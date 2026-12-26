import { monitorOperations } from "../contract.mjs"

export function createPerformanceMonitorDomain({ host, isClosed }) {
  let active = false
  let lastFrontendPerf = null

  return {
    start() {
      active = true
      if (lastFrontendPerf) host.emit("frontend-perf", lastFrontendPerf)
      host.emit("sample", { generation: host.generation })
    },
    stop() {
      active = false
      lastFrontendPerf = null
      host.emit("sample-stop", null)
    },
    operations: {
      frontend: {
        ...monitorOperations.frontend,
        execute: async ({ fps, heap, resources }) => {
          if (isClosed()) throw new Error("浮窗已退出。")
          if (!active) return { value: false }
          lastFrontendPerf = { fps, heap, resources }
          host.emit("frontend-perf", lastFrontendPerf)
          return { value: true }
        },
      },
    },
  }
}
