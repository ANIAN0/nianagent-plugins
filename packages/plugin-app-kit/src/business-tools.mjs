import { createCommandTools } from "./command-tools.mjs"
import { declareApplicationTools } from "./tool-bridge.mjs"
import { redactSensitive } from "./redact.mjs"
import { formatToolError, formatToolResult } from "./tools.mjs"

// Each route is fixed by the plugin. Neither a worker method nor a URL comes from args.
export function businessTools({
  id,
  label,
  guide,
  groups,
  operations = {},
  prefix = "",
  respectReadOnly = false,
}) {
  const specs = []
  const readDesc = []
  const writeDesc = []
  for (const [entry, [effect, description, commands]] of Object.entries(groups)) {
    if (!["read", "write"].includes(effect)) throw new Error("未知操作影响：" + entry)
    if (effect === "read") readDesc.push(description)
    else writeDesc.push(description)
    for (const [name, command] of Object.entries(commands)) {
      const target = typeof command === "string" ? command : command.target
      const original = target && operations[target]
      if (
        target &&
        (!original || original.actionOnly || original.toolOnly || original.scope === "session")
      )
        throw new Error("不能映射业务操作：" + target)
      specs.push({
        name,
        target,
        description: command.description ?? original?.title,
        inputSchema: command.input ?? original?.input,
        execute: command.execute,
        project: command.project,
        maxChars: command.maxChars,
        shareable: command.shareable,
        timeoutMs: command.timeoutMs ?? original?.timeoutMs ?? 120000,
        annotations: { readOnlyHint: effect === "read" },
      })
    }
  }
  const source = declareApplicationTools(id, label, "record", specs, (s) => s.annotations)
  const scopes = {}
  if (readDesc.length) scopes[prefix + "read"] = label + " · " + readDesc.join("、")
  if (writeDesc.length) scopes[prefix + "run"] = label + " · " + writeDesc.join("、")
  const summary =
    label +
    "：" +
    Object.values(groups)
      .map((g) => g[1])
      .join("、")
  const contract = createCommandTools(source, {
    id,
    label,
    summary,
    guide,
    splitRead: true,
    scopes,
    prefix,
    respectReadOnly,
  })
  for (const definition of Object.values(contract.operations)) definition.timeoutMs = 120000
  function attachHandlers(app, service) {
    const methods = { ...app.operations }
    for (const [index, spec] of specs.entries()) {
      const key = source.piTools[index].operation
      if (Object.hasOwn(methods, key)) throw new Error("重复工具操作：" + key)
      const handler = spec.target && app.operations[spec.target]
      if (!handler?.execute && !spec.execute) throw new Error("缺少业务操作：" + spec.name)
      methods[key] = {
        async execute(input, context, signal) {
          try {
            signal?.throwIfAborted()
            if (spec.execute) return await spec.execute(service, input, signal, context)
            const result = await handler.execute(input, context, signal)
            return formatToolResult(spec.project ? spec.project(result) : result, {
              maxChars: spec.maxChars ?? 1024 * 1024,
            })
          } catch (error) {
            signal?.throwIfAborted()
            return formatToolError(error)
          }
        },
      }
    }
    return { ...app, operations: methods }
  }
  return {
    ...contract,
    bind(app, service) {
      return contract.bind(attachHandlers(app, service))
    },
    _businessMeta: {
      id,
      label,
      summary,
      guide,
      scopes,
      specs,
      source,
      respectReadOnly,
      attachHandlers,
    },
  }
}

function collectMergeParts(item) {
  if (item._mergedMeta) return item._mergedMeta.parts
  if (item._commandMeta || item._businessMeta || item._operationMeta) return [item]
  return null
}

function toOperationSource(opPart, id, label) {
  const { resource, specs } = opPart._operationMeta
  const normalized = specs.map((spec) => ({
    name: spec.sharedName || spec.name,
    description: spec.description,
    inputSchema: spec.inputSchema,
    annotations: spec.annotations,
    shareable: spec.shareable,
    timeoutMs: spec.timeoutMs,
  }))
  const source = declareApplicationTools(id, label, resource, normalized, (s) => s.annotations)
  for (const [index, spec] of specs.entries()) {
    if (spec.timeoutMs !== undefined) {
      source.operations[source.piTools[index].operation].timeoutMs = spec.timeoutMs
    }
  }
  return {
    source,
    attachHandlers(app, handlers = app.operations) {
      const methods = { ...app.operations }
      for (const [index, { target, project, maxChars }] of specs.entries()) {
        const handler = handlers[target]
        if (typeof handler?.execute !== "function") throw new Error("工具操作不存在：" + target)
        const key = source.piTools[index].operation
        methods[key] = {
          async execute(input, context, signal) {
            try {
              signal?.throwIfAborted()
              const value = await handler.execute(input, context, signal)
              return formatToolResult(project ? project(value) : value, {
                maxChars: maxChars ?? 1024 * 1024,
              })
            } catch (error) {
              signal?.throwIfAborted()
              return formatToolError(error)
            }
          },
        }
      }
      return { ...app, operations: methods }
    },
  }
}

