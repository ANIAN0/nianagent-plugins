import { agentTools } from "./agent-tools.mjs"
import { help } from "./guide.mjs"
import { join } from "node:path"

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
      }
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
            true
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
            reply?.command !== command ||
            reply.schemaVersion !== 1 ||
            typeof reply.ok !== "boolean" ||
            (reply.ok && reply.data == null)
          )
            throw new Error("protocol")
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
              true
            )
          if (/buffer|上限|过大/i.test(error.message))
            return respond(
              {
                code: "response_too_large",
                message:
                  "返回内容过多，请减少 limit 或拆分 mediaIds，完整正文请逐条查询。",
              },
              true
            )
          return respond(
            {
              code: "media_unavailable",
              message:
                "未取得有效响应，请检查版本和程序状态，或缩小查询范围后重试。",
            },
            true
          )
        }
        if (code !== 0 || !reply.ok)
          return respond(
            reply.error ?? { code: "media_error", message: "媒体库执行失败" },
            true
          )
        return respond(reply.data)
      },
    }
  }
  const reads = Object.fromEntries(catalog.map((k) => [k, ["list", "get"]]))
  return agentTools.bind({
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
}
