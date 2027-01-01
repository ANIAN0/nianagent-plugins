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
import { openConnection } from "./connection.mjs";
import { manageCli } from "./software.mjs";
import { memosOperations } from "./contract.mjs";
import {
  attachmentToResourceRef,
  memosCapabilityOperations,
  memoToResourceRef,
  validateMemoRefInput,
} from "./resource-contract.mjs";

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

  let instanceKey = instanceKeyFor(config.instanceUrl);
  const { group: legacy } = await host.secrets.migrateGroupOnce({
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
  const credentials = await openConnection(host, legacy, instanceKey);
  const credentialId = (url, token) =>
    createHash("sha256")
      .update(JSON.stringify([url || "", token || ""]))
      .digest("hex");
  let accessToken = "";
  let credentialRevision = credentialId(instanceKey, accessToken);
  const scopeId = (url) => createHash("sha256").update(url).digest("base64url") + ":";
  let prefix = scopeId(instanceKey);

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
    credentials,
    exec: (options) => host.processes.exec(options),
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
    await ensureAvailable();
    if (!context.task || config.readOnly || !accessToken || !instanceKey)
      throw taskError("请检查 Memos 连接与写入权限。");
    const active = AbortSignal.any([
      signal, lifecycle.signal, credentialLifetime.signal, AbortSignal.timeout(config.timeoutSeconds * 1000),
    ]);
    // Task preflight forbids starting a process and needs the stable users/... name.
    let user;
    try {
      await client.requireConnection();
      active.throwIfAborted();
      const response = await fetch(instanceKey + "/api/auth/me", {
        headers: { Authorization: "Bearer " + accessToken.replace(/\$\{([A-Z_][A-Z0-9_]*)\}/g, (_, name) => {
          if (!process.env[name]) throw new Error("Memos 凭据环境变量未设置。");
          return process.env[name];
        }) },
        redirect: "error",
        signal: active,
      });
      if (response.ok) user = (await response.json()).user;
    } catch {
      active.throwIfAborted();
      throw taskError("无法确认 Memos 账号，请检查连接和凭据。");
    }
    active.throwIfAborted();
    if (!user) throw taskError("无法确认 Memos 账号，请检查连接和凭据。");
    if (typeof user.name !== "string" || !/^users\/[^/\s]+$/.test(user.name))
      throw taskError("Memos 未返回有效的账号标识。");
    return {
      fingerprint: createHash("sha256")
        .update(JSON.stringify([instanceKey, user.name]))
        .digest("hex"),
      summary: instanceKey + " · " + user.username,
    };
  }
  function applyConnection(url, token) {
    const revision = credentialId(url, token);
    if (revision === credentialRevision) return;
    credentialLifetime.abort(new Error("Memos 凭据已变更，请重新发起请求。"));
    credentialLifetime = new AbortController();
    instanceKey = config.instanceUrl = url;
    prefix = scopeId(url);
    credentialRevision = revision;
    accessToken = token;
    connection = resetConnection();
  }

  // The revision covers both the saved URL and token. Commit them in one rename.
  const changeCredentials = (input, nextToken, signal) => {
    const pending = credentialWrites.then(async () => {
      signal.throwIfAborted();
      if (input.credentialRevision !== credentialRevision)
        throw new Error("连接已在其他窗口更改，请重新加载后再保存。");
      const url = input.instanceUrl ? normalizeBaseUrl(input.instanceUrl) : "";
      if (nextToken && !url) throw new Error("请先设置 Memos 服务地址。");
      await credentials.write(url, nextToken, signal);
      applyConnection(url, nextToken);
      return buildStatus();
    });
    credentialWrites = pending.catch(() => {});
    return pending;
  };

  const ensureAvailable = async () => {
    host.scope.guard();
    if (closed) throw new Error("Memos 插件已停用。");
    if (frozen) throw new Error("Moon 正在维护，Memos 插件暂不接受新请求。");
    // A user or another process can edit the native configuration while Moon stays open.
    const pending = credentialWrites.then(async () => {
      const saved = await credentials.read();
      applyConnection(saved.instanceUrl ? normalizeBaseUrl(saved.instanceUrl) : "", saved.accessToken);
    });
    credentialWrites = pending.catch(() => {});
    await pending;
    host.scope.guard();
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
            await ensureAvailable();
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
      await ensureAvailable();
      const combined = signal ? AbortSignal.any([lifecycle.signal, signal]) : lifecycle.signal;
      return { value: await action(input || {}, combined) };
    },
  });

  const scoped = (ref) => ({ ...ref, id: prefix + ref.id });
  async function attachment(id, cache, signal) {
    while (!cache.done && !cache.rows.has(id)) {
      const page = await client.listAttachments({ pageToken: cache.token }, signal);
      for (const item of page.attachments ?? []) {
        if (item.name) cache.rows.set(item.name, item);
        if (item.id) cache.rows.set("attachments/" + item.id, item);
      }
      cache.token = page.nextPageToken;
      cache.done = !cache.token;
      if (!cache.done && cache.seen.has(cache.token)) throw new Error("附件分页标识重复。");
      cache.seen.add(cache.token);
    }
    return cache.rows.get(id);
  }
  const pages = () => ({ rows: new Map(), seen: new Set() });
  const resolveMemoResource = async (ref, purpose, signal, cache = pages()) => {
    const validationError = validateMemoRefInput(ref);
    if (validationError) {
      return { status: "error", ref, purpose, message: validationError };
    }
    if (closed || frozen) {
      return {
        status: "disabled",
        ref,
        purpose,
        message: closed ? "Memos 插件已停用。" : "Memos 插件暂不接受新请求。",
      };
    }
    if (!instanceKey || !accessToken) {
      return {
        status: "offline",
        ref,
        purpose,
        message: "Memos 尚未配置服务地址或 Access Token。",
      };
    }
    const combined = AbortSignal.any([
      lifecycle.signal,
      credentialLifetime.signal,
      ...(signal ? [signal] : []),
    ]);
    try {
      if (!ref.id.startsWith(prefix))
        return { status: "offline", ref, purpose, message: "Memos 实例不匹配。" };
      const id = ref.id.slice(prefix.length);
      if (ref.kind === "attachment") {
        const matched = await attachment(id, cache, combined);
        if (!matched) {
          return {
            status: "missing",
            ref,
            purpose,
            message: "未找到指定的 Memos 附件。",
          };
        }
        const updatedRef = attachmentToResourceRef(matched);
        const url =
          typeof matched.externalLink === "string" && matched.externalLink
            ? matched.externalLink
            : `${instanceKey}/file/${matched.name}/${encodeURIComponent(matched.filename || "attachment")}`;
        return {
          status: "available",
          ref: scoped(updatedRef),
          purpose,
          url,
          ...(typeof matched.type === "string" && matched.type ? { mimeType: matched.type } : {}),
          ...(typeof matched.size === "number" ? { size: matched.size } : {}),
          meta: {
            name: matched.name,
            filename: matched.filename,
            instanceUrl: instanceKey,
          },
        };
      }
      const memo = await client.getMemo(id, 0, combined);
      while (purpose === "read" && memo.nextOffset !== undefined) {
        const more = await client.getMemo(id, memo.nextOffset, combined);
        if (more.updateTime !== memo.updateTime) return { status: "modified", ref, purpose };
        if (!more.content || more.nextOffset <= memo.nextOffset) throw new Error("正文分页失败。");
        memo.content += more.content;
        memo.nextOffset = more.nextOffset;
      }
      const updatedRef = memoToResourceRef(memo);
      if (ref.revision && ref.revision !== updatedRef.revision) return { status: "modified", ref, purpose };
      const url = `${instanceKey}/${updatedRef.id}`;
      const content = typeof memo?.content === "string" ? memo.content : "";
      const data =
        purpose === "read" || purpose === "preview"
          ? {
              content: purpose === "preview" ? content.slice(0, 8192) : content,
              visibility: memo?.visibility,
              createTime: memo?.createTime,
              updateTime: memo?.updateTime,
            }
          : undefined;
      return {
        status: "available",
        ref: scoped(updatedRef),
        purpose,
        url,
        mimeType: "text/markdown",
        ...(data ? { data } : {}),
        meta: {
          name: updatedRef.id,
          visibility: memo?.visibility,
          instanceUrl: instanceKey,
        },
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      const message = redactSensitive(error instanceof Error ? error.message : String(error));
      const status =
        error?.status === 404 || /HTTP 404|未找到/i.test(message)
          ? "missing"
          : error?.status === 401 || error?.status === 403
            ? "offline"
            : "error";
      return { status, ref, purpose, message };
    }
  };

  return {
    tools,
    sharedTools,
    operations: {
      memoList: {
        ...memosCapabilityOperations.memoList,
        async execute(input = {}, _context, signal) {
          await ensureAvailable();
          const combined = AbortSignal.any([
            lifecycle.signal,
            credentialLifetime.signal,
            ...(signal ? [signal] : []),
          ]);
          const page =
            typeof input.query === "string" && input.query.trim()
              ? await client.searchMemos(
                  {
                    query: input.query.trim(),
                    pageSize: input.pageSize,
                    pageToken: input.pageToken,
                  },
                  combined,
                )
              : await client.listMemos(
                  {
                    pageSize: input.pageSize,
                    pageToken: input.pageToken,
                    filter: input.filter,
                  },
                  combined,
                );
          const memos = Array.isArray(page?.memos) ? page.memos : [];
          return {
            items: memos.map((memo) => ({
              ref: scoped(memoToResourceRef(memo)),
              memo,
            })),
            nextPageToken: page?.nextPageToken || "",
          };
        },
      },
      resourceResolve: {
        ...memosCapabilityOperations.resourceResolve,
        async execute(input, _context, signal) {
          await ensureAvailable();
          return resolveMemoResource(input.ref, input.purpose, signal);
        },
      },
      resourceResolveMany: {
        ...memosCapabilityOperations.resourceResolveMany,
        async execute(input, _context, signal) {
          await ensureAvailable();
          const refs = Array.isArray(input?.refs) ? input.refs : [];
          const items = [],
            cache = pages();
          for (const ref of refs) {
            signal?.throwIfAborted();
            items.push(await resolveMemoResource(ref, input.purpose, signal, cache));
          }
          return { items };
        },
      },
      createPrivateMemo: {
        ...memosOperations.createPrivateMemo,
        preflight: (_input, context, signal) => checkTarget(context, signal),
        async execute({ content }, context, signal) {
          const target = await checkTarget(context, AbortSignal.any([signal, AbortSignal.timeout(15000)]));
          const active = AbortSignal.any([signal, lifecycle.signal, credentialLifetime.signal]);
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
              throw taskError("Memos 拒绝创建笔记（HTTP " + error.status + "），请检查内容和服务配置。");
            throw taskError("未确认私密笔记是否创建，请先检查 Memos，避免重复写入。", "task_uncertain");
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
      manageCli: {
        ...memosOperations.manageCli,
        async execute({ action }, context, signal) {
          host.scope.guard();
          if (context?.source !== "local" || context.task)
            throw new Error("只能在本机 Memos 设置页管理 CLI。");
          const value = await manageCli(host, action, signal);
          if (action !== "status") {
            connection = resetConnection();
            host.emit?.("status-changed", { reason: "cli-changed" });
          }
          return { value };
        },
      },
      status: operation("status", () => buildStatus()),
      setCredentials: operation("setCredentials", async (input, signal) => {
        const nextToken = String(input.accessToken || "").trim();
        if (!nextToken || /[\r\n]/.test(nextToken)) throw new Error("Access Token 不能为空或包含换行。");
        const result = await changeCredentials(input, nextToken, signal);
        host.emit?.("status-changed", { reason: "credentials-updated" });
        return result;
      }),
      clearCredentials: operation("clearCredentials", async (input, signal) => {
        const result = await changeCredentials(input, "", signal);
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
      lifecycle.abort();
    },
  };
}