// Merge multiple command/business/operation tool sets into a single read/run group.
export function combineTools(base, extra) {
  const baseParts = collectMergeParts(base)
  const extraParts = collectMergeParts(extra)
  if (!baseParts || !extraParts) {
    return {
      operations: { ...base.operations, ...extra.operations },
      piTools: [...base.piTools, ...extra.piTools],
      bind: (app, ...args) => extra.bind(base.bind(app, ...args), ...args),
    }
  }

  const parts = [...baseParts, ...extraParts]
  const primary =
    parts.find((p) => p._commandMeta)?.["_commandMeta"]?.options ??
    parts.find((p) => p._businessMeta)?.["_businessMeta"]
  const id = primary.id
  const label = primary.label
  const resource =
    parts.find((p) => p._commandMeta)?.["_commandMeta"]?.source?.piTools?.[0]?.resource ?? "record"
  const standalone = []
  const seenOpKeys = new Set()
  const mergedOperations = {}
  const mergedPiTools = []
  const summaries = []
  const guides = { read: new Set(), run: new Set() }
  function addGuide(guide) {
    for (const entry of ["read", "run"]) {
      const text = typeof guide === "string" ? guide : guide?.[entry]
      if (text) guides[entry].add(text)
    }
  }
  const readScopes = []
  const writeScopes = []
  let respectReadOnly = false
  let maxTimeoutMs = 0
  const attachers = []

  for (const part of parts) {
    if (part._businessMeta) {
      const m = part._businessMeta
      respectReadOnly ||= m.respectReadOnly
      if (m.summary && !summaries.includes(m.summary)) summaries.push(m.summary)
      addGuide(m.guide)
      for (const [k, v] of Object.entries(m.scopes)) {
        if (k.endsWith("read")) readScopes.push(v)
        else writeScopes.push(v)
      }
      maxTimeoutMs = Math.max(maxTimeoutMs, 120000)
      for (const tool of m.source.piTools) {
        if (seenOpKeys.has(tool.operation)) throw new Error("合并工具操作冲突：" + tool.operation)
        seenOpKeys.add(tool.operation)
        mergedOperations[tool.operation] = m.source.operations[tool.operation]
        mergedPiTools.push({ ...tool, resource })
      }
      attachers.push({ kind: "business", fn: m.attachHandlers })
    } else if (part._commandMeta) {
      const { source, options } = part._commandMeta
      respectReadOnly ||= Boolean(options.respectReadOnly)
      for (const s of options.standalone ?? []) {
        if (!standalone.includes(s)) standalone.push(s)
      }
      if (options.summary && !summaries.includes(options.summary)) summaries.push(options.summary)
      addGuide(options.guide)
      for (const [k, v] of Object.entries(options.scopes ?? {})) {
        if (k.endsWith("read")) readScopes.push(v)
        else writeScopes.push(v)
      }
      for (const tool of source.piTools) {
        if (seenOpKeys.has(tool.operation)) throw new Error("合并工具操作冲突：" + tool.operation)
        seenOpKeys.add(tool.operation)
        const opDef = source.operations[tool.operation]
        if (opDef?.timeoutMs) maxTimeoutMs = Math.max(maxTimeoutMs, opDef.timeoutMs)
        mergedOperations[tool.operation] = opDef
        mergedPiTools.push({ ...tool, resource })
      }
    } else if (part._operationMeta) {
      const { source, attachHandlers } = toOperationSource(part, id, label)
      for (const tool of source.piTools) {
        if (seenOpKeys.has(tool.operation)) throw new Error("合并工具操作冲突：" + tool.operation)
        seenOpKeys.add(tool.operation)
        const opDef = source.operations[tool.operation]
        if (opDef?.timeoutMs) maxTimeoutMs = Math.max(maxTimeoutMs, opDef.timeoutMs)
        mergedOperations[tool.operation] = opDef
        mergedPiTools.push({ ...tool, resource })
      }
      attachers.push({ kind: "operation", fn: attachHandlers })
    }
  }

  const scopes = {}
  if (readScopes.length) scopes.read = readScopes.join("；")
  if (writeScopes.length) scopes.run = writeScopes.join("；")

  const contract = createCommandTools(
    { operations: mergedOperations, piTools: mergedPiTools },
    {
      id,
      label,
      summary: summaries.join("；"),
      guide: { read: [...guides.read].join(" "), run: [...guides.run].join(" ") },
      scopes,
      splitRead: true,
      respectReadOnly,
      standalone,
    }
  )
  if (maxTimeoutMs > 0) {
    for (const definition of Object.values(contract.operations)) {
      definition.timeoutMs = Math.max(definition.timeoutMs ?? 0, maxTimeoutMs)
    }
  }

  return {
    ...contract,
    bind(app, serviceOrHandlers) {
      let current = app
      for (const attacher of attachers) {
        if (attacher.kind === "business") {
          current = attacher.fn(current, serviceOrHandlers)
        } else {
          // Operation handlers may be passed explicitly (object with target.execute) or default to app.operations
          const handlers =
            serviceOrHandlers && typeof serviceOrHandlers.isRunning !== "function"
              ? serviceOrHandlers
              : current.operations
          current = attacher.fn(current, handlers)
        }
      }
      return contract.bind(current)
    },
    _mergedMeta: { parts },
  }
}

