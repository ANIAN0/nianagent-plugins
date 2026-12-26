import Ajv from "ajv"
import { join } from "node:path"
import { watchFile } from "node:fs"
import { mkdir } from "node:fs/promises"
import { createPluginStorage } from "@moon/workbench-shared/plugin-storage.mjs"
import { createProjectRegistry } from "@moon/workbench-shared/project-registry.mjs"
import { readWorkspaceDocument } from "@moon/workbench-shared/workspace-document.mjs"
import { getSharedCore, runtimeFile, workbenchDataRoot } from "./core"
import {
  activePluginConfig,
  businessSettings,
  connectionConfig,
  developmentEndpoint,
  workbenchIsUpdating,
} from "./workbench-modules"
import { createTasks, execGit } from "./git-tasks.mjs"

// Both the desktop tool adapters and the HTTP API use the same domain code.
const loaders = new Map([
  ["board", () => import("./board.mjs")],
  [
    "git-repos",
    () => import("./git-repos.mjs"),
  ],
  [
    "project-manager",
    () => import("../../../../packages/plugin-apps/project-manager/host.mjs"),
  ],
])
const ajv = new Ajv({ ownProperties: true, strict: false })
const instances = (globalThis.__moonBusinessInstances ??= new Map())
const problem = (message, status) =>
  Object.assign(new Error(message), { status })

async function activate(id, settings) {
  const { directory, configuration } = settings
  const projectDataRoot = getSharedCore().projectDataRoot ?? workbenchDataRoot()
  await mkdir(directory, { recursive: true })
  const { storage } = createPluginStorage(directory)
  const projects = createProjectRegistry(projectDataRoot, {
    list: async () =>
      (await readWorkspaceDocument(
        join(projectDataRoot, "workspaces.json")
      )) ?? { items: [] },
  })
  const domain = await loaders.get(id)()
  let closed = false
  const application = await domain.activate({
    directory,
    settings,
    configuration,
    storage,
    projects,
    scope: {
      guard() {
        if (closed) throw problem("应用已停止。", 409)
      },
    },
    processes: { exec: execGit },
    tasks: createTasks(id),
    async dispatch(method, target, signal) {
      if (method !== "pluginCall" || target.id !== "skill-workbench")
        throw problem("不支持的跨应用操作。", 403)
      const input = JSON.parse(target.payload)
      if (await workbenchIsUpdating(target.id)) throw problem("工作台正在更新。", 503)
      await businessSettings(target.id)
      const { management } = await import("./skill-management/management.mjs")
      const result = await management.execute(target.operation, input, signal)
      return { payload: JSON.stringify(result) }
    },
  })
  return {
    operations: application.operations,
    sharedTools: new Map((application.sharedTools ?? []).map(tool => [tool.name, tool])),
    readOnly: Boolean(configuration?.readOnly),
    storage,
    close() {
      closed = true
      return application.close?.()
    },
  }
}

// Serialize activation and disposal per application, including configuration
// changes that arrive while an old instance is still starting.
const pending = (globalThis.__moonBusinessPending ??= new Map())
async function resolveSettings(id) {
  const settings = await businessSettings(id)
  const domain = await loaders.get(id)()
  return domain.resolveSettings ? domain.resolveSettings(settings) : settings
}

export async function businessReadOnly(id) {
  return Boolean((await resolveSettings(id)).configuration?.readOnly)
}

function instance(id, refreshOnly = false) {
  const next = (pending.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const old = instances.get(id)
    if (!old && refreshOnly) return
    let settings
    try {
      settings = await resolveSettings(id)
    } catch (error) {
      instances.delete(id)
      await old?.app.close()
      throw error
    }
    const key = JSON.stringify({ ...settings, revision: undefined })
    if (old?.key === key) {
      old.settings.revision = settings.revision
      return old.app
    }
    instances.delete(id)
    await old?.app.close()
    if (refreshOnly) return
    const app = await activate(id, settings)
    instances.set(id, { key, app, settings })
    return app
  })
  pending.set(id, next)
  return next.finally(() => {
    if (pending.get(id) === next) pending.delete(id)
  })
}

