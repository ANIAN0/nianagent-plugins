import { createHash } from "node:crypto";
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
  const credentialId = (url, token) =>
    createHash("sha256")
      .update(JSON.stringify([url || "", token || ""]))
      .digest("hex");
  let credentialRevision = credentialId(group?.instanceUrl, group?.accessToken);
  let accessToken =
    instanceKey && instanceKeyFor(group?.instanceUrl) === instanceKey
      ? String(group.accessToken ?? "").trim()
      : "";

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

  const client = createMemosClient({
    config,
    getToken: () => accessToken,
    onAuthFailure(error) {
      connection = { state: "error", user: null, checkedAt: new Date().toISOString(), error };
      host.emit?.("status-changed", { reason: "authorization-failed" });
    },
  });

  const taskError = (summary, code = "task_rejected") =>
    Object.assign(new Error(summary), {
      name: "MoonOperationError",
      issue: { code, summary, recovery: code === "task_uncertain" ? "check" : "settings" },
    });
  async function checkTarget(context, signal) {
    ensureAvailable();
    if (!context.task || config.readOnly || !accessToken || !instanceKey)
      throw taskError("请检查 Memos 连接与写入权限。");
    const active = AbortSignal.any([signal, lifecycle.signal, credentialLifetime.signal]);
    const user = await client.whoami(active).catch(() => {
      throw taskError("无法确认 Memos 账号，请检查连接和凭据。");
    });
    active.throwIfAborted();
    if (typeof user.name !== "string" || !/^users\/[^/\s]+$/.test(user.name))
      throw taskError("Memos 未返回有效的账号标识。");
    return {
      fingerprint: createHash("sha256")
        .update(JSON.stringify([instanceKey, user.name]))
        .digest("hex"),
      summary: instanceKey + " · " + user.username,
    };
  }
  function requireInstance(input) {
    if (input.credentialRevision !== credentialRevision)
      throw new Error("凭据已在其他窗口更改，请重新加载后再保存。");
    if ((input.instanceUrl ? normalizeBaseUrl(input.instanceUrl) : "") !== instanceKey)
      throw new Error("Memos 实例已变化，请重新读取后再操作凭据。");
  }

  const changeCredentials = (signal, change) => {
    const pending = credentialWrites.then(async () => {
      signal.throwIfAborted();
      const nextToken = await change();
      credentialLifetime.abort(new Error("Memos 凭据已变更，请重新发起请求。"));
      credentialLifetime = new AbortController();
      client.invalidate();
      credentialRevision = credentialId(nextToken ? instanceKey : "", nextToken);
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
    get_memo: (input, _ctx, signal) => client.getMemo(input.memoId, input.offset, signal),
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
        input.override,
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
              return formatToolError(new Error("Memos 插件当前处于只读模式，已拒绝写入操作。"));
            }
            const combined = AbortSignal.any([
              lifecycle.signal,
              credentialLifetime.signal,
              ...(signal ? [signal] : []),
            ]);
            const data = await spec.run(input || {}, context || {}, combined);
            if (
              ["list_memos", "search_memos"].includes(spec.name) &&
              data?.memos?.length === 1 &&
              JSON.stringify(data, null, 2).length > 120 * 1024
            ) {
              const [{ name, visibility }] = data.memos;
              return formatToolResult({
                ...data,
                memos: [{ name, visibility, contentOmitted: true }],
                hint: "正文过长，请以 name 作为 memoId 调用 get_memo 分段读取。",
              });
            }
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
    credentialRevision,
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
        preflight: (_input, context, signal) => checkTarget(context, signal),
        async execute({ content }, context, signal) {
          const active = AbortSignal.any([signal, lifecycle.signal, credentialLifetime.signal]);
          const target = await checkTarget(
            context,
            AbortSignal.any([active, AbortSignal.timeout(15000)]),
          );
          if (target.fingerprint !== context.task.fingerprint)
            throw taskError("Memos 账号已变化，请重新核对任务。");
          active.throwIfAborted();
          let memo;
          try {
            memo = await client.createMemo({ content, visibility: "PRIVATE" }, active);
          } catch (error) {
            if (error.status === 401 || error.status === 403)
              throw taskError("Memos 拒绝写入，请检查账号权限。");
            if ([400, 404, 405, 410, 413, 415, 422, 429].includes(error.status))
              throw taskError(
                "Memos 拒绝创建笔记（HTTP " + error.status + "），请检查内容和服务配置。",
              );
            throw taskError(
              "未确认私密笔记是否创建，请先检查 Memos，避免重复写入。",
              "task_uncertain",
            );
          }
          if (
            typeof memo?.name !== "string" ||
            !/^memos\/[^/\s]+$/.test(memo.name) ||
            memo.visibility !== "PRIVATE"
          )
            throw taskError("无法确认笔记标识或私密状态，请立即核对 Memos。", "task_uncertain");
          return { name: memo.name };
        },
      },
      status: operation("status", () => buildStatus()),
      setCredentials: operation("setCredentials", async (input, signal) => {
        const nextToken = String(input.accessToken || "").trim();
        if (!nextToken || /[\r\n]/.test(nextToken))
          throw new Error("Access Token 不能为空或包含换行。");
        const result = await changeCredentials(signal, async () => {
          requireInstance(input);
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
      clearCredentials: operation("clearCredentials", async (input, signal) => {
        const result = await changeCredentials(signal, async () => {
          requireInstance(input);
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
          const { username: user } = await client.whoami(active);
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
      client.invalidate();
      lifecycle.abort();
    },
  };
}
