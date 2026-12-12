import { contentDigest } from "./inspect.mjs"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import lockfile from "proper-lockfile"
import { replaceJson, withAcquiredLock } from "@moon/workbench-shared/atomic-file.mjs"
import { planMcp, applyMcp, readPreview } from "./mcp-files.mjs"
function fromMoonConfiguration(server) {
  const c = server.configuration
  return {
    name: c.name,
    command: c.transport === "stdio" ? c.command : "",
    args: c.transport === "stdio" ? (c.args ?? []) : [],
    url: c.transport === "http" ? c.url : "",
    env: Object.fromEntries((c.env ?? []).map((e) => [e.name, e.value])),
    headers: Object.fromEntries((c.headers ?? []).map((h) => [h.name, h.value])),
    revision: server.revision ?? 1,
    source: "moon",
  }
}

async function resolveDefinition(host, {definitionId,definitionSource}) {
  if (definitionSource === "moon") {
    const server = await host.mcp.projectServer(definitionId)
    return server ? fromMoonConfiguration(server) : undefined
  }
  const legacy = (await host.mcp.definitions()).find(
    (d) => d.name === definitionId
  )
  if (legacy) return { ...legacy, source: "definition" }
  return undefined
}

export function createMcpChanges(host, project) {
  async function previewConfig(
    { projectId, change, entry, seen, info },
    signal
  ) {
    if (change.kind === "mcp.cleanup") {
      const proof = await host.mcp.cleanupEvidence(entry.path, change.entryName)
      const previewId = randomUUID()
      const { path } = await host.mcp.personal()
      await replaceJson(
        join(host.directory, "previews", previewId + ".json"),
        {
          kind: "cleanup",
          projectId,
          root: entry.path,
          name: change.entryName,
          proof,
        },
        { signal }
      )
      return {
        previewId,
        diff:
          "移除 Moon / Pi 个人服务 " +
          change.entryName +
          "\n" +
          path +
          "\n项目连接验证时间 " +
          proof.testedAt,
      }
    }

    const bind = change.kind !== "mcp.remove"
    const definition = bind
      ? await resolveDefinition(host, change)
      : undefined
    if (bind && !definition) throw new Error("未找到对应的 MCP 服务配置。")
    const clients = change.targets ?? [change.target]
    const files = await Promise.all(
      clients.map((client) =>
        planMcp(
          entry.path,
          client,
          change.entryName,
          definition,
          change.kind === "mcp.update"
        )
      )
    )
    if (files.some((f) => seen.mcpFiles[f.file] !== contentDigest(f.before)))
      throw new Error("MCP 配置在读取后已变化，请刷新并重新预览。")
    const previewId = randomUUID()
    await replaceJson(
      join(host.directory, "previews", previewId + ".json"),
      {
        kind: "mcp",
        projectId,
        root: entry.path,
        ino: String(info.ino),
        dev: String(info.dev),
        files,
        ...(definition
          ? {
              definitionId: definition.name,
              definitionRevision: definition.revision ?? 1,
              definitionSource: definition.source,
            }
          : {}),
      },
      { signal }
    )
    return {
      previewId,
      diff: (definition?.source === "moon" && (Object.keys(definition.env).length || Object.keys(definition.headers).length || /[?#]/.test(definition.url))
        ? "所选全局配置的环境变量、请求头或 URL 参数将写入项目文件，请核对敏感信息。\n" : "") + files
        .map(
          (item) =>
            item.file +
            " · " +
            (change.kind === "mcp.update"
              ? "更新 "
              : bind
                ? "添加 "
                : "移除 ") +
            change.entryName
        )
        .join("\n"),
    }
  }
  async function applyConfig(preview, previewId, signal) {
    if (preview.kind === "cleanup") {
      if (preview.outcome === "written")
        return { outcome: "written", reason: "个人项已移除。" }
      const entry = await project(preview.projectId, signal)
      if (entry.path !== preview.root) throw new Error("项目已变化。")
      await host.mcp.removeVerified(
        entry.path,
        preview.name,
        preview.proof,
        previewId,
        signal
      )
      await replaceJson(join(host.directory, "previews", previewId + ".json"), {
        ...preview,
        outcome: "written",
      })
      return { outcome: "written", reason: "个人项已移除。" }
    }

    const entry = await project(preview.projectId, signal)
    if (entry.path !== preview.root) throw new Error("项目已变化。")
    if (
      preview.definitionId &&
      !preview.files.every((f) => f.outcome === "written")
    ) {
      const stillValid =
        preview.definitionSource === "moon"
          ? ((await host.mcp.servers?.()) ?? []).some(
              (s) =>
                s.configuration.name === preview.definitionId &&
                (s.revision ?? 1) === preview.definitionRevision
            )
          : (await host.mcp.definitions()).some(
              (d) =>
                d.name === preview.definitionId &&
                (d.revision ?? 1) === preview.definitionRevision
            )
      if (!stillValid) throw new Error("服务配置已变化，请重新预览。")
    }
    const stateFile = join(host.directory, "previews", previewId + ".json")
    const unlock = await lockfile.lock(stateFile, { retries: 5 })
    return withAcquiredLock(unlock, async () =>
      applyMcp(await readPreview(stateFile), stateFile, signal)
    )
  }
  return { previewConfig, applyConfig }
}
