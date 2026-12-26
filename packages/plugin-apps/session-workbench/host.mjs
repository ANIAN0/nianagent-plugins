// @ts-check
import { redactSensitive } from "@moon/plugin-app-kit/redact.mjs"
import { sessionWorkbenchOperations } from "./contract.mjs"
import { createSessionObserver } from "./session-observer.mjs"
import { sessionTools } from "./tool-catalog.mjs"

export async function activate(host) {
  const supervisor = host.workbench(sessionWorkbenchOperations)
  let disposed = false
  const observer = createSessionObserver(supervisor, () => disposed)

  const syncModuleState = async (enabled, closing = false) => {
    try {
      const url = await supervisor.resolvedBaseUrl()
      await fetch(`${url}/api/sessions/module-state`, {
        method: "POST",
        redirect: "error",
        headers: {
          ...supervisor.requestHeaders?.(),
          "content-type": "application/json",
        },
        body: JSON.stringify({ enabled, closing }),
        signal: AbortSignal.timeout(1500),
      })
    } catch {
      // 工作台尚未启动或已关闭时忽略
    }
  }

  // 插件激活时主动把启用态同步到已在运行的共享工作台（避免直接打开页面或浮窗时仍报 module_disabled）
  await syncModuleState(true)

  host.scope.onDispose(async () => {
    disposed = true
    observer.stopAll()
    await syncModuleState(false, true)
    await supervisor.close()
  })

  const forwardHttp = async (
    path,
    method = "GET",
    bodyObj = undefined,
    signal = undefined
  ) => {
    if (!(await supervisor.isRunning())) {
      throw new Error("会话工作台服务未运行，请在插件详情页启动或重启。")
    }
    const response = await fetch(`${supervisor.baseUrl()}${path}`, {
      method,
      redirect: "error",
      headers: {
        ...supervisor.requestHeaders?.(),
        ...(method === "POST" ? { "content-type": "application/json" } : {}),
      },
      body: method === "POST" ? JSON.stringify(bodyObj ?? {}) : undefined,
      signal,
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(
        redactSensitive(
          body?.error || `工作台请求失败（HTTP ${response.status}）。`
        )
      )
    }
    return body
  }

  const sharedTools = sessionTools.map((spec) => ({
    ...spec,
    execute: async (input, context, signal) => {
      if (!(await supervisor.isRunning())) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "会话工作台服务未运行，请在插件详情页启动或重启。",
            },
          ],
        }
      }
      try {
        const response = await fetch(
          `${supervisor.baseUrl()}/api/sessions/tools/${encodeURIComponent(spec.name)}`,
          {
            method: "POST",
            redirect: "error",
            headers: {
              ...supervisor.requestHeaders?.(),
              "content-type": "application/json",
              ...(context?.source
                ? { "x-moon-source": String(context.source) }
                : {}),
              ...(context?.actorId
                ? { "x-moon-actor": String(context.actorId) }
                : {}),
            },
            body: JSON.stringify(input ?? {}),
            signal,
          }
        )
        const body = await response.json().catch(() => ({}))
        if (!response.ok) {
          const code = body?.code ? `[${body.code}] ` : ""
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: redactSensitive(
                  `${code}${body?.error || `会话工具调用失败（HTTP ${response.status}）。`}`
                ),
              },
            ],
          }
        }
        return body
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: redactSensitive(
                error instanceof Error ? error.message : String(error)
              ),
            },
          ],
        }
      }
    },
  }))

  const wrapLifecycleOp = (op) => ({
    ...op,
    execute: async (input, context, signal) => {
      const result = await op.execute(input, context, signal)
      if (!disposed && result?.value?.running !== false) {
        await syncModuleState(true)
      }
      return result
    },
  })

  return {
    sharedTools,
    observe: observer.observe,
    operations: {
      status: wrapLifecycleOp(supervisor.baseOperations.status),
      getConfig: {
        ...sessionWorkbenchOperations.getConfig,
        execute: async (_input, _context, signal) => ({
          value: await forwardHttp(
            "/api/sessions/config",
            "GET",
            undefined,
            signal
          ),
        }),
      },
      setOverlayCopyMode: {
        ...sessionWorkbenchOperations.setOverlayCopyMode,
        execute: async (input, _context, signal) => {
          const mode = input?.overlayCopyMode
          if (
            (mode !== "id" && mode !== "prompt") ||
            !Object.hasOwn(input, "overlayCopyMode") ||
            Object.keys(input).length !== 1
          ) {
            throw new TypeError("仅允许设置 overlayCopyMode 为 id 或 prompt。")
          }
          const result = await forwardHttp(
            "/api/sessions/config",
            "POST",
            { overlayCopyMode: mode },
            signal
          )
          if (result?.config?.overlayCopyMode !== mode) {
            throw new Error("浮窗复制模式未保存。")
          }
          return { value: { config: { overlayCopyMode: mode } } }
        },
      },
      saveConfig: {
        ...sessionWorkbenchOperations.saveConfig,
        execute: async (input, _context, signal) => ({
          value: await forwardHttp(
            "/api/sessions/config",
            "POST",
            input,
            signal
          ),
        }),
      },
      reindex: {
        ...sessionWorkbenchOperations.reindex,
        execute: async (_input, _context, signal) => ({
          value: await forwardHttp("/api/sessions/reindex", "POST", {}, signal),
        }),
      },
    },
    workbench: supervisor,
    status: supervisor.statusText,
    quiesce: async () => {
      observer.stopAll()
      await syncModuleState(false)
      return supervisor.quiesce()
    },
    resume: async () => {
      supervisor.resume()
      if (!disposed) await syncModuleState(true)
    },
    close: async () => {
      disposed = true
      observer.stopAll()
      await syncModuleState(false, true)
      return supervisor.close()
    },
  }
}
