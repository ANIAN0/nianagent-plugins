import { contentDigest } from "./inspect.mjs"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import lockfile from "proper-lockfile"
import {
  replaceJson,
  withAcquiredLock,
} from "@moon/workbench-shared/atomic-file.mjs"
import {
  planMcp,
  applyMcp,
  readPreview,
  planIgnore,
  describeFiles,
} from "./mcp-files.mjs"
function fromMoonConfiguration(server) {
  const c = server.configuration
  return {
    name: c.name,
    command: c.transport === "stdio" ? c.command : "",
    args: c.transport === "stdio" ? (c.args ?? []) : [],
    url: c.transport === "http" ? c.url : "",
    env: Object.fromEntries((c.env ?? []).map((e) => [e.name, e.value])),
    headers: Object.fromEntries(
      (c.headers ?? []).map((h) => [h.name, h.value])
    ),
    revision: server.revision ?? 1,
    source: "moon",
  }
}

async function resolveDefinition(host, { definitionId, definitionSource }) {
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
      const diff =
        "移除 Moon / Pi 个人服务 " +
        change.entryName +
        "\n" +
        path +
        "\n项目连接验证时间 " +
        proof.testedAt
      await replaceJson(
        join(host.directory, "previews", previewId + ".json"),
        {
          kind: "cleanup",
          projectId,
          root: entry.path,
          name: change.entryName,
          proof,
          diff,
        },
        { signal }
      )
      return { previewId, diff }
    }

    const bind = change.kind !== "mcp.remove"
    const definition = bind ? await resolveDefinition(host, change) : undefined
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
    const tracked = files
      .filter((item) => seen.tracked?.includes(item.file))
      .map((item) => item.file)
    const warning = [
      "请核对命令参数、地址、环境变量和请求头，项目文件可能包含凭据。",
      seen.tracked == null ? "未能确认 Git 跟踪状态，请在提交前核对。" : "",
      tracked.length
        ? "Git 已跟踪 " +
          tracked.join("、") +
          "，忽略规则对已跟踪文件无效，提交仍可能包含凭据。"
        : "",
      bind && clients.includes("Codex")
        ? "忽略整个 .codex/config.toml，包含其中的其他项目设置。"
        : "",
    ]
      .filter(Boolean)
      .join("\n")
    if (bind) files.unshift(await planIgnore(entry.path, files))
    const heading =
      (change.kind === "mcp.update" ? "更新 " : bind ? "添加 " : "移除 ") +
      change.entryName +
      (definition
        ? " · 来源 " +
          (definition.source === "moon" ? "Moon / " : "项目定义 / ") +
          definition.name
        : "")
    const diff = heading + "\n\n" + describeFiles(files, change.entryName)
    const previewId = randomUUID()
    await replaceJson(
      join(host.directory, "previews", previewId + ".json"),
      {
        kind: "mcp",
        name: change.entryName,
        heading,
        diff,
        warning,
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
    return { previewId, diff, warning, reveal: true }
  }
  function reveal(plan) {
    return plan.heading + "\n\n" + describeFiles(plan.files, plan.name, true)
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
  return { previewConfig, applyConfig, reveal }
}
