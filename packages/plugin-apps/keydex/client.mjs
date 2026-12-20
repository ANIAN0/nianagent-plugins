import { redactSensitive } from "@moon/plugin-app-kit/redact.mjs";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

const project = "/api/modules/project/projects/[^/]+/";
const reads = {
  GET: [
    "/api/modules/(identity/status|project/auth/status|project/projects/options|kb/spaces|notice/notices)",
    project +
      "(issue-lookups|members|roles|issues/field-metadata|issues/link-candidates|docs/link-candidates|docs/[^/]+|issues/[0-9]+(/(comments|activity))?)",
  ],
  POST: [
    "/api/modules/(project/personal-workbench/items/query|kb/search|kb/spaces/[^/]+/tree|kb/files/[^/]+/read|collaboration/items/query)",
    project + "(issues|iterations|docs|todos|risks|meetings|releases)/query",
  ],
};

export function normalizeBaseUrl(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Keydex 服务地址无效。");
  }
  if (
    !/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/?$/i.test(trimmed) ||
    parsed.port === "0"
  )
    throw new Error("仅支持本机服务根地址，不允许凭据、路径、查询或片段。");
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Keydex 服务地址必须使用 http:// 或 https:// 协议。");
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `出于安全限制，Keydex 插件仅允许连接本机回环地址（127.0.0.1 / localhost），当前为 ${parsed.hostname}。`,
    );
  }
  return `${parsed.protocol}//${parsed.host}`.replace(/\/+$/, "");
}

