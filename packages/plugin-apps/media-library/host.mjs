import {
  mediaCommand,
  parseMediaReply,
} from "../../workbench-shared/src/media-cli.mjs"
import { agentTools } from "./agent-tools.mjs"
import { help } from "./guide.mjs"
import { join } from "node:path"
import {
  assetToResourceRef,
  buildResolveResult,
  mediaRefInput,
  mediaCapabilityOperations,
} from "./resource-contract.mjs"

function target(input) {
  const args = []
  if (input.postId && !input.platform)
    throw new Error("请同时指定 platform 与 postId。")
  for (const [key, flag] of [
    ["platform", "platform"],
    ["postId", "post-id"],
    ["assetId", "asset-id"],
  ]) {
    if (input[key]) args.push(`--${flag}=${input[key]}`)
  }
  return args
}

export function activate(host) {
  const catalog = ["tag", "tag-group", "collection", "collection-group"]
  function jsonOperation(permissions) {
    return operation(
      ({ kind = Object.keys(permissions)[0], action = "query", request }) => {
        if (
          !Object.hasOwn(permissions, kind) ||
          !permissions[kind].includes(action)
        )
          throw new Error("不支持此组合，请查阅 media_help")
        let body
        try {
          body = JSON.parse(request)
        } catch {
          throw new Error("request 需要合法 JSON")
        }
        if (!body || typeof body !== "object" || Array.isArray(body))
          throw new Error("request 需要 JSON 对象")
        if (kind === "metadata" && ["tags", "update"].includes(action))
          body.source = "moon"
        if (
          kind === "query" ||
          (kind === "collection" && ["query", "preview"].includes(action))
        ) {
          body.summary ??= true
          body.limit ??= 20
        }
        if (action === "list") body.limit ??= 50
        return {
          args: [
            kind,
            ...(kind === "query" ? [] : [action]),
            "--stdin",
            "--json",
          ],
          stdinText: JSON.stringify(body),
        }
      },
    )
  }
  function respond(data, isError = false) {
    return { content: [{ type: "text", text: JSON.stringify(data) }], isError }
  }
  function operation(argv) {
    return {
      async execute(input, _context, signal) {
        let spec
        try {
          spec = argv(input)
        } catch (error) {
          return respond(
            { code: "invalid_argument", message: error.message },
            true,
          )
        }
        if (Array.isArray(spec)) spec = { args: spec }
        const [kind, action] = spec.args
        const command =
          catalog.includes(kind) || kind === "metadata" || kind === "library"
            ? kind + " " + action
            : kind
        const write = [
          "create",
          "update",
          "merge",
          "delete",
          "tags",
          "undo",
          "relink",
        ].includes(action)
        const timeoutMs = ["open", "library"].includes(kind) ? 45000 : 300000
        let reply, code
        try {
          const proc = await host.processes.exec({
            binary: join(import.meta.dirname, "media.exe"),
            ...spec,
            signal,
            timeoutMs,
            maxStdoutBytes: 6 * 1024 * 1024,
            label: "媒体库",
          })
          code = proc.code
          reply = JSON.parse(proc.stdout)
          if (
            reply?.ok === false &&
            reply.schemaVersion === 1 &&
            reply.command === command
          ) {
            return respond(
              reply.error ?? { code: "media_error", message: "媒体库执行失败" },
              true,
            )
          }
          return respond(parseMediaReply(command, proc.stdout, code))
        } catch (error) {
          signal?.throwIfAborted()
          if (write)
            return respond(
              {
                code: "result_unknown",
                requestId: JSON.parse(spec.stdinText).requestId,
                action:
                  kind === "metadata" && action !== "relink"
                    ? "status"
                    : "read_back",
                message: "操作回执不明确，请先查询实际状态，不要重复写入。",
              },
              true,
            )
          if (/buffer|上限|过大/i.test(error.message))
            return respond(
              {
                code: "response_too_large",
                message:
                  "返回内容过多，请减少 limit 或拆分 mediaIds，完整正文请逐条查询。",
              },
              true,
            )
          return respond(
            {
              code: "media_unavailable",
              message:
                "未取得有效响应，请检查版本和程序状态，或缩小查询范围后重试。",
            },
            true,
          )
        }
      },
    }
  }
  async function runMediaCli(args, stdinObject, signal, timeoutMs = 120000) {
    const spec = mediaCommand(
      args.filter((arg) => !["--json", "--stdin"].includes(arg)),
      stdinObject,
    )
    const proc = await host.processes.exec({
      binary: join(import.meta.dirname, "media.exe"),
      args: spec.args,
      stdinText: spec.stdinText,
      signal,
      timeoutMs,
      maxStdoutBytes: spec.maxStdoutBytes,
      label: "媒体库",
    })
    return parseMediaReply(spec.command, proc.stdout, proc.code)
  }

  async function resolveBatch(refs, purpose, maxEdge, signal) {
    if (!refs.length) return []
    const decoded = refs.map((ref) => {
      try {
        return { ok: true, ref, item: mediaRefInput(ref) }
      } catch (error) {
        return {
          ok: false,
          ref,
          error: error instanceof Error ? error.message : "无效的资源引用。",
        }
      }
    })
    const output = new Array(refs.length)
    const valid = []
    decoded.forEach((entry, index) => {
      if (!entry.ok) {
        output[index] = {
          status: "error",
          ref: entry.ref,
          purpose,
          message: entry.error,
        }
      } else {
        valid.push({ index, ref: entry.ref, item: entry.item })
      }
    })
    const cmd = purpose === "preview" ? "thumbnail" : "resolve"
    for (let i = 0; i < valid.length; i += 128) {
      const chunk = valid.slice(i, i + 128)
      try {
        const data = await runMediaCli(
          [cmd, "--json", "--stdin"],
          {
            items: chunk.map((entry) => entry.item),
            ...(purpose === "preview" ? { maxEdge: maxEdge ?? 480 } : {}),
          },
          signal,
          600000,
        )
        const rows = data.items
        if (!Array.isArray(rows) || rows.length !== chunk.length)
          throw new Error("媒体库批量响应不完整。")
        for (let j = 0; j < chunk.length; j++) {
          const built = buildResolveResult(chunk[j].ref, purpose, rows[j])
          output[chunk[j].index] = built
        }
      } catch (error) {
        if (signal?.aborted) throw error
        const message =
          error instanceof Error ? error.message : "媒体库暂时不可用。"
        for (const entry of chunk) {
          output[entry.index] = {
            status: error.status === 424 ? "offline" : "error",
            ref: entry.ref,
            purpose,
            message,
          }
        }
      }
    }
    return output
  }

  const reads = Object.fromEntries(catalog.map((k) => [k, ["list", "get"]]))
  const bound = agentTools.bind({
    operations: {
      tool_media_help: {
        async execute(input) {
          return respond(help(input))
        },
      },
      tool_media_read: jsonOperation({
        ...reads,
        tag: ["list", "get", "usage"],
        collection: ["list", "get", "query", "preview"],
        metadata: ["get", "preview", "status", "missing"],
      }),
      tool_media_manage: jsonOperation({
        ...Object.fromEntries(catalog.map((k) => [k, ["delete"]])),
        tag: ["merge", "delete"],
        metadata: ["relink"],
      }),
      tool_media_query: jsonOperation({ query: ["query"] }),
      tool_media_tags: jsonOperation({
        tag: ["create", "update"],
        "tag-group": ["create", "update"],
      }),
      tool_media_collections: jsonOperation({
        collection: ["create", "update"],
        "collection-group": ["create", "update"],
      }),
      tool_media_organize: jsonOperation({
        metadata: ["tags", "update", "undo"],
      }),
      tool_media_libraries: operation(() => ["library", "list", "--json"]),
      tool_media_search: operation((input) => {
        const args = [
          "search",
          "--json",
          `--library=${input.libraryId}`,
          `--limit=${input.limit ?? 20}`,
          ...target(input),
        ]
        for (const [key, flag] of [
          ["collectionId", "collection"],
          ["scope", "scope"],
          ["kind", "type"],
          ["authorId", "author"],
          ["cursor", "cursor"],
        ]) {
          if (input[key]) args.push(`--${flag}=${input[key]}`)
        }
        if (input.summary !== false) args.push("--summary")
        if (input.keyword) args.push("--", input.keyword)
        return args
      }),
      tool_media_info: operation(({ libraryId, relPath, sha256 }) => [
        "info",
        "--json",
        `--library=${libraryId}`,
        ...(sha256 ? ["--sha256"] : []),
        "--",
        relPath,
      ]),
      tool_media_open: operation((input) => {
        const flags = target(input)
        if (flags.length && input.relPath)
          throw new Error("路径与作品定位不能混用")
        if (
          (flags.length || input.relPath || input.collectionId) &&
          !input.libraryId
        )
          throw new Error("定位作品或文件需要 libraryId。")
        if (input.collectionId) flags.push(`--collection=${input.collectionId}`)
        if (input.libraryId) flags.push(`--library=${input.libraryId}`)
        if (input.relPath) flags.push(`--select=${input.relPath}`)
        return ["open", "--json", ...flags]
      }),
    },
    async close() {},
  })
  return {
    ...bound,
    operations: {
      ...bound.operations,
      mediaPick: {
        ...mediaCapabilityOperations.mediaPick,
        async execute(input = {}, _context, signal) {
          const args = ["pick", "--json"]
          if (input.multiple !== false) args.push("--multiple")
          if (input.kind) args.push("--type", input.kind)
          if (Array.isArray(input.formats) && input.formats.length) {
            const version = await runMediaCli(
              ["version", "--json"],
              undefined,
              signal,
              5000,
            ).catch(() => null)
            if (version?.capabilities?.includes("pickFilters")) {
              args.push(`--formats=${input.formats.join(",")}`)
            }
          }
          if (
            typeof input.libraryId === "string" &&
            /^lib_[a-z0-9]+$/.test(input.libraryId)
          ) {
            args.push("--library", input.libraryId)
          }
          const data = await runMediaCli(args, undefined, signal, 600000)
          const assets = data.items
          if (
            !Array.isArray(assets) ||
            assets.some(
              (a) =>
                (input.kind && input.kind !== a.kind) ||
                (input.formats?.length &&
                  !input.formats.some((fmt) => a.mime === "image/" + fmt)),
            )
          )
            throw new Error("媒体选择结果不符合要求。")
          return {
            items: assets.map((asset) => ({
              ref: assetToResourceRef(asset),
              asset,
            })),
          }
        },
      },
      resourceResolve: {
        ...mediaCapabilityOperations.resourceResolve,
        async execute(input, _context, signal) {
          const [result] = await resolveBatch(
            [input.ref],
            input.purpose,
            input.maxEdge,
            signal,
          )
          return result
        },
      },
      resourceResolveMany: {
        ...mediaCapabilityOperations.resourceResolveMany,
        async execute(input, _context, signal) {
          return {
            items: await resolveBatch(
              input.refs ?? [],
              input.purpose,
              input.maxEdge,
              signal,
            ),
          }
        },
      },
    },
  }
}
