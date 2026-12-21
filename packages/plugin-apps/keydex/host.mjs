import { agentTools } from "./agent-tools.mjs";
import { toolSpecifications, READ_ONLY_TOOLS, DESTRUCTIVE_TOOLS } from "./tool-catalog.mjs";
import {
  createToolRegistry,
  formatToolResult,
  formatToolError,
} from "@moon/plugin-app-kit/tools.mjs";
import { redactSensitive } from "@moon/plugin-app-kit/redact.mjs";
import { createKeydexClient, projectPage } from "./client.mjs";
import { keydexOperations } from "./contract.mjs";

function summarizeProjects(pmAuth) {
  const raw = Array.isArray(pmAuth?.projects) ? pmAuth.projects : [];
  return raw.slice(0, 100).map((item) => ({
    key: String(item?.key || ""),
    name: String(item?.name || ""),
  }));
}

export async function activate(host) {
  const config = {
    installDir: String(host.configuration?.installDir ?? "D:\\tool\\Keydex").trim(),
    baseUrl: String(host.configuration?.baseUrl || "").trim(),
    timeoutSeconds: Number(host.configuration?.timeoutSeconds) || 30,
    readOnly: Boolean(host.configuration?.readOnly),
  };

  let closed = false;
  let frozen = false;
  const lifecycle = new AbortController();

  let connection = {
    state: "unknown",
    baseUrl: config.baseUrl,
    source: config.baseUrl ? "configured" : "none",
    pid: null,
    identityUser: null,
    pmState: "UNKNOWN",
    pmUser: null,
    projectCount: 0,
    projects: [],
    checkedAt: null,
    error: "",
  };

  const session = createKeydexClient({ config, exec: host.processes.exec });

  const ensureAvailable = () => {
    if (closed) throw new Error("Keydex 插件已停用。");
    if (frozen) throw new Error("Moon 正在维护，Keydex 插件暂不接受新请求。");
  };

  const runners = {
    get_status: async (input, _ctx, signal) => {
      const res = await session(signal).getStatus();
      const page = projectPage(
        Array.isArray(res.pmAuth.projects) ? res.pmAuth.projects : [],
        input,
      );
      return {
        baseUrl: res.endpoint.baseUrl,
        source: res.endpoint.source,
        pid: res.endpoint.pid,
        identity: res.identity,
        pmState: res.pmAuth?.state || "UNKNOWN",
        pmUser: res.pmAuth?.user || null,
        activeProject: res.pmAuth?.activeProject?.project || null,
        ...page,
        projects: summarizeProjects(page),
        warnings: res.warnings,
      };
    },
    pm_list_projects: (input, _ctx, signal) => session(signal).pmListProjects(input),
    pm_query_workbench: (input, _ctx, signal) => session(signal).pmQueryWorkbench(input),
    pm_get_project_metadata: (input, _ctx, signal) => session(signal).pmGetProjectMetadata(input),
    pm_query_issues: (input, _ctx, signal) => session(signal).pmQueryIssues(input),
    pm_get_issue: (input, _ctx, signal) => session(signal).pmGetIssue(input),
    pm_query_iterations: (input, _ctx, signal) => session(signal).pmQueryIterations(input),
    pm_query_docs: (input, _ctx, signal) => session(signal).pmQueryDocs(input),
    pm_get_doc: (input, _ctx, signal) => session(signal).pmGetDoc(input),
    pm_query_affairs: (input, _ctx, signal) => session(signal).pmQueryAffairs(input),
    pm_create_issue: (input, _ctx, signal) => session(signal).pmCreateIssue(input),
    pm_update_issue: (input, _ctx, signal) => session(signal).pmUpdateIssue(input),
    pm_transition_issue: (input, _ctx, signal) => session(signal).pmTransitionIssue(input),
    pm_add_issue_comment: (input, _ctx, signal) => session(signal).pmAddIssueComment(input),
    kb_list_spaces: (_input, _ctx, signal) => session(signal).kbListSpaces(),
    kb_search: (input, _ctx, signal) => session(signal).kbSearch(input),
    kb_get_tree: (input, _ctx, signal) => session(signal).kbGetTree(input),
    kb_read_file: (input, _ctx, signal) => session(signal).kbReadFile(input),
    collaboration_query_items: (input, _ctx, signal) =>
      session(signal).collaborationQueryItems(input),
    notice_list: (input, _ctx, signal) => session(signal).noticeList(input),
    api_read: (input, _ctx, signal) => session(signal).apiRead(input),
    api_write: (input, _ctx, signal) => session(signal).apiWrite(input),
  };
  const toolSpecs = toolSpecifications.map((spec) => ({ ...spec, run: runners[spec.name] }));

  const { tools, sharedTools } = createToolRegistry(
    toolSpecs.map((spec) => {
      const readOnly = READ_ONLY_TOOLS.has(spec.name);
      const destructive = DESTRUCTIVE_TOOLS.has(spec.name);
      return {
        name: spec.name,
        description: spec.description,
        inputSchema: spec.inputSchema,
        shareable: spec.shareable !== false,
        annotations: {
          readOnlyHint: readOnly,
          destructiveHint: destructive,
          idempotentHint: readOnly,
          openWorldHint: true,
        },
        async execute(input, context, signal) {
          try {
            ensureAvailable();
            if (!readOnly && config.readOnly) {
              return formatToolError(new Error("Keydex 插件当前处于只读模式，已拒绝写入操作。"));
            }
            const combined = signal
              ? AbortSignal.any([lifecycle.signal, signal])
              : lifecycle.signal;
            const data = await spec.run(input || {}, context || {}, combined);
            try {
              return formatToolResult(data, {
                overflowError: "结果过大，请使用 offset/limit、减小 pageSize 或缩小查询条件。",
              });
            } catch (error) {
              if (readOnly) throw error;
              return formatToolResult({
                status: data.status,
                id: data.data?.id ?? data.id,
                operationId: data.operationId,
                warning: "写入响应过大，请查询实际记录，勿重复提交。",
              });
            }
          } catch (error) {
            return formatToolError(error);
          }
        },
      };
    }),
  );

  const buildStatus = () => ({
    installDir: config.installDir,
    baseUrl: config.baseUrl,
    timeoutSeconds: config.timeoutSeconds,
    readOnly: config.readOnly,
    connection: {
      ...connection,
      projects: [...connection.projects],
    },
    tools: agentTools.describeTools(config.readOnly).map((tool) => ({
      ...tool,
      commands: (
        agentTools.piTools.find((entry) => entry.sharedName === tool.name)?.commands ?? []
      ).map(({ name, description }) => ({ name, description })),
    })),
  });

  const businessState = () => {
    const suffix = config.readOnly ? "（只读）" : "";
    if (connection.state === "connected") {
      const user = connection.pmUser || connection.identityUser;
      return `${connection.error ? "部分可用" : "已连接"} ${connection.baseUrl}${user ? ` · ${user}` : ""}${suffix}`;
    }
    if (connection.state === "error") {
      return `连接异常：${connection.error.slice(0, 60)}`;
    }
    if (config.baseUrl) {
      return `已配置 ${config.baseUrl}${suffix}`;
    }
    return `自动发现本机 Keydex${suffix}`;
  };

  const operation = (name, action) => ({
    ...keydexOperations[name],
    execute: async (input, _context, signal) => {
      ensureAvailable();
      const combined = signal ? AbortSignal.any([lifecycle.signal, signal]) : lifecycle.signal;
      return { value: await action(input || {}, combined) };
    },
  });

  return {
    tools,
    sharedTools,
    operations: {
      status: operation("status", () => buildStatus()),
      testConnection: operation("testConnection", async (_input, signal) => {
        const started = Date.now();
        try {
          const res = await session(signal).getStatus(true);
          signal.throwIfAborted();
          const latencyMs = Math.max(0, Date.now() - started);
          const identityUser =
            res.identity?.user?.display_name || res.identity?.user?.displayName || null;
          const pmState = String(res.pmAuth?.state || "UNKNOWN");
          const pmUser = res.pmAuth?.user?.username || null;
          const projects = summarizeProjects(res.pmAuth);
          connection = {
            state: "connected",
            baseUrl: res.endpoint.baseUrl,
            source: res.endpoint.source,
            pid: res.endpoint.pid,
            identityUser,
            pmState,
            pmUser,
            projectCount: Array.isArray(res.pmAuth.projects) ? res.pmAuth.projects.length : 0,
            projects,
            checkedAt: new Date().toISOString(),
            error: res.warnings.join("；"),
          };
          host.emit?.("status-changed", { reason: "connection-tested" });
          return {
            ok: true,
            baseUrl: res.endpoint.baseUrl,
            identityUser,
            pmState,
            pmUser,
            projectCount: Array.isArray(res.pmAuth.projects) ? res.pmAuth.projects.length : 0,
            latencyMs,
            error: res.warnings.join("；"),
          };
        } catch (error) {
          signal.throwIfAborted();
          const message = redactSensitive(error instanceof Error ? error.message : String(error));
          const latencyMs = Math.max(0, Date.now() - started);
          connection = {
            state: "error",
            baseUrl: config.baseUrl,
            source: config.baseUrl ? "configured" : "none",
            pid: null,
            identityUser: null,
            pmState: "ERROR",
            pmUser: null,
            projectCount: 0,
            projects: [],
            checkedAt: new Date().toISOString(),
            error: message,
          };
          host.emit?.("status-changed", { reason: "connection-tested" });
          return {
            ok: false,
            baseUrl: config.baseUrl,
            identityUser: null,
            pmState: "ERROR",
            pmUser: null,
            projectCount: 0,
            latencyMs,
            error: message,
          };
        }
      }),
    },
    status: businessState,
    quiesce() {
      frozen = true;
    },
    resume() {
      frozen = false;
    },
    close() {
      closed = true;
      frozen = true;
      lifecycle.abort();
    },
  };
}