export function normalizeApiPath(rawPath) {
  const trimmed = String(rawPath || "").trim();
  if (!trimmed) throw new Error("path 不能为空。");
  if (
    /[\x00-\x1f]/.test(trimmed) ||
    /\/\.(?:[/?]|$)/.test(trimmed) ||
    /[\\#]/.test(trimmed) ||
    /%2e/i.test(trimmed) ||
    trimmed.includes("..")
  ) {
    throw new Error("接口路径包含不允许的字符或路径遍历片段。");
  }
  const withLeadingSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  let parsed;
  try {
    parsed = new URL(withLeadingSlash, "http://127.0.0.1");
  } catch {
    throw new Error(`接口路径无效：${trimmed}`);
  }
  if (parsed.origin !== "http://127.0.0.1" || !parsed.pathname.startsWith("/api/")) {
    throw new Error("仅允许访问 /api/ 开头的 Keydex 本地接口路径。");
  }
  for (const segment of parsed.pathname.split("/").slice(2)) {
    const decoded = decodeURIComponent(segment);
    if (/[\\/%?#\x00-\x1f]/.test(decoded) || !decoded.trim() || /^\.{1,2}$/.test(decoded))
      throw new Error("无效的接口路径片段。");
  }
  return parsed.pathname + parsed.search;
}

export function isReadOnlyApiPath(method, path) {
  const pathname = normalizeApiPath(path).split("?")[0];
  return reads[method]?.some((route) => new RegExp("^" + route + "$").test(pathname)) ?? false;
}

function normalizeWinPath(value) {
  return String(value || "")
    .trim()
    .replace(/\//g, "\\")
    .replace(/\\+$/, "")
    .toLowerCase();
}

function parsePortFromCommandLine(commandLine) {
  const text = String(commandLine || "");
  const match = text.match(/--port(?:=|\s+)(\d{2,5})\b/i);
  if (!match) return null;
  const port = Number(match[1]);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

export async function discoverKeydexServer(installDir, signal, exec) {
  if (process.platform !== "win32") {
    throw new Error("自动发现 Keydex 进程仅支持 Windows；请手动填写 Keydex 固定服务地址。");
  }

  const script =
    "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new(); Get-CimInstance Win32_Process -Filter \"Name='agent-server.exe'\" | Select-Object ProcessId, ExecutablePath, CommandLine | ConvertTo-Json -Compress";
  const { stdout, code, stderr } = await exec({
    binary: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-Command", script],
    timeoutMs: 8000,
    maxStdoutBytes: 1024 * 1024,
    signal,
  });
  if (code !== 0) throw new Error(redactSensitive(stderr) || "进程查询失败。");
  const trimmed = String(stdout || "").trim();
  if (!trimmed) {
    throw new Error(
      "未发现正在运行的 Keydex agent-server.exe 进程，请先启动 Keydex 客户端，或在插件配置中手动填写服务地址。",
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error("解析 Keydex 进程信息失败。");
  }

  const list = Array.isArray(parsed) ? parsed : [parsed];
  const candidates = list
    .map((item) => {
      const port = parsePortFromCommandLine(item?.CommandLine);
      if (!port) return null;
      return {
        pid: Number(item?.ProcessId) || null,
        executablePath: String(item?.ExecutablePath || ""),
        baseUrl: `http://127.0.0.1:${port}`,
      };
    })
    .filter(Boolean);

  if (!candidates.length) {
    throw new Error(
      "发现 agent-server.exe 进程但未能识别 --port 监听端口，请在插件配置中手动填写服务地址。",
    );
  }

  const normalizedInstallDir = normalizeWinPath(installDir);
  const matches = normalizedInstallDir
    ? candidates.filter((item) =>
        normalizeWinPath(item.executablePath).startsWith(normalizedInstallDir + "\\"),
      )
    : candidates;
  if (!matches.length) throw new Error("安装目录下未发现 Keydex 服务，请核对目录或填写固定地址。");
  if (matches.length !== 1) throw new Error("发现多个 Keydex 实例，请填写固定服务地址。");
  const { pid, baseUrl } = matches[0];
  return { pid, baseUrl, source: "discovered" };
}

function extractErrorMessage(status, payload, rawText) {
  if (payload && typeof payload === "object") {
    const detail = payload.detail;
    if (typeof detail === "string" && detail.trim()) {
      return `Keydex HTTP ${status}：${detail.trim()}`;
    }
    if (detail && typeof detail === "object") {
      const code = detail.code ? `[${detail.code}] ` : "";
      const message = detail.message || detail.error || "";
      const errors = detail.details?.errors;
      const extra =
        Array.isArray(errors) && errors.length
          ? ` (${errors
              .slice(0, 3)
              .map((item) => {
                const loc = Array.isArray(item?.loc) ? item.loc.join(".") : "";
                return loc ? `${loc}: ${item?.msg || ""}` : item?.msg || "";
              })
              .filter(Boolean)
              .join("; ")})`
          : "";
      if (message || code) {
        return `Keydex HTTP ${status}：${code}${message}${extra}`.trim();
      }
    }
    if (typeof payload.message === "string" && payload.message.trim()) {
      return `Keydex HTTP ${status}：${payload.message.trim()}`;
    }
  }
  const snippet = String(rawText || "")
    .trim()
    .slice(0, 300);
  return snippet ? `Keydex HTTP ${status}：${snippet}` : `Keydex 请求失败（HTTP ${status}）。`;
}

function cleanObject(input) {
  const out = {};
  for (const [key, value] of Object.entries(input || {})) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function buildQueryString(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null) {
          search.append(key, String(item));
        }
      }
    } else {
      search.set(key, String(value));
    }
  }
  const encoded = search.toString();
  return encoded ? `?${encoded}` : "";
}

async function readResponse(response, raw) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > 4 * 1024 * 1024) throw new Error("响应超过 4 MiB，请缩小查询范围或分页读取。");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  let data;
  try {
    data = JSON.parse(text);
  } catch {}
  if (!response.ok) {
    const reason = response.status === 404 ? "接口或资源不存在，请检查模块、版本及资源标识。" : "";
    const error = new Error(
      reason + redactSensitive(extractErrorMessage(response.status, data, text)).slice(0, 500),
    );
    error.status = response.status;
    throw error;
  }
  if (response.status === 204 && raw) return { ok: true, status: 204 };
  if (
    raw &&
    !raw.write &&
    data === undefined &&
    text &&
    !response.headers.get("content-type")?.includes("json")
  )
    return { text };
  if (!data || typeof data !== "object")
    throw new Error("Keydex 未返回有效 JSON 对象，检查服务地址和版本。");
  if (
    data.success === false ||
    data.ok === false ||
    ["failed", "error", "partial"].includes(data.status) ||
    (data.error && !data.state)
  ) {
    const id = data.recovery?.issueId ?? data.data?.id;
    if (data.status === "partial")
      throw new Error(
        "仅部分完成，已创建事项 " + (id ?? "ID 未知") + "，请核对关联情况，勿重复创建。",
      );
    throw new Error(
      redactSensitive(String(data.message || data.error?.message || "Keydex 返回业务失败。")).slice(
        0,
        400,
      ),
    );
  }
  if (
    raw?.write &&
    (response.status === 202 ||
      !(
        data.ok === true ||
        data.success === true ||
        ["succeeded", "ok", "success", 200, 201].includes(data.status) ||
        data.id != null ||
        data.data?.id != null
      ))
  )
    throw new Error("原始接口未返回明确的完成状态。");
  return data;
}

async function withOptional(signal, required, extras) {
  const entries = Object.entries(extras).filter(([, promise]) => promise);
  const [result, optional] = await Promise.all([
    required,
    Promise.allSettled(entries.map(([, promise]) => promise)),
  ]);
  signal.throwIfAborted();
  const warnings = [];
  const fields = {};
  optional.forEach((item, index) => {
    const key = entries[index][0];
    if (item.status === "fulfilled") fields[key] = item.value;
    else warnings.push(key + " 获取失败，" + item.reason.message);
  });
  return { result, fields, ...(warnings.length ? { incomplete: true, warnings } : {}) };
}

export function projectPage(projects, { offset = 0, limit = 100 } = {}) {
  if (!Array.isArray(projects)) throw new Error("未取得项目清单，请检查 PM 登录状态。");
  const items = projects.slice(offset, offset + limit);
  return {
    projects: items,
    total: projects.length,
    offset,
    nextOffset: offset + items.length < projects.length ? offset + items.length : null,
  };
}

function confirmed(result, expected) {
  if (
    result?.status !== "succeeded" ||
    !Number.isSafeInteger(result.data?.id) ||
    result.data.id <= 0 ||
    (expected !== undefined && result.data.id !== expected)
  )
    throw new Error("写入结果未确认，请核对实际记录，勿重复提交。");
  return result;
}

// One endpoint and deadline per invocation, including optional reads and follow-up writes.
export function createKeydexClient({ config, exec }) {
  let lastTarget;
  return function session(parent) {
    const timeoutMs = config.timeoutSeconds * 1000;
    const signal = AbortSignal.any([parent, AbortSignal.timeout(timeoutMs)]);
    // Keep part of the shared deadline for returning primary data when optional calls time out.
    const optionalSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(Math.floor(timeoutMs * 0.9)),
    ]);
    let endpointPromise;
    const resolveEndpoint = () =>
      (endpointPromise ??= (async () => {
        const baseUrl = normalizeBaseUrl(config.baseUrl);
        return baseUrl
          ? { baseUrl, source: "configured", pid: null }
          : discoverKeydexServer(config.installDir, signal, exec);
      })());
    const request = async (
      method,
      rawPath,
      { query, body, write = false, schema = false, raw = false, optional = false } = {},
    ) => {
      const path = schema ? "/openapi.json" : normalizeApiPath(rawPath);
      const endpoint = await resolveEndpoint();
      const url = new URL(path, endpoint.baseUrl);
      if (query)
        for (const [key, value] of new URLSearchParams(buildQueryString(query).slice(1)))
          url.searchParams.append(key, value);
      if (write && config.readOnly) throw new Error("只读模式拒绝写入。");
      signal.throwIfAborted();
      try {
        const response = await fetch(url, {
          method,
          redirect: "manual",
          signal: optional || schema ? optionalSignal : signal,
          headers: {
            Accept: "application/json",
            ...(body !== undefined && { "Content-Type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return await readResponse(response, raw ? { write } : null);
      } catch (error) {
        if (write && ![400, 401, 403, 404, 405, 422].includes(error.status))
          throw new Error("写入结果未完全确认，请先核对实际记录，勿重复提交。" + error.message);
        throw error;
      }
    };
    const pmStatus = async (optional = false) => {
      const pm = await request("GET", "/api/modules/project/auth/status", { optional });
      if (typeof pm.state !== "string" || !pm.state) throw new Error("PM 状态响应不符合接口契约。");
      return pm;
    };
    const target = async (pm) => {
      const { baseUrl, pid } = await resolveEndpoint();
      return JSON.stringify([baseUrl, pid, pm.state, pm.user?.userId ?? pm.user?.username]);
    };
    let pinned;
    async function checkTarget(requirePM) {
      const pm = await pmStatus().catch(async (error) => {
        if (requirePM || error.status !== 404) throw error;
        const identity = await request("GET", "/api/modules/identity/status");
        if (!identity.user && !identity.state) throw new Error("无法确认 Keydex 身份。");
        return {
          state: "identity:" + identity.state,
          user: { userId: identity.user?.id ?? identity.user?.display_name },
        };
      });
      if (requirePM && (pm.state !== "SIGNED_IN" || !(pm.user?.userId || pm.user?.username)))
        throw new Error("请先在 Keydex 登录 PM 并核对账号。");
      const current = await target(pm);
      if ((pinned && pinned !== current) || (lastTarget && lastTarget !== current))
        throw new Error("实例或账号已变化，请重新探测连接并核对目标。");
      pinned = lastTarget = current;
    }
    const mutate = async (method, path, body, expected) => {
      await checkTarget(true);
      const result = confirmed(await request(method, path, { body, write: true }), expected);
      if (body.toStateId !== undefined && result.data.stateId !== body.toStateId)
        throw new Error("未确认目标状态，请先查询工单，勿重复流转。");
      return result;
    };
    const contract = async () => {
      try {
        return await request("GET", "", { schema: true });
      } catch {
        signal.throwIfAborted();
        return undefined;
      }
    };
    return {
      async getStatus(probe = false) {
        const endpoint = await resolveEndpoint();
        const [identity, auth, schema] = await Promise.allSettled([
          request("GET", "/api/modules/identity/status", { optional: true }).then((value) => {
            if (!value.state && !value.user && typeof value.logged_in !== "boolean")
              throw new Error("身份接口格式不匹配");
            return value;
          }),
          pmStatus(true),
          contract(),
        ]);
        signal.throwIfAborted();
        if (identity.status === "rejected" && auth.status === "rejected")
          throw new Error(
            "身份接口和 PM 均不可用。" + identity.reason.message + " " + auth.reason.message,
          );
        const warnings = [];
        if (identity.status === "rejected")
          warnings.push("身份接口不可用，" + identity.reason.message);
        if (auth.status === "rejected") {
          warnings.push("PM 不可用，" + auth.reason.message);
          if (probe && auth.reason.status === 404 && identity.value) {
            lastTarget = await target({
              state: "identity:" + identity.value.state,
              user: { userId: identity.value.user?.id ?? identity.value.user?.display_name },
            });
          }
        } else {
          const current = await target(auth.value);
          if (!lastTarget || probe) lastTarget = current;
          else if (lastTarget !== current)
            warnings.push("实例或账号已变化，请在 Moon 重新探测后再写入");
          if (auth.value.error)
            warnings.push("PM 登录异常，" + (auth.value.error.message || auth.value.state));
        }
        const paths = schema.value?.paths;
        if (paths && typeof paths === "object") {
          for (const [name, path] of Object.entries({
            知识库: "kb/search",
            协作: "collaboration/items/query",
            通知: "notice/notices",
            个人工作台: "project/personal-workbench/items/query",
            迭代: "project/projects/{project_key}/iterations/query",
            项目文档: "project/projects/{project_key}/docs/query",
            项目成员: "project/projects/{project_key}/members",
          }))
            if (!Object.hasOwn(paths, "/api/modules/" + path))
              warnings.push("当前接口目录未提供" + name);
        } else warnings.push("无法核对服务接口目录，其他模块可用性未知");
        return {
          endpoint,
          warnings,
          identity: identity.value ?? { state: "error", error: identity.reason.message },
          pmAuth: auth.value ?? { state: "ERROR", error: auth.reason.message },
        };
      },

      async pmListProjects(input) {
        const pm = await pmStatus();
        if (pm.state !== "SIGNED_IN") throw new Error("PM 未登录或不可用，" + pm.state);
        const current = await target(pm);
        if (lastTarget && lastTarget !== current)
          throw new Error("实例或账号已变化，请在 Moon 重新探测连接。");
        lastTarget = current;
        if (Array.isArray(pm.projects)) return projectPage(pm.projects, input);
        const list = await request("GET", "/api/modules/project/projects/options");
        return projectPage(list.projects ?? list.items ?? list, input);
      },

      pmQueryWorkbench(input) {
        const body = cleanObject({
          stateCategory: input.stateCategory || "doing",
          keyword: input.keyword,
          projectKeys: input.projectKeys,
          itemTypes: input.itemTypes,
          issueTypes: input.issueTypes,
          priorities: input.priorities,
          dueDateFrom: input.dueDateFrom,
          dueDateTo: input.dueDateTo,
          page: input.page ?? 1,
          // Keydex personal workbench API strictly requires pageSize === 50.
          pageSize: 50,
        });
        return request("POST", "/api/modules/project/personal-workbench/items/query", {
          body,
        });
      },

      async pmGetProjectMetadata(input) {
        const projectKey = encodeURIComponent(String(input.projectKey).trim());
        const includeMembers = input.includeMembers !== false;
        const includeFieldMetadata = Boolean(input.includeFieldMetadata);
        const base = "/api/modules/project/projects/" + projectKey;
        const { result, fields, ...info } = await withOptional(
          signal,
          request("GET", base + "/issue-lookups"),
          {
            members: includeMembers && request("GET", base + "/members", { optional: true }),
            fieldMetadata:
              includeFieldMetadata &&
              request("GET", base + "/issues/field-metadata", { optional: true }),
          },
        );
        return { projectKey: input.projectKey, lookups: result, ...fields, ...info };
      },

      async pmQueryIssues(input) {
        if (input.filters?.some((item) => ["gte", "lte"].includes(item.operator))) {
          const schema = await contract();
          const operators =
            schema?.components?.schemas?.FilterCondition?.properties?.operator?.enum;
          if (operators && input.filters.some((item) => !operators.includes(item.operator)))
            throw new Error("当前服务不支持该筛选运算符，请使用 between 等已提供的条件。");
        }
        const projectKey = encodeURIComponent(String(input.projectKey).trim());
        const body = cleanObject({
          keyword: input.keyword,
          filters: input.filters,
          sorts: input.sorts?.map(({ field, direction, order }) => {
            if (!(order || direction) || (order && direction && order !== direction))
              throw new Error("排序须指定一致的 order。");
            return { field, order: order ?? direction };
          }),
          page: input.page ?? 1,
          pageSize: input.pageSize ?? 20,
        });
        return request("POST", `/api/modules/project/projects/${projectKey}/issues/query`, {
          body,
        });
      },

      async pmGetIssue(input) {
        const projectKey = encodeURIComponent(String(input.projectKey).trim());
        const issueId = encodeURIComponent(String(input.issueId).trim());
        const base = "/api/modules/project/projects/" + projectKey + "/issues/" + issueId;
        const { result, fields, ...info } = await withOptional(signal, request("GET", base), {
          comments: input.includeComments && request("GET", base + "/comments", { optional: true }),
          activity: input.includeActivity && request("GET", base + "/activity", { optional: true }),
        });
        return { issue: result, ...fields, ...info };
      },

      pmQueryIterations(input) {
        const projectKey = encodeURIComponent(String(input.projectKey).trim());
        const body = cleanObject({
          keyword: input.keyword,
          includeArchived: input.includeArchived ?? false,
          page: input.page ?? 1,
          pageSize: input.pageSize ?? 20,
        });
        return request("POST", `/api/modules/project/projects/${projectKey}/iterations/query`, {
          body,
        });
      },

      pmQueryDocs(input) {
        const projectKey = encodeURIComponent(String(input.projectKey).trim());
        const body = cleanObject({
          keyword: input.keyword,
          folderId: input.folderId,
          tagId: input.tagId,
          iterationId: input.iterationId,
          page: input.page ?? 1,
          pageSize: input.pageSize ?? 20,
        });
        return request("POST", `/api/modules/project/projects/${projectKey}/docs/query`, {
          body,
        });
      },

      pmGetDoc(input) {
        const projectKey = encodeURIComponent(String(input.projectKey).trim());
        const docId = encodeURIComponent(String(input.docId).trim());
        return request("GET", `/api/modules/project/projects/${projectKey}/docs/${docId}`);
      },

      pmQueryAffairs(input) {
        const projectKey = encodeURIComponent(String(input.projectKey).trim());
        const kind = String(input.kind);
        const body = cleanObject({
          keyword: input.keyword,
          iterationId: input.iterationId,
          statuses: input.statuses,
          status: input.status,
          priority: input.priority,
          level: input.level,
          assigneeUserId: input.assigneeUserId,
          meetingType: input.meetingType,
          versionNo: input.versionNo,
          issueId: input.issueId,
          page: input.page ?? 1,
          pageSize: input.pageSize ?? 30,
        });
        return request("POST", `/api/modules/project/projects/${projectKey}/${kind}/query`, {
          body,
        });
      },

      async pmCreateIssue({ projectKey, ...input }) {
        const base =
          "/api/modules/project/projects/" + encodeURIComponent(projectKey.trim()) + "/issues";
        const schema = Object.keys(input).some(
          (key) => !["issueType", "title", "iterationId", "priority", "parentId"].includes(key),
        )
          ? await contract()
          : undefined;
        const route = "/api/modules/project/projects/{project_key}/issues";
        const model =
          schema?.paths?.[route]?.post?.requestBody?.content?.["application/json"]?.schema;
        const properties =
          model?.properties ??
          schema?.components?.schemas?.[model?.$ref?.split("/").pop()]?.properties;
        const create = { ...input };
        const steps = [];
        // Prefer a single native request when advertised. Split only fields with an exact equivalent.
        if (properties) {
          const patch = {};
          for (const [key, value] of Object.entries(input)) {
            if (Object.hasOwn(properties, key)) continue;
            delete create[key];
            if (["assigneeUserId", "endDate"].includes(key)) patch[key] = value;
            else if (key === "contentText")
              steps.push(["正文", "PUT", "/content", { contentText: value }]);
            else throw new Error("当前 Keydex 创建接口不支持字段 " + key + "，未创建事项。");
          }
          if (Object.keys(patch).length) steps.unshift(["属性", "PATCH", "", patch]);
          for (const [label, method, suffix] of steps)
            if (!schema.paths[route + "/{issue_id}" + suffix]?.[method.toLowerCase()])
              throw new Error("当前 Keydex 不支持写入" + label + "，未创建事项。");
        }
        let result = await mutate("POST", base, create);
        const id = result.data.id;
        const completed = [];
        for (const [label, method, suffix, body] of steps) {
          try {
            result = await mutate(method, base + "/" + id + suffix, body, id);
            completed.push(label);
          } catch (error) {
            throw new Error(
              "事项 " +
                id +
                " 已创建，已补充 " +
                (completed.join("、") || "无") +
                "，请核对" +
                label +
                "及后续字段，勿重复创建。" +
                error.message,
            );
          }
        }
        return steps.length ? { ...result, completed } : result;
      },

      pmUpdateIssue({ projectKey, issueId, ...body }) {
        if (!Object.keys(body).length) throw new Error("请至少指定一个要修改的字段。");
        return mutate(
          "PATCH",
          "/api/modules/project/projects/" +
            encodeURIComponent(projectKey.trim()) +
            "/issues/" +
            issueId,
          body,
          issueId,
        );
      },

      pmTransitionIssue({ projectKey, issueId, toStateId }) {
        return mutate(
          "POST",
          "/api/modules/project/projects/" +
            encodeURIComponent(projectKey.trim()) +
            "/issues/" +
            issueId +
            "/transition",
          { toStateId },
          issueId,
        );
      },

      pmAddIssueComment({ projectKey, issueId, ...body }) {
        if (!body.contentText.trim()) throw new Error("评论不能为空。");
        return mutate(
          "POST",
          "/api/modules/project/projects/" +
            encodeURIComponent(projectKey.trim()) +
            "/issues/" +
            issueId +
            "/comments",
          body,
        );
      },

      kbListSpaces() {
        return request("GET", "/api/modules/kb/spaces");
      },

      kbSearch(input) {
        const body = cleanObject({
          query: input.query,
          space_id: input.spaceId,
        });
        return request("POST", "/api/modules/kb/search", { body });
      },

      kbGetTree(input) {
        const spaceId = encodeURIComponent(String(input.spaceId).trim());
        return request("POST", `/api/modules/kb/spaces/${spaceId}/tree`, {
          body: {},
        });
      },

      kbReadFile(input) {
        const nodeId = encodeURIComponent(String(input.nodeId).trim());
        const body = cleanObject({
          offset: input.offset ?? 0,
          limit: input.limit ?? 200,
        });
        return request("POST", `/api/modules/kb/files/${nodeId}/read`, {
          body,
        });
      },

      collaborationQueryItems(input) {
        const body = cleanObject({
          keyword: input.keyword,
          space_key: input.spaceKey,
          status: input.status,
          page: input.page,
          page_size: input.pageSize,
        });
        return request("POST", "/api/modules/collaboration/items/query", {
          body,
        });
      },

      noticeList(input) {
        return request("GET", "/api/modules/notice/notices", {
          query: {
            cursor: input.cursor ?? 0,
            limit: input.limit ?? 20,
            unread_only: input.unreadOnly ?? false,
          },
        });
      },

      apiRead(input) {
        const method = String(input.method || "GET").toUpperCase();
        const path = normalizeApiPath(input.path);
        if (!isReadOnlyApiPath(method, path))
          throw new Error("该方法和路径未登记为只读接口。请核对 Keydex 接口及权限。");
        if (method === "GET" && input.body !== undefined)
          throw new Error("GET 请使用 query 传参。");
        return request(method, path, {
          raw: true,
          query: input.query,
          body: input.body,
        });
      },

      async apiWrite(input) {
        const method = String(input.method || "POST").toUpperCase();
        if (!["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
          throw new Error(`api_write 不支持方法 ${method}。`);
        }
        const path = normalizeApiPath(input.path);
        await checkTarget(false);
        return request(method, path, {
          raw: true,
          write: true,
          query: input.query,
          body: input.body,
        });
      },
    };
  };
}
