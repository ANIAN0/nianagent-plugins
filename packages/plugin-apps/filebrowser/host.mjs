import { toolSpecifications, READ_ONLY_TOOLS, DESTRUCTIVE_TOOLS } from "./tool-catalog.mjs";
import {
  createToolRegistry,
  resolveLocalFilePath,
  formatToolResult,
  formatToolError,
} from "@moon/plugin-app-kit/tools.mjs";
import { redactSensitive } from "@moon/plugin-app-kit/redact.mjs";
import { createFileBrowserClient, normalizeRootPrefix } from "./client.mjs";
import { filebrowserOperations } from "./contract.mjs";

export async function activate(host) {
  const config = {
    instanceUrl: String(host.configuration?.instanceUrl || "").trim(),
    rootPrefix: normalizeRootPrefix(host.configuration?.rootPrefix || "/"),
    defaultShareExpires: Number(host.configuration?.defaultShareExpires) || 24,
    defaultShareUnit: host.configuration?.defaultShareUnit || "hours",
    timeoutSeconds: Number(host.configuration?.timeoutSeconds) || 60,
    readOnly: Boolean(host.configuration?.readOnly),
  };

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
    username: typeof saved?.username === "string" ? saved.username.trim() : "",
    password: typeof saved?.password === "string" ? saved.password : "",
  };
  const hasCredentials = () => Boolean(credentials.username && credentials.password);

  let closed = false;
  let frozen = false;
  const lifecycle = new AbortController();
  let connection = {
    state: config.instanceUrl && hasCredentials() ? "unknown" : "unconfigured",
    user: null,
    checkedAt: null,
    error: "",
  };

  const client = createFileBrowserClient({
    getConfig: () => config,
    getCredentials: () => credentials,
  });

  const ensureAvailable = () => {
    host.scope.guard();
    if (closed) throw new Error("FileBrowser 插件已停用。");
    if (frozen) throw new Error("Moon 正在维护，FileBrowser 插件暂不接受新请求。");
  };

  const runners = {
    list_dir: (input, _ctx, signal) => client.listDir(input.path || "/", signal),
    get_info: (input, _ctx, signal) => client.getInfo(input.path, signal),
    tree: (input, _ctx, signal) => client.tree(input, signal),
    read_text_file: (input, _ctx, signal) => client.readTextFile(input.path, signal),
    search_files: (input, _ctx, signal) => client.searchFiles(input, signal),
    list_shares: (input, _ctx, signal) => client.listShares(input.path, signal),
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
              return formatToolError(
                new Error("FileBrowser 插件当前处于只读模式，已拒绝写入操作。"),
              );
            }
            const combined = signal
              ? AbortSignal.any([lifecycle.signal, signal])
              : lifecycle.signal;
            const data = await spec.run(input || {}, context || {}, combined);
            return formatToolResult(data);
          } catch (error) {
            return formatToolError(error);
          }
        },
      };
    }),
  );

  const buildStatus = () => ({
    configured: Boolean(config.instanceUrl && hasCredentials()),
    hasCredentials: hasCredentials(),
    username: credentials.username,
    password: credentials.password,
    credentialSummary: hasCredentials() ? `${credentials.username}（密码已安全保存）` : "",
    instanceUrl: config.instanceUrl,
    rootPrefix: config.rootPrefix,
    readOnly: config.readOnly,
    connection: { ...connection },
    tools: toolSpecs.map((spec) => {
      const readOnly = READ_ONLY_TOOLS.has(spec.name);
      return {
        name: spec.name,
        description: spec.description,
        effect: readOnly ? "read" : "write",
        destructive: DESTRUCTIVE_TOOLS.has(spec.name),
        enabled: readOnly || !config.readOnly,
      };
    }),
  });

  const businessState = () => {
    if (!config.instanceUrl) return "未配置 FileBrowser 服务地址";
    if (!hasCredentials()) return "未配置登录凭据";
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
      setCredentials: operation("setCredentials", async (input, signal) => {
        const username = String(input.username || "").trim();
        const password = String(input.password || "");
        if (!username || !password) throw new Error("用户名和密码均不能为空。");
        await host.secrets.setGroup("default", { username, password }, { signal });
        credentials = { username, password };
        client.clearToken();
        connection = {
          state: config.instanceUrl ? "unknown" : "unconfigured",
          user: null,
          checkedAt: null,
          error: "",
        };
        host.emit?.("status-changed", { reason: "credentials-updated" });
        return buildStatus();
      }),
      clearCredentials: operation("clearCredentials", async () => {
        await host.secrets.deleteGroup("default", "credentials.json");
        credentials = { username: "", password: "" };
        client.clearToken();
        connection = {
          state: "unconfigured",
          user: null,
          checkedAt: null,
          error: "",
        };
        host.emit?.("status-changed", { reason: "credentials-cleared" });
        return buildStatus();
      }),
      testConnection: operation("testConnection", async (_input, signal) => {
        const started = Date.now();
        try {
          const user = await client.testLogin(signal);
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
      client.clearToken();
      lifecycle.abort();
    },
  };
}
