import { agentTools } from "./agent-tools.mjs";
import { toolSpecifications, READ_ONLY_TOOLS, DESTRUCTIVE_TOOLS } from "./tool-catalog.mjs";
import {
  createToolRegistry,
  resolveLocalFilePath,
  formatToolResult,
  formatToolError,
} from "@moon/plugin-app-kit/tools.mjs";
import { redactSensitive } from "@moon/plugin-app-kit/redact.mjs";
import { createMemosClient, normalizeBaseUrl } from "./client.mjs";
import { memosOperations } from "./contract.mjs";

function instanceKeyFor(url) {
  if (typeof url !== "string") return "";
  try {
    return normalizeBaseUrl(url);
  } catch {
    return "";
  }
}

export async function activate(host) {
  const config = {
    instanceUrl: String(host.configuration?.instanceUrl || "").trim(),
    defaultVisibility: host.configuration?.defaultVisibility || "PRIVATE",
    defaultPageSize: Number(host.configuration?.defaultPageSize) || 20,
    timeoutSeconds: Number(host.configuration?.timeoutSeconds) || 30,
    readOnly: Boolean(host.configuration?.readOnly),
  };

  const instanceKey = instanceKeyFor(config.instanceUrl);
  const { group } = await host.secrets.migrateGroupOnce({
    groupId: "default",
    legacyFile: "credentials.json",
    label: "Memos 凭据",
    transform: (old) => {
      const url = old.instanceUrl === undefined ? instanceKey : instanceKeyFor(old.instanceUrl);
      return typeof old.accessToken === "string" && url
        ? { accessToken: old.accessToken.trim(), instanceUrl: url }
        : null;
    },
  });
  let accessToken =
    instanceKey && instanceKeyFor(group?.instanceUrl) === instanceKey ? String(group.accessToken ?? "").trim() : "";

  let closed = false;
  let frozen = false;
  const lifecycle = new AbortController();
  let credentialLifetime = new AbortController();
  let credentialWrites = Promise.resolve();

  const resetConnection = () => ({
    state: config.instanceUrl && accessToken ? "unknown" : "unconfigured",
    user: null,
    checkedAt: null,
    error: "",
  });
  let connection = resetConnection();

  const client = createMemosClient({ config, getToken: () => accessToken });

  const changeCredentials = (signal, change) => {
    const pending = credentialWrites.then(async () => {
      signal.throwIfAborted();
      const nextToken = await change();
      credentialLifetime.abort(new Error("Memos 凭据已变更，请重新发起请求。"));
      credentialLifetime = new AbortController();
      accessToken = nextToken;
      connection = resetConnection();
      return buildStatus();
    });
    credentialWrites = pending.catch(() => {});
    return pending;
  };

  const ensureAvailable = () => {
    host.scope.guard();
    if (closed) throw new Error("Memos 插件已停用。");
    if (frozen) throw new Error("Moon 正在维护，Memos 插件暂不接受新请求。");
  };

  const runners = {
    list_memos: (input, _ctx, signal) => client.listMemos(input, signal),
    search_memos: (input, _ctx, signal) => client.searchMemos(input, signal),
    get_memo: (input, _ctx, signal) => client.getMemo(input.memoId, signal),
    list_comments: (input, _ctx, signal) => client.listComments(input, signal),
    list_attachments: (input, _ctx, signal) => client.listAttachments(input, signal),
    create_memo: (input, _ctx, signal) => client.createMemo(input, signal),
    update_memo: (input, _ctx, signal) => client.updateMemo(input, signal),
    delete_memo: (input, _ctx, signal) => client.deleteMemo(input.memoId, signal),
    create_comment: (input, _ctx, signal) => client.createComment(input, signal),
    upload_attachment: (input, ctx, signal) =>
      client.uploadAttachment(resolveLocalFilePath(input.localPath, ctx), signal),
    download_attachment: (input, ctx, signal) =>
      client.downloadAttachment(
        input.attachmentId,
        resolveLocalFilePath(input.localPath, ctx),
        signal,
      ),
    delete_attachment: (input, _ctx, signal) => client.deleteAttachment(input.attachmentId, signal),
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
        shareable: spec.shareable === true,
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
              return formatToolError(new Error("Memos 插件当前处于只读模式，已拒绝写入操作。"));
            }
            const combined = AbortSignal.any([
              lifecycle.signal,
              credentialLifetime.signal,
              ...(signal ? [signal] : []),
            ]);
            const data = await spec.run(input || {}, context || {}, combined);
            return formatToolResult(data, {
              overflowError: spec.oversizedPageError,
            });
          } catch (error) {
            return formatToolError(error);
          }
        },
      };
    }),
  );

  const buildStatus = () => ({
    configured: Boolean(config.instanceUrl && accessToken),
    hasCredentials: Boolean(accessToken),
    accessToken,
    credentialSummary: host.secrets.mask(accessToken),
    instanceUrl: config.instanceUrl,
    readOnly: config.readOnly,
    connection: { ...connection },
    tools: agentTools.describeTools(config.readOnly),
  });

  const businessState = () => {
    if (!config.instanceUrl) return "未配置 Memos 服务地址";
    if (!accessToken) return "未配置 Access Token";
    if (connection.state === "connected") {
      const suffix = config.readOnly ? "（只读）" : "";
      return `已连接 ${config.instanceUrl}${connection.user ? ` · ${connection.user}` : ""}${suffix}`;
    }
    if (connection.state === "error") return `连接异常：${connection.error.slice(0, 60)}`;
    return `已配置 ${config.instanceUrl}${config.readOnly ? "（只读）" : ""}`;
  };

  const operation = (name, action) => ({
    ...memosOperations[name],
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
      createPrivateMemo: {
        ...memosOperations.createPrivateMemo,
        async execute({ content }, context, signal) {
          ensureAvailable();
          if (!context.task || config.readOnly || !accessToken || !config.instanceUrl) {
            const summary = "请检查 Memos 连接与写入权限。";
            throw Object.assign(new Error(summary), {
              name: "MoonOperationError",
              issue: { code: "task_rejected", summary, recovery: "settings" },
            });
          }
          const combined = AbortSignal.any([signal, lifecycle.signal, credentialLifetime.signal]);
          const memo = await client.createMemo({ content, visibility: "PRIVATE" }, combined);
          return { name: memo.name };
        },
      },
      status: operation("status", () => buildStatus()),
      setCredentials: operation("setCredentials", async (input, signal) => {
        const nextToken = String(input.accessToken || "").trim();
        if (!nextToken) throw new Error("Access Token 不能为空。");
        const result = await changeCredentials(signal, async () => {
          const instanceUrl = normalizeBaseUrl(config.instanceUrl);
          await host.secrets.setGroup(
            "default",
            { accessToken: nextToken, instanceUrl },
            { signal },
          );
          return nextToken;
        });
        host.emit?.("status-changed", { reason: "credentials-updated" });
        return result;
      }),
      clearCredentials: operation("clearCredentials", async (_input, signal) => {
        const result = await changeCredentials(signal, async () => {
          await host.secrets.deleteGroup("default", "credentials.json");
          return "";
        });
        host.emit?.("status-changed", { reason: "credentials-cleared" });
        return result;
      }),
      testConnection: operation("testConnection", async (_input, signal) => {
        const started = Date.now();
        const active = AbortSignal.any([signal, credentialLifetime.signal]);
        try {
          const user = await client.whoami(active);
          active.throwIfAborted();
          const latencyMs = Math.max(0, Date.now() - started);
          connection = {
            state: "connected",
            user,
            checkedAt: new Date().toISOString(),
            error: "",
          };
          host.emit?.("status-changed", { reason: "connection-tested" });
          return { ok: true, user, latencyMs, error: "" };
        } catch (error) {
          active.throwIfAborted();
          const message = redactSensitive(error instanceof Error ? error.message : String(error));
          const latencyMs = Math.max(0, Date.now() - started);
          connection = {
            state: "error",
            user: null,
            checkedAt: new Date().toISOString(),
            error: message,
          };
          host.emit?.("status-changed", { reason: "connection-tested" });
          return { ok: false, user: null, latencyMs, error: message };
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
