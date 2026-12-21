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
import { createFileBrowserClient, normalizeRootPrefix, normalizeBaseUrl } from "./client.mjs";
import { filebrowserOperations } from "./contract.mjs";

export async function activate(host) {
  const config = {
    instanceUrl: String(host.configuration?.instanceUrl || "").trim(),
    rootPrefix: host.configuration?.rootPrefix ?? "/",
    defaultShareExpires: Number(host.configuration?.defaultShareExpires) || 24,
    defaultShareUnit: host.configuration?.defaultShareUnit || "hours",
    timeoutSeconds: Number(host.configuration?.timeoutSeconds) || 60,
    readOnly: Boolean(host.configuration?.readOnly),
  };

  let instance = "",
    invalid = "";
  try {
    if (config.instanceUrl) instance = normalizeBaseUrl(config.instanceUrl);
    config.rootPrefix = normalizeRootPrefix(config.rootPrefix);
  } catch (error) {
    invalid = error.message;
  }

  const { group: saved } = await host.secrets.migrateGroupOnce({
    groupId: "default",
    legacyFile: "credentials.json",
    label: "FileBrowser 凭据",
    transform: (old) =>
      typeof old.username === "string" && typeof old.password === "string"
        ? { username: old.username, password: old.password }
        : null,
  });
  let credentials = {
    instanceUrl: saved?.instanceUrl || "",
    username: typeof saved?.username === "string" ? saved.username.trim() : "",
    password: typeof saved?.password === "string" ? saved.password : "",
  };
  const hasCredentials = () => Boolean(credentials.username && credentials.password);

  const bound = () => Boolean(instance && credentials.instanceUrl === instance && hasCredentials());
  const revision = () => createHash("sha256").update(JSON.stringify(credentials)).digest("hex");
  let credentialLifetime = new AbortController();
  let writes = Promise.resolve();
  let probe = 0;
  let closed = false;
  let frozen = false;
  const lifecycle = new AbortController();
  let connection = {
    state: invalid ? "error" : bound() ? "unknown" : "unconfigured",
    user: null,
    checkedAt: null,
    error: invalid,
  };

  const client = createFileBrowserClient({
    getConfig: () => config,
    getCredentials: () => (bound() ? credentials : undefined),
    onAuthFailure(error) {
      connection = { state: "error", user: null, checkedAt: new Date().toISOString(), error };
      host.emit?.("status-changed", { reason: "authentication-failed" });
    },
  });

  const ensureAvailable = () => {
    host.scope.guard();
    if (closed) throw new Error("FileBrowser 插件已停用。");
    if (frozen) throw new Error("Moon 正在维护，FileBrowser 插件暂不接受新请求。");
  };

  function requestSignal(signal) {
    if (invalid) throw new Error(invalid);
    if (!bound()) throw new Error("请先在插件页确认当前实例和登录凭据。");
    return AbortSignal.any([
      lifecycle.signal,
      credentialLifetime.signal,
      AbortSignal.timeout(config.timeoutSeconds * 1000),
      ...(signal ? [signal] : []),
    ]);
  }

  function changeCredentials(input, signal, clear) {
    const pending = writes.then(async () => {
      ensureAvailable();
      signal.throwIfAborted();
      if (invalid) throw new Error(invalid);
      if (
        input.credentialRevision !== revision() ||
        (input.instanceUrl ? normalizeBaseUrl(input.instanceUrl) : "") !== instance
      )
        throw new Error("服务或凭据已变化，请重新读取。");
      const next = clear
        ? { instanceUrl: "", username: "", password: "" }
        : { instanceUrl: instance, username: input.username.trim(), password: input.password };
      if (!clear && (!instance || !next.username || !next.password))
        throw new Error("请填写服务地址、用户名和密码。");
      if (clear) await host.secrets.deleteGroup("default", "credentials.json");
      else await host.secrets.setGroup("default", next, { signal });
      credentialLifetime.abort(new Error("登录凭据已变更，请核对正在执行的操作。"));
      credentialLifetime = new AbortController();
      client.clearToken();
      probe++;
      credentials = next;
      connection = {
        state: bound() ? "unknown" : "unconfigured",
        user: null,
        checkedAt: null,
        error: "",
      };
      host.emit?.("status-changed", {
        reason: clear ? "credentials-cleared" : "credentials-updated",
      });
      return buildStatus();
    });
    writes = pending.catch(() => {});
    return pending;
  }

  const runners = {
    list_dir: (input, _ctx, signal) => client.listDir(input, signal),
    get_info: (input, _ctx, signal) => client.getInfo(input.path, signal),
    tree: (input, _ctx, signal) => client.tree(input, signal),
    read_text_file: (input, _ctx, signal) => client.readTextFile(input.path, signal, input.offset),
    search_files: (input, _ctx, signal) => client.searchFiles(input, signal),
    list_shares: (input, _ctx, signal) => client.listShares(input, signal),
    mkdir: (input, _ctx, signal) => client.mkdir(input.path, signal),
    upload_file: (input, ctx, signal) =>
      client.uploadFile(
        {
          localPath: resolveLocalFilePath(input.localPath, ctx),
          remotePath: input.remotePath,
          override: Boolean(input.override),
        },
        signal,
      ),
    download_file: (input, ctx, signal) =>
      client.downloadFile(
        {
          remotePath: input.remotePath,
          override: input.override,
          localPath: resolveLocalFilePath(input.localPath, ctx),
        },
        signal,
      ),
    move_path: (input, _ctx, signal) => client.movePath(input, signal),
    copy_path: (input, _ctx, signal) => client.copyPath(input, signal),
    delete_path: (input, _ctx, signal) => client.deletePath(input.path, signal),
    create_share: (input, _ctx, signal) => client.createShare(input, signal),
    delete_share: (input, _ctx, signal) => client.deleteShare(input.hash, signal),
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
          let combined;
          try {
            ensureAvailable();
            if (!readOnly && config.readOnly) {
              return formatToolError(
                new Error("FileBrowser 插件当前处于只读模式，已拒绝写入操作。"),
              );
            }
            combined = requestSignal(signal);
            const data = await spec.run(input || {}, context || {}, combined);
            combined.throwIfAborted();
            return formatToolResult(data, {
              overflowError: "结果过大，请缩小目录范围或分页读取。",
            });
          } catch (error) {
            if (combined?.reason?.name === "TimeoutError" || error?.name === "TimeoutError")
              return formatToolError(
                new Error(
                  readOnly
                    ? "操作超时，请缩小范围或调整超时。"
                    : "操作超时，结果未确认，请先核对实际状态。",
                ),
              );
            return formatToolError(error);
          }
        },
      };
    }),
  );

  const buildStatus = () => ({
    configured: bound() && !invalid,
    bound: bound(),
    credentialRevision: revision(),
    hasCredentials: hasCredentials(),
    username: credentials.username,
    password: credentials.password,
    credentialSummary: hasCredentials() ? `${credentials.username}（密码已安全保存）` : "",
    instanceUrl: config.instanceUrl,
    rootPrefix: config.rootPrefix,
    readOnly: config.readOnly,
    connection: { ...connection },
    tools: agentTools.describeTools(config.readOnly),
  });

  const businessState = () => {
    if (!config.instanceUrl) return "未配置 FileBrowser 服务地址";
    if (invalid) return invalid;
    if (!hasCredentials()) return "未配置登录凭据";
    if (!bound()) return "请确认凭据是否用于当前实例";
    if (connection.state === "connected") {
      const suffix = config.readOnly ? "（只读）" : "";
      return `已连接 ${config.instanceUrl}${connection.user ? ` · ${connection.user}` : ""}${suffix}`;
    }
    if (connection.state === "error") return `连接异常：${connection.error.slice(0, 60)}`;
    return `已配置 ${config.instanceUrl}${config.readOnly ? "（只读）" : ""}`;
  };

  const operation = (name, action) => ({
    ...filebrowserOperations[name],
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
      setCredentials: operation("setCredentials", (input, signal) =>
        changeCredentials(input, signal, false),
      ),
      clearCredentials: operation("clearCredentials", (input, signal) =>
        changeCredentials(input, signal, true),
      ),
      testConnection: operation("testConnection", async (_input, signal) => {
        const id = ++probe;
        const active = requestSignal(signal);
        const started = Date.now();
        try {
          const user = await client.testLogin(active);
          active.throwIfAborted();
          if (id !== probe) throw new Error("已有更新的连接检测。");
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
          if (id !== probe || signal.aborted) throw error;
          const message =
            active.reason?.name === "TimeoutError"
              ? "登录或根目录检查超时。"
              : redactSensitive(error instanceof Error ? error.message : String(error));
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
      client.clearToken();
      lifecycle.abort();
    },
  };
}