if (!globalThis.__moonBusinessWatching) {
  globalThis.__moonBusinessWatching = true
  for (const file of [connectionConfig(), developmentEndpoint(), runtimeFile()]) {
    if (!file) continue
    watchFile(file, { interval: 250, persistent: false }, () => {
      for (const id of new Set([...instances.keys(), ...pending.keys()])) {
        void instance(id, true).catch((error) => {
          if (error.status !== 404) console.error("工作台应用释放失败", id, error)
        })
      }
    })
  }
}

export async function executeBusinessOperation(id, operation, input, signal, writing = false) {
  if (desktopOperation(id, operation) ||
    (id === "project-manager" && operation === "previewChange" &&
      String(input?.change?.kind).startsWith("mcp.")))
    throw problem("此操作需要连接 Moon 桌面端。", 424)
  if (await workbenchIsUpdating(id)) throw problem("工作台正在更新。", 503)
  const { operations, storage, readOnly } = await instance(id)
  if (writing && readOnly) throw problem("应用处于只读模式。", 403)
  const spec = Object.hasOwn(operations, operation) && operations[operation]
  if (!spec || spec.toolOnly) throw problem("未知的应用操作。", 404)
  if (!ajv.validate(spec.input, input))
    throw problem("操作参数与接口契约不符。", 400)
  if (id === "project-manager" && operation === "applyChange") {
    const preview = await storage.readJson(
      join("previews", input.previewId + ".json"),
      null
    )
    if (["mcp", "cleanup"].includes(preview?.kind))
      throw problem("MCP 配置需要连接 Moon 桌面端。", 424)
  }
  signal.throwIfAborted()
  return spec.execute(input, { signal }, signal)
}

const desktop = new Set([
  "chooseDirectory",
  "projectTrust",
  "verifyMcp",
  "revealChange",
  "readDefinition",
  "listDefinitions",
  "listMoonMcps",
  "saveDefinition",
  "inheritedMcp",
  "importMcp",
])

export function desktopOperation(id, operation) {
  return (id === "git-repos" && operation === "pickDirectory") ||
    (id === "project-manager" && desktop.has(operation))
}

// Only the MCP dispatcher can reach shared tools. HTTP remains operation-only.
export async function executeBusinessTool(id, name, input, signal) {
  if (await workbenchIsUpdating(id)) throw problem("工作台正在更新。", 503)
  const { sharedTools, readOnly } = await instance(id)
  const tool = sharedTools.get(name)
  if (!tool || tool.shareable === false) throw problem("未知的共享工具。", 404)
  if (readOnly && !tool.annotations?.readOnlyHint) throw problem("应用处于只读模式。", 403)
  signal.throwIfAborted()
  return tool.execute(input, { source: "mcp", actorId: "workbench-mcp", signal }, signal)
}

export function businessRoute(id) {
  return async function POST(request, context) {
    const { operation } = await context.params
    const origin = request.headers.get("origin")
    if (
      !origin ||
      origin !== "http://" + request.headers.get("host") ||
      request.headers.get("content-type")?.split(";")[0] !== "application/json"
    )
      return Response.json(
        { error: "仅允许工作台同源 JSON 请求。" },
        { status: 403 }
      )
    try {
      const input = await request.json()
      const data = await executeBusinessOperation(id, operation, input, request.signal)
      return Response.json(data, { headers: { "cache-control": "no-store" } })
    } catch (error) {
      const status =
        Number.isInteger(error.status) &&
        error.status >= 400 &&
        error.status <= 599
          ? error.status
          : error instanceof SyntaxError
            ? 400
            : 500
      return Response.json(
        {
          error: error.message || "工作台操作失败。",
          desktop: status === 424 && !!(await activePluginConfig()),
        },
        { status }
      )
    }
  }
}
