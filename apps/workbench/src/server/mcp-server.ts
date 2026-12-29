import "server-only"
import Ajv from "ajv"
import { randomBytes } from "node:crypto"
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { workbenchDataRoot } from "./core"
import {
  businessReadOnly,
  desktopOperation,
  executeBusinessOperation,
  executeBusinessTool,
} from "./business.mjs"
import { enabledModules, workbenchIsUpdating } from "./workbench-modules"
import { getWorkbenchRuntime, newTraceId } from "./runtime"
import { management } from "./skill-management/management.mjs"
import { getSkillsRuntime } from "./skills-runtime"
import { matchesWorkbenchToken } from "./workbench-auth"
import { workbenchPort } from "./workbench-port"
import { collectDeclaredTools } from "../../../../packages/plugin-app-kit/src/business-tools.mjs"
import {
  formatToolResult,
  formatToolError,
} from "../../../../packages/plugin-app-kit/src/tools.mjs"
import { redactSensitive } from "../../../../packages/plugin-app-kit/src/redact.mjs"
import { managementTools } from "@moon/workbench-shared/plugins/skill-workbench/tool-catalog.mjs"
import {
  executeNoteTool,
  noteTools,
} from "@moon/workbench-shared/plugins/notes-workbench/tool-catalog.mjs"

export const protocolVersions = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
]
type Data = Record<string, unknown>
const object = (value: unknown): value is Data =>
  !!value && typeof value === "object" && !Array.isArray(value)

function credential(value: string) {
  const token = value.trim()
  if (
    token.length < 24 ||
    /\s/.test(token) ||
    token === process.env.MOON_WORKBENCH_LINK_TOKEN?.trim()
  )
    throw new Error("工作台 MCP 凭据无效，请单独配置。")
  return token
}

