import { redactSensitive } from "@moon/plugin-app-kit/redact.mjs"
import { operations } from "./contract.mjs"
import { specs } from "./agent-tools.mjs"

export async function activate(host) {
  const service = host.workbench(operations)
  host.scope.onDispose(() => service.close())
  return {
    sharedTools: specs.map((spec) => ({
      ...spec,
      async execute(input, _context, signal) {
        try {
          signal?.throwIfAborted()
          if (!(await service.isRunning()))
            throw new Error("创作工作台未就绪，请检查共享工作台。")
          const writing = spec.name === "export"
          if (writing) {
            const probe = await fetch(
              service.baseUrl() + "/api/creator/capabilities",
              { headers: service.requestHeaders(), redirect: "error", signal }
            )
            await probe.body?.cancel()
            if (!probe.ok || probe.headers.get("x-creator-api") !== "1")
              throw new Error(
                "导出未开始，请配套更新并启用共享工作台和创作插件。"
              )
          }
          const response = await fetch(
            service.baseUrl() + "/api/creator/" + (writing ? "export" : "read"),
            {
              method: "POST",
              redirect: "error",
              headers: {
                ...service.requestHeaders(),
                "content-type": "application/json",
              },
              body: JSON.stringify(
                writing ? input : { operation: spec.name, args: input }
              ),
              signal,
            }
          )
          if (
            response.status === 404 &&
            !response.headers.get("content-type")?.includes("application/json")
          )
            throw new Error(
              "缺少创作 API，请配套更新并启用共享工作台和创作插件。"
            )
          if (response.headers.get("x-creator-api") !== "1" && response.ok)
            throw new Error(
              "创作接口版本不匹配，请配套更新共享工作台和创作插件。"
            )
          const data = await response.json()
          if (!response.ok)
            throw new Error(data?.error || "创作工作台请求失败。")
          return { content: [{ type: "text", text: JSON.stringify(data) }] }
        } catch (error) {
          signal?.throwIfAborted()
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: redactSensitive(error.message || "创作工具调用失败。"),
              },
            ],
          }
        }
      },
    })),
    operations: {
      status: service.baseOperations.status,
      chooseDirectory: {
        ...operations.chooseDirectory,
        async execute(_input, _context, signal) {
          const path = await host.workspaces.pickDirectory(signal)
          return { value: { cancelled: !path, path: path || "" } }
        },
      },
    },
    workbench: service,
    status: service.statusText,
    quiesce: service.quiesce,
    resume: service.resume,
    close: service.close,
  }
}