export function workbenchCommand(description, input, request) {
  return {
    description,
    input,
    async execute(service, args, signal, context) {
      if (!(await service.isRunning())) throw new Error("工作台未就绪，请重新连接。")
      const {
        path,
        method = "POST",
        query,
        body,
        headers,
        binary,
        unwrap,
        project,
        document,
      } = request(args)
      const url = new URL(path, service.baseUrl())
      if (url.origin !== service.baseUrl() || !url.pathname.startsWith("/api/"))
        throw new Error("工作台接口地址无效。")
      for (const [key, value] of Object.entries(query ?? {}))
        if (value !== undefined) url.searchParams.set(key, value)
      const form = body instanceof FormData
      const hasBody = !["GET", "HEAD"].includes(method) && (body !== undefined || method !== "DELETE")
      signal?.throwIfAborted()
      const response = await fetch(url, {
        method,
        redirect: "error",
        signal,
        headers: {
          ...service.requestHeaders(),
          ...(context?.traceId && { "x-moon-trace": context.traceId }),
          ...(context?.actorId && { "x-moon-actor": context.actorId }),
          ...(context?.source && { "x-moon-source": context.source }),
          ...(hasBody && !form && { "content-type": "application/json" }),
          ...headers,
        },
        body: hasBody ? (form ? body : JSON.stringify(body ?? {})) : undefined,
      }).catch((error) => {
        signal?.throwIfAborted()
        throw new Error(
          hasBody ? "工作台连接中断，结果未知，请查询状态后再操作。" : "工作台连接中断。",
          { cause: error }
        )
      })
      if (response.ok && binary) {
        const mimeType = response.headers.get("content-type")?.split(";")[0]
        if (!/^image\/(png|jpe?g|webp|gif|avif)$/i.test(mimeType ?? ""))
          throw new Error("接口未返回受支持的图片。")
        const chunks = []
        let length = 0
        for await (const chunk of response.body) {
          length += chunk.byteLength
          if (length > 10 * 1024 * 1024) throw new Error("图片超过 10 MiB，请读取缩略图。")
          chunks.push(chunk)
        }
        return {
          content: [{ type: "image", mimeType, data: Buffer.concat(chunks).toString("base64") }],
        }
      }
      if (response.ok && document) {
        const contentType = response.headers.get("content-type") ?? ""
        if (!/^text\/(markdown|html)\b/.test(contentType)) throw new Error("导出响应格式错误。")
        const content = await response.text()
        if (Buffer.byteLength(content) > 8 * 1024 * 1024)
          throw new Error("导出过大，请缩小范围或分页读取。")
        return { content: [{ type: "text", text: redactSensitive(content) }] }
      }
      const data =
        response.status === 204
          ? { ok: true }
          : await response.json().catch(() => {
              signal?.throwIfAborted()
              throw new Error("工作台未返回 JSON，请核对实际结果。HTTP " + response.status)
            })
      if (!response.ok || (data === null && !project) || (unwrap && !Object.hasOwn(data ?? {}, "value")))
        throw new Error(
          data?.error?.message ||
            data?.error ||
            "工作台响应异常，请核对结果。HTTP " + response.status
        )
      const value = unwrap ? data.value : data
      return formatToolResult(project ? project(value) : value, { maxChars: 1024 * 1024 })
    },
  }
}

// Publish leaf declarations without binding a Moon host or exposing raw operations.
export function collectDeclaredTools(exported) {
  const root = exported.agentTools ?? exported.tools ?? exported.business ?? exported
  const parts = root._mergedMeta?.parts ?? [root]
  const respectReadOnly = parts.some(part =>
    part._businessMeta?.respectReadOnly || part._commandMeta?.options.respectReadOnly
  )
  const declarations = new Map()
  function add(spec) {
    if (spec.shareable === false) return
    const name = spec.sharedName ?? spec.name
    if (!name || declarations.has(name)) throw new Error("无效或重复的工具名：" + name)
    declarations.set(name, { ...spec, name, respectReadOnly })
  }
  for (const part of parts) {
    if (part._businessMeta) {
      for (const spec of part._businessMeta.specs) add(spec)
    } else if (part._operationMeta) {
      for (const spec of part._operationMeta.specs) add(spec)
    } else if (part._commandMeta) {
      const { source } = part._commandMeta
      for (const tool of source.piTools) {
        const op = source.operations[tool.operation]
        add({
          ...tool,
          name: tool.sharedName ?? tool.operation,
          target: tool.operation,
          inputSchema: op.input,
          timeoutMs: op.timeoutMs ?? tool.timeoutMs,
          annotations: { readOnlyHint: tool.effect === "read", ...tool.annotations },
        })
      }
    } else throw new Error("无法识别的工具声明。")
  }
  return [...declarations.values()]
}
