// @ts-check
// Moon 管理工作台进程，并转发项目与工具调用。
import { redactSensitive } from "@moon/plugin-app-kit/redact.mjs"
import { skillWorkbenchOperations } from "@moon/workbench-shared/plugins/skill-workbench/contract.mjs"
import { skillCapabilityOperations } from "@moon/workbench-shared/plugins/skill-workbench/resource-contract.mjs"
import {
  skillTools,
  managementTools,
} from "@moon/workbench-shared/plugins/skill-workbench/tool-catalog.mjs"

export async function activate(host) {
  const supervisor = host.workbench(skillWorkbenchOperations)
  host.scope.onDispose(() => supervisor.close())

  const sharedTools = skillTools.map((spec) => ({
    ...spec,
    execute: async (input, context, signal) => {
      if (!(await supervisor.isRunning())) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Skill 工作台服务未运行，请在插件详情页启动或重启。",
            },
          ],
        }
      }
      try {
        const response = await fetch(
          `${supervisor.baseUrl()}/api/skills/tools/${encodeURIComponent(spec.name)}`,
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
        if (!response.ok && body.code === "REVISION_CONFLICT") {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify({ code: body.code, error: body.error }),
              },
            ],
          }
        }
        if (!response.ok) {
          throw new Error(
            body?.error || `Skill 工具调用失败（HTTP ${response.status}）。`
          )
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

  const operations = { status: supervisor.baseOperations.status }
  async function invokeManagement(name, input, context, signal) {
    if (!(await supervisor.isRunning()))
      throw new Error("Skill 工作台未就绪，请重新连接或重启工作台。")
    const response = await fetch(
      supervisor.baseUrl() + "/api/skill-management/" + name,
      {
        method: "POST",
        redirect: "error",
        headers: {
          ...supervisor.requestHeaders?.(),
          "content-type": "application/json",
          ...(context?.traceId ? { "x-moon-trace": context.traceId } : {}),
        },
        body: JSON.stringify(input),
        signal,
      }
    )
    const result = await response.json().catch(() => null)
    if (!response.ok || !result || !Object.hasOwn(result, "value"))
      throw new Error(
        redactSensitive(
          result?.error || "工作台请求失败（HTTP " + response.status + "）。"
        )
      )
    return result
  }

  for (const [name, definition] of Object.entries(skillWorkbenchOperations)) {
    if (Object.hasOwn(operations, name)) continue
    operations[name] = {
      ...definition,
      execute: (input, context, signal) =>
        invokeManagement(name, input, context, signal),
    }
  }

  const withAbsoluteUrl = (entry) => {
    if (
      entry &&
      typeof entry === "object" &&
      typeof entry.url === "string" &&
      entry.url.startsWith("/")
    ) {
      return { ...entry, url: supervisor.baseUrl() + entry.url }
    }
    return entry
  }

  operations.skillInspect = {
    ...skillCapabilityOperations.skillInspect,
    async execute(input, context, signal) {
      const result = await invokeManagement("skillInspect", input, context, signal)
      return result.value
    },
  }

  operations.openSkillPage = {
    ...skillCapabilityOperations.openSkillPage,
    async execute(input, context, signal) {
      const result = await invokeManagement("openSkillPage", input, context, signal)
      const value = result.value
      return {
        ...value,
        url: supervisor.baseUrl() + value.path,
      }
    },
  }

  operations.resourceResolve = {
    ...skillCapabilityOperations.resourceResolve,
    async execute(input, context, signal) {
      if (!(await supervisor.isRunning())) {
        return {
          status: "offline",
          ref: input.ref,
          purpose: input.purpose,
          message: "Skill 工作台服务未运行，请在插件详情页启动或重启。",
        }
      }
      try {
        const result = await invokeManagement(
          "resourceResolve",
          input,
          context,
          signal
        )
        return withAbsoluteUrl(result.value)
      } catch (error) {
        if (signal?.aborted) throw error
        return {
          status: "offline",
          ref: input.ref,
          purpose: input.purpose,
          message: redactSensitive(
            error instanceof Error ? error.message : String(error)
          ),
        }
      }
    },
  }

  operations.resourceResolveMany = {
    ...skillCapabilityOperations.resourceResolveMany,
    async execute(input, context, signal) {
      const refs = Array.isArray(input?.refs) ? input.refs : []
      if (!(await supervisor.isRunning())) {
        return {
          items: refs.map((ref) => ({
            status: "offline",
            ref,
            purpose: input.purpose,
            message: "Skill 工作台服务未运行，请在插件详情页启动或重启。",
          })),
        }
      }
      try {
        const result = await invokeManagement(
          "resourceResolveMany",
          input,
          context,
          signal
        )
        const items = Array.isArray(result.value?.items)
          ? result.value.items.map(withAbsoluteUrl)
          : []
        return { items }
      } catch (error) {
        if (signal?.aborted) throw error
        const message = redactSensitive(
          error instanceof Error ? error.message : String(error)
        )
        return {
          items: refs.map((ref) => ({
            status: "offline",
            ref,
            purpose: input.purpose,
            message,
          })),
        }
      }
    },
  }
  for (const spec of managementTools) {
    sharedTools.push({
      ...spec,
      execute: async (input, context, signal) => {
        try {
          const result = await operations[spec.operation].execute(
            input,
            context,
            signal
          )
          return {
            content: [{ type: "text", text: JSON.stringify(result.value) }],
          }
        } catch (error) {
          return {
            isError: true,
            content: [{ type: "text", text: redactSensitive(String(error)) }],
          }
        }
      },
    })
  }
  return {
    operations,
    sharedTools,
    workbench: supervisor,
    status: supervisor.statusText,
    quiesce: supervisor.quiesce,
    resume: supervisor.resume,
    close: supervisor.close,
  }
}