export async function getWorkbenchMcpToken() {
  const configured = process.env.MOON_WORKBENCH_MCP_TOKEN
  if (configured !== undefined) return credential(configured)
  const file = join(workbenchDataRoot(), "workbench-mcp-token")
  try {
    return credential(await readFile(file, "utf8"))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  // Publish the complete credential without ever replacing a concurrent winner.
  await mkdir(workbenchDataRoot(), { recursive: true, mode: 0o700 })
  const temp = file + "." + randomBytes(12).toString("hex")
  await writeFile(temp, randomBytes(32).toString("base64url") + "\n", {
    flag: "wx",
    mode: 0o600,
  })
  try {
    await link(temp, file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
  } finally {
    await unlink(temp)
  }
  return credential(await readFile(file, "utf8"))
}

export async function authenticateMcpRequest(request: Request) {
  const expected = await getWorkbenchMcpToken()
  const auth = request.headers.get("authorization")
  const token =
    auth === null
      ? request.headers.get("x-moon-mcp-token")
      : /^Bearer (\S+)$/i.exec(auth)?.[1]
  return matchesWorkbenchToken(token, expected)
}

const service = {
  isRunning: async () => true,
  baseUrl: () => "http://127.0.0.1:" + workbenchPort(),
  requestHeaders: (): Record<string, string> => ({ origin: service.baseUrl() }),
}
type Spec = {
  name: string
  description: string
  target?: string
  annotations: { readOnlyHint: boolean }
  inputSchema: Data
  timeoutMs?: number
  maxChars?: number
  respectReadOnly: boolean
  project?: (value: unknown) => unknown
  execute?: (
    client: typeof service,
    args: Data,
    signal: AbortSignal,
    context: Data
  ) => Promise<unknown>
}
const modules = {
  "project-manager": () =>
    import("../../../../packages/plugin-apps/project-manager/agent-tools.mjs"),
  board: () => import("../../../../packages/plugin-apps/board/agent-tools.mjs"),
  "git-repos": () =>
    import("../../../../packages/plugin-apps/git-repos/agent-tools.mjs"),
  "skill-workbench": () =>
    import("../../../../packages/plugin-apps/skill-workbench/agent-tools.mjs"),
  "notes-workbench": () =>
    import("../../../../packages/plugin-apps/notes-workbench/agent-tools.mjs"),
  "image-workbench": () =>
    import("../../../../packages/plugin-apps/image-workbench/agent-tools.mjs"),
  "creator-workbench": () =>
    import(
      "../../../../packages/plugin-apps/creator-workbench/agent-tools.mjs"
    ),
}
type Plugin = keyof typeof modules
const declarations = new Map<Plugin, Spec[]>()
const ajv = new Ajv({ ownProperties: true, strict: false })
const prefix = (id: Plugin) => "workbench__" + id.replaceAll("-", "_") + "__"
const nameFor = (id: Plugin, spec: Spec) =>
  prefix(id) + spec.name.replace(/[^A-Za-z0-9_]/g, "_")

async function toolsFor(id: Plugin) {
  const existing = declarations.get(id)
  if (existing) return existing
  try {
    const specs: Spec[] = collectDeclaredTools(await modules[id]())
    if (!specs.length) throw new Error("空工具声明")
    const names = new Set<string>()
    for (const spec of specs) {
      const name = nameFor(id, spec)
      if (names.has(name) || (!spec.execute && !spec.target))
        throw new Error("重复或无效的工具 " + name)
      names.add(name)
      ajv.compile(spec.inputSchema)
    }
    declarations.set(id, specs)
    return specs
  } catch (error) {
    console.error("[workbench-mcp]", id, redactSensitive(String(error)))
    throw new Error("加载工作台工具失败 " + id)
  }
}

// Re-evaluate availability on both discovery and execution. Never cache policy.
async function catalog(requested?: string) {
  const entries = new Map<string, { id: Plugin; spec: Spec }>()
  for (const ownerModule of await enabledModules()) {
    if (!Object.hasOwn(modules, ownerModule.plugin)) continue
    const id = ownerModule.plugin as Plugin
    if (requested && !requested.startsWith(prefix(id))) continue
    if (await workbenchIsUpdating(ownerModule.id)) {
      if (requested) throw new Error("工作台正在更新 " + id)
      continue
    }
    const specs = await toolsFor(id)
    const readOnly =
      specs.some((s) => s.respectReadOnly) && (await businessReadOnly(id))
    for (const spec of specs) {
      if (
        desktopOperation(id, spec.target) ||
        (readOnly && !spec.annotations.readOnlyHint)
      )
        continue
      const name = nameFor(id, spec)
      if (entries.has(name)) throw new Error("重复的工具名 " + name)
      entries.set(name, { id, spec })
    }
  }
  return entries
}

const skills = new Map<string, string>()
for (const { name, operation } of managementTools) {
  if (typeof name !== "string" || typeof operation !== "string")
    throw new Error("无效的技能管理工具声明。")
  skills.set(name, operation)
}

async function execute(
  id: Plugin,
  spec: Spec,
  args: Data,
  signal: AbortSignal
) {
  signal.throwIfAborted()
  const context = {
    source: "mcp",
    actorId: "workbench-mcp",
    traceId: newTraceId(),
  }
  const wrap = (value: unknown) =>
    formatToolResult(spec.project ? spec.project(value) : value, {
      maxChars: spec.maxChars ?? 1024 * 1024,
    })
  if (spec.execute) return spec.execute(service, args, signal, context)
  const target = spec.target!
  const command = target.startsWith("tool_")
  if (id === "notes-workbench") {
    const { v2 } = await getWorkbenchRuntime()
    if (command) {
      const entry = noteTools.find(
        (item: { spec: { name: string } }) => item.spec.name === spec.name
      )
      if (!entry) throw new Error("未找到笔记工具。")
      return wrap(
        await executeNoteTool(entry, args, context, signal, v2.operations)
      )
    }
    return wrap(await v2.operations[target].execute(args, context, signal))
  }
  if (id === "skill-workbench") {
    if (!command) return wrap(await management.execute(target, args, signal))
    const op = skills.get(spec.name)
    if (op) return wrap((await management.execute(op, args, signal)).value)
    const tool = (await getSkillsRuntime()).toolsByName.get(spec.name)
    if (!tool || tool.shareable === false) throw new Error("未找到技能工具。")
    return tool.execute(args, context, signal)
  }
  if (id === "creator-workbench") {
    const { creatorTools } = await import(
      "../../../../packages/plugin-apps/creator-workbench/host.mjs"
    )
    const tool = creatorTools(service).find(
      (t: { name: string }) => t.name === spec.name
    )
    if (!tool) throw new Error("未找到创作工具。")
    return tool.execute(args, context, signal)
  }
  if (command) return executeBusinessTool(id, spec.name, args, signal)
  return wrap(
    await executeBusinessOperation(
      id,
      target,
      args,
      signal,
      spec.respectReadOnly && !spec.annotations.readOnlyHint
    )
  )
}

function resultOf(value: unknown) {
  if (
    !object(value) ||
    !Array.isArray(value.content) ||
    !value.content.every(
      (block) =>
        object(block) &&
        ((block.type === "text" && typeof block.text === "string") ||
          (block.type === "image" &&
            typeof block.mimeType === "string" &&
            block.mimeType.startsWith("image/") &&
            typeof block.data === "string"))
    ) ||
    (value.structuredContent !== undefined &&
      !object(value.structuredContent)) ||
    (value.isError !== undefined && typeof value.isError !== "boolean")
  )
    return formatToolResult(value)
  return {
    content: value.content.map((block) =>
      block.type === "text"
        ? { type: "text", text: redactSensitive(block.text) }
        : { type: "image", data: block.data, mimeType: block.mimeType }
    ),
    ...(value.structuredContent && {
      structuredContent: JSON.parse(
        redactSensitive(JSON.stringify(value.structuredContent))
      ),
    }),
    ...(value.isError !== undefined && { isError: value.isError }),
  }
}

export function failure(
  code: number,
  message: string,
  status = 400,
  id: string | number | null = null
) {
  return { status, payload: { jsonrpc: "2.0", id, error: { code, message } } }
}

export async function handleWorkbenchMcpRequest(
  body: unknown,
  signal: AbortSignal
): Promise<{ status: number; payload?: unknown }> {
  if (
    !object(body) ||
    body.jsonrpc !== "2.0" ||
    typeof body.method !== "string" ||
    !body.method ||
    (body.params !== undefined && !object(body.params))
  )
    return failure(-32600, "Invalid request")
  const { id, method, params = {} } = body
  if (!Object.hasOwn(body, "id") && method.startsWith("notifications/"))
    return { status: 202 }
  if (
    typeof id !== "string" &&
    !(typeof id === "number" && Number.isSafeInteger(id))
  )
    return failure(-32600, "Invalid request id")
  const ok = (result: unknown) => ({
    status: 200,
    payload: { jsonrpc: "2.0", id, result },
  })
  const invalid = (message: string) => failure(-32602, message, 200, id)
  switch (method) {
    case "initialize": {
      const version = params.protocolVersion
      if (
        typeof version !== "string" ||
        !version ||
        !object(params.capabilities) ||
        !object(params.clientInfo) ||
        typeof params.clientInfo.name !== "string" ||
        typeof params.clientInfo.version !== "string"
      )
        return invalid("Invalid initialization parameters")
      return ok({
        protocolVersion: protocolVersions.includes(version)
          ? version
          : protocolVersions[0],
        serverInfo: { name: "moon-workbench", version: "0.3.2" },
        capabilities: { tools: { listChanged: false } },
      })
    }
    case "ping":
      return ok({})
    case "tools/list": {
      try {
        const tools = Array.from(await catalog(), ([name, { id, spec }]) => ({
          name,
          description: "[" + id + "] " + spec.description,
          inputSchema: spec.inputSchema,
          annotations: spec.annotations,
        }))
        return ok({ tools })
      } catch {
        return failure(
          -32603,
          "工作台工具目录不可用，请检查模块配置和服务日志。",
          200,
          id
        )
      }
    }
    case "tools/call": {
      const { name, arguments: args = {} } = params
      if (typeof name !== "string" || !name || !object(args))
        return invalid("Invalid tool name or arguments")
      try {
        const entry = (await catalog(name)).get(name)
        if (!entry) return invalid("工具不存在或当前不可用。")
        const { spec } = entry
        if (!ajv.validate(spec.inputSchema, args))
          return invalid("参数不符合工具声明。")
        const active = AbortSignal.any([
          signal,
          AbortSignal.timeout(spec.timeoutMs ?? 120000),
        ])
        return ok(resultOf(await execute(entry.id, spec, args, active)))
      } catch (error) {
        return ok(formatToolError(error))
      }
    }
    default:
      return failure(-32601, "Method not found", 200, id)
  }
}
