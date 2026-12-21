import { open } from "node:fs/promises";
import { basename } from "node:path";
import { saveDownload } from "@moon/plugin-app-kit/download-file.mjs";
import { redactSensitive } from "@moon/plugin-app-kit/redact.mjs";

export function normalizeBaseUrl(raw) {
  const text = String(raw || "").trim();
  if (!text) throw new Error("尚未配置 Memos 服务地址，请先在插件页填写。");
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error("Memos 服务地址格式无效，请使用完整的 http(s):// 地址。");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    throw new Error("Memos 服务地址仅支持 http:// 或 https:// 协议。");
  if (parsed.username || parsed.password || /[?#]/.test(text))
    throw new Error("服务地址不能包含用户名、密码、查询参数或片段。");
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

export function normalizeMemoId(id) {
  const text = String(id || "").trim();
  if (!text) throw new Error("memoId 不能为空。");
  return text.startsWith("memos/") ? text : `memos/${text}`;
}

export function normalizeAttachmentId(id) {
  const text = String(id || "").trim();
  if (!text) throw new Error("attachmentId 不能为空。");
  return text.startsWith("attachments/") ? text : `attachments/${text}`;
}

function escapeFilterLiteral(text) {
  return String(text || "")
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"');
}

const modernPrefix = "/api";
const legacyPrefix = "/api/v1";

function authenticatedUser(data) {
  const user = data?.user ?? data;
  if (typeof user?.username !== "string" || !user.username)
    throw new Error("Memos 连接检测未返回已认证用户。");
  return { username: user.username, name: user.name };
}

function memoPage(data) {
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new Error("Memos 列表响应格式无效，请检查 API 兼容性。");
  if (data.memos !== undefined && !Array.isArray(data.memos))
    throw new Error("Memos 列表响应缺少 memos 数组，请检查 API 兼容性。");
  return data.memos === undefined ? { ...data, memos: [] } : data;
}

function isJson(response) {
  return /^application\/(?:json|[^;]+\+json)(?:\s*;|$)/i.test(
    response.headers.get("content-type") || "",
  );
}

function resourcePath(name) {
  const separator = name.indexOf("/");
  const id = name.slice(separator + 1);
  if (!id || id === "." || id === ".." || /[/\\]/.test(id)) throw new Error("Memos 资源 ID 无效。");
  return `/${name.slice(0, separator)}/${encodeURIComponent(id)}`;
}

async function readJson(response, action) {
  if (!isJson(response)) {
    await response.body?.cancel();
    throw new Error(`Memos ${action}返回非 JSON 响应，请检查实例地址与反向代理。`);
  }
  return response.json().catch((cause) => {
    if (cause?.name !== "SyntaxError") throw cause;
    throw new Error(`Memos ${action}返回无效 JSON。`, { cause });
  });
}

async function httpError(response, action, token) {
  const { status } = response;
  let detail = "";
  if (isJson(response)) {
    const payload = await response.json().catch(() => null);
    if (typeof payload?.message === "string")
      detail = `：${redactSensitive(payload.message.replaceAll(token, "[已隐藏]")).slice(0, 300)}`;
  } else {
    await response.body?.cancel();
  }
  if (status === 401 || status === 403)
    return Object.assign(
      new Error(`Memos ${action}身份验证或授权失败（HTTP ${status}）${detail}`),
      { status },
    );
  if (status === 410)
    return new Error(
      `Memos ${action}路由已停用（HTTP 410），请核对实例版本与反向代理路由${detail}`,
    );
  if (status >= 300 && status < 400)
    return new Error(`Memos ${action}收到重定向（HTTP ${status}），请配置直接可达的实例地址。`);
  if (status === 404 && isJson(response))
    return new Error(`Memos ${action}未找到目标资源（HTTP 404）${detail}`);
  if (status === 404)
    return new Error(`Memos ${action}路由不存在（HTTP 404），请检查实例地址与反向代理。`);
  return new Error(`Memos ${action}失败（HTTP ${status}）${detail}`);
}

function rejectTags(tags) {
  if (tags !== undefined)
    throw new Error("Memos 从 Markdown 正文提取标签，请在 content 中使用 #标签。");
}

function jsonBody(method, payload) {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  };
}

export function createMemosClient({ config, getToken, onAuthFailure }) {
  let cached;
  const invalidate = () => {
    cached?.controller.abort();
    cached = undefined;
  };
  const execute = async (signal, action, run) => {
    const baseUrl = normalizeBaseUrl(config.instanceUrl);
    const token = getToken();
    if (!token) throw new Error("尚未配置 Memos Access Token，请先在插件页保存凭据。");

    const timeoutMs = Math.min(Math.max(Number(config.timeoutSeconds) || 30, 5), 120) * 1000;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    const send = async (path, options = {}, active = combined) => {
      active.throwIfAborted();
      try {
        return await fetch(`${baseUrl}${path}`, {
          ...options,
          headers: { Authorization: `Bearer ${token}`, ...options.headers },
          signal: active,
          redirect: options.redirect || "manual",
        });
      } catch (cause) {
        active.throwIfAborted();
        throw new Error(`无法连接 Memos 服务（${baseUrl}）。`, { cause });
      }
    };

    const probe = async (active) => {
      const outcomes = [];
      // Discover the API through the same authenticated read used by connection checks.
      for (const prefix of [modernPrefix, legacyPrefix]) {
        const response = await send(`${prefix}/auth/me`, {}, active);
        if (
          response.status === 404 ||
          response.status === 410 ||
          (response.ok && !isJson(response))
        ) {
          outcomes.push(`${prefix} HTTP ${response.status}${response.ok ? " 非 JSON" : ""}`);
          await response.body?.cancel();
          continue;
        }
        if (!response.ok) throw await httpError(response, "连接检测", token);
        const user = authenticatedUser(await readJson(response, "连接检测"));
        return { prefix, user, commentsField: prefix === legacyPrefix ? "memos" : undefined };
      }
      throw new Error(
        `无法访问 Memos 身份接口（${outcomes.join("、")}），请检查实例地址与反向代理。`,
      );
    };

    try {
      combined.throwIfAborted();
      const probing = !cached || cached.expires < Date.now();
      if (probing) {
        const entry = {
          expires: Date.now() + 300_000,
          controller: new AbortController(),
          waiting: 0,
        };
        entry.promise = probe(
          AbortSignal.any([entry.controller.signal, AbortSignal.timeout(timeoutMs)]),
        ).catch((error) => {
          if (cached === entry) invalidate();
          throw error;
        });
        cached = entry;
      }
      const current = cached;
      // A cancelled subscriber must not cancel another request's API probe.
      let contract;
      current.waiting++;
      const aborted = Promise.withResolvers();
      const stop = () => aborted.reject(combined.reason);
      combined.addEventListener("abort", stop, { once: true });
      try {
        combined.throwIfAborted();
        contract = await Promise.race([current.promise, aborted.promise]);
      } finally {
        combined.removeEventListener("abort", stop);
        current.waiting--;
        if (!contract && !current.waiting && cached === current) invalidate();
      }
      combined.throwIfAborted();
      const request = async (path, options) => {
        const response = await send(path, options);
        if (
          current === cached &&
          (response.status === 404 ||
            response.status === 410 ||
            (response.ok &&
              path.startsWith(contract.prefix + "/") &&
              response.status !== 204 &&
              !isJson(response)))
        )
          invalidate();
        if (!response.ok) {
          const error = await httpError(response, action, token);
          throw Object.assign(error, { status: response.status });
        }
        return response;
      };
      const json = async (path, options) =>
        readJson(await request(contract.prefix + path, options), action);
      // Only list/comment operations need to distinguish unified and dedicated comments.
      const commentField = async () => {
        if (contract.commentsField !== undefined) return contract.commentsField;
        const params = new URLSearchParams({ pageSize: "1", filter: "parent == null" });
        try {
          memoPage(await json(`/memos?${params}`));
          contract.commentsField = null;
        } catch (error) {
          if (![400, 422].includes(error.status)) throw error;
          // Confirm the list route works without the filter before selecting the older API.
          memoPage(await json("/memos?pageSize=1"));
          contract.commentsField = "comments";
        }
        return contract.commentsField;
      };
      return await run({
        contract,
        signal: combined,
        request,
        json,
        commentField,
        freshUser: probing ? contract.user : undefined,
      });
    } catch (cause) {
      signal?.throwIfAborted();
      if (cause?.status === 401 || cause?.status === 403) {
        invalidate();
        onAuthFailure?.(cause.message);
      }
      if (timeoutSignal.aborted || cause?.name === "TimeoutError")
        throw new Error(`Memos ${action}超时（${timeoutMs / 1000} 秒）。`, {
          cause,
        });
      throw cause;
    }
  };

  return {
    invalidate,
    whoami(signal) {
      return execute(
        signal,
        "连接检测",
        async ({ json, freshUser }) => freshUser ?? authenticatedUser(await json("/auth/me")),
      );
    },

    listMemos({ pageSize, pageToken, filter, sort } = {}, signal) {
      return execute(signal, "列出备忘录", async ({ json, commentField }) => {
        const params = new URLSearchParams();
        const size = pageSize ?? config.defaultPageSize ?? 20;
        if (size > 0) params.set("pageSize", String(size));
        if (pageToken) params.set("pageToken", pageToken);
        if (sort) params.set("orderBy", sort);
        if ((await commentField()) === null)
          params.set("filter", filter ? `parent == null && (${filter})` : "parent == null");
        else if (filter) params.set("filter", filter);
        const data = memoPage(await json(`/memos?${params}`));
        return {
          memos: data.memos,
          ...(data.nextPageToken ? { nextPageToken: data.nextPageToken } : {}),
        };
      });
    },

    searchMemos({ query, pageSize, pageToken }, signal) {
      return this.listMemos(
        {
          pageSize,
          pageToken,
          filter: `content.contains("${escapeFilterLiteral(query)}")`,
        },
        signal,
      );
    },

    async getMemo(memoId, offset, signal) {
      const path = resourcePath(normalizeMemoId(memoId));
      const memo = await execute(signal, "读取备忘录", ({ json }) => json(path));
      const content = redactSensitive(memo.content ?? "");
      if (offset === undefined && JSON.stringify(memo, null, 2).length < 120 * 1024) return memo;
      const start = offset ?? 0;
      if (start > content.length) throw new Error("正文位置越界，请重新读取。");
      let end = Math.min(start + 16000, content.length);
      if (end < content.length && /[\uD800-\uDBFF]/.test(content[end - 1])) end--;
      const part = {
        content: content.slice(start, end),
        offset: start,
        ...(end < content.length && { nextOffset: end }),
      };
      if (JSON.stringify({ ...memo, ...part }, null, 2).length < 120 * 1024)
        return { ...memo, ...part };
      return { name: memo.name, visibility: memo.visibility, metadataOmitted: true, ...part };
    },

    createMemo({ content, visibility, tags }, signal) {
      if (tags?.length) rejectTags(tags);
      const payload = {
        content,
        visibility: visibility || config.defaultVisibility || "PRIVATE",
      };
      return execute(signal, "创建备忘录", ({ json }) => json("/memos", jsonBody("POST", payload)));
    },

    updateMemo({ memoId, content, visibility, tags }, signal) {
      rejectTags(tags);
      const path = resourcePath(normalizeMemoId(memoId));
      const payload = {
        ...(content !== undefined ? { content } : {}),
        ...(visibility !== undefined ? { visibility } : {}),
      };
      const mask = Object.keys(payload);
      if (!mask.length) throw new Error("更新备忘录时至少需要提供 content 或 visibility。");
      return execute(signal, "更新备忘录", ({ json }) =>
        json(`${path}?updateMask=${mask.join(",")}`, jsonBody("PATCH", payload)),
      );
    },

    deleteMemo(memoId, signal) {
      const id = normalizeMemoId(memoId);
      const path = resourcePath(id);
      return execute(signal, "删除备忘录", async ({ request, contract }) => {
        const response = await request(contract.prefix + path, {
          method: "DELETE",
        });
        if (response.status !== 204) await readJson(response, "删除确认");
        return { deleted: true, memoId: id };
      });
    },

    listComments({ memoId, pageSize, pageToken }, signal) {
      const id = normalizeMemoId(memoId);
      const path = resourcePath(id);
      return execute(signal, "列出评论", async ({ json, commentField }) => {
        const query = new URLSearchParams({
          pageSize: String(pageSize ?? config.defaultPageSize ?? 20),
        });
        if (pageToken) query.set("pageToken", pageToken);
        const commentsField = await commentField();
        if (commentsField === null) query.set("filter", `parent == "${escapeFilterLiteral(id)}"`);
        const route = commentsField === null ? "/memos" : `${path}/comments`;
        const data = await json(`${route}?${query}`);
        if (!data || typeof data !== "object" || Array.isArray(data))
          throw new Error("Memos 评论接口未返回评论列表。");
        const rawComments = data[commentsField ?? "memos"];
        if (rawComments !== undefined && !Array.isArray(rawComments))
          throw new Error("Memos 评论接口未返回评论列表。");
        const comments = rawComments ?? [];
        return {
          memoId: id,
          comments,
          ...(data.nextPageToken ? { nextPageToken: data.nextPageToken } : {}),
        };
      });
    },

    createComment({ memoId, content }, signal) {
      const id = normalizeMemoId(memoId);
      const path = resourcePath(id);
      return execute(signal, "创建评论", async ({ json, commentField }) =>
        (await commentField()) === null
          ? json("/memos", jsonBody("POST", { content, visibility: "PRIVATE", parent: id }))
          : json(`${path}/comments`, jsonBody("POST", { content, visibility: "PRIVATE" })),
      );
    },

    listAttachments({ pageSize, pageToken } = {}, signal) {
      const size = pageSize ?? config.defaultPageSize ?? 20;
      const query = new URLSearchParams();
      if (size > 0) query.set("pageSize", String(size));
      if (pageToken) query.set("pageToken", pageToken);
      const suffix = query.size ? `?${query}` : "";
      return execute(signal, "列出附件", async ({ json }) => {
        const data = await json(`/attachments${suffix}`);
        return {
          attachments: Array.isArray(data.attachments) ? data.attachments : [],
          ...(data.nextPageToken ? { nextPageToken: data.nextPageToken } : {}),
        };
      });
    },

    uploadAttachment(localPath, signal) {
      return execute(signal, "上传附件", async ({ json, signal: active }) => {
        const file = await open(localPath, "r").catch(() => {
          throw new Error("本地文件不存在或无法读取。");
        });
        try {
          const info = await file.stat();
          if (!info.isFile() || !Number.isSafeInteger(info.size))
            throw new Error("只能上传大小可确定的常规文件。");
          const prefix = '{"filename":' + JSON.stringify(basename(localPath)) + ',"content":"';
          const suffix = '"}';
          const length = Buffer.byteLength(prefix) + Math.ceil(info.size / 3) * 4 + suffix.length;
          if (!Number.isSafeInteger(length)) throw new Error("文件过大，无法上传。");
          async function* body() {
            yield Buffer.from(prefix);
            let pending = Buffer.alloc(0);
            let bytes = 0;
            for await (const chunk of file.createReadStream({ signal: active, autoClose: false })) {
              bytes += chunk.length;
              if (bytes > info.size) throw new Error("上传期间文件大小发生变化。");
              const data = pending.length ? Buffer.concat([pending, chunk]) : chunk;
              const cut = data.length - (data.length % 3);
              yield Buffer.from(data.toString("base64", 0, cut));
              pending = data.subarray(cut);
            }
            if (bytes !== info.size) throw new Error("上传期间文件大小发生变化。");
            yield Buffer.from(pending.toString("base64") + suffix);
          }
          return await json("/attachments", {
            method: "POST",
            duplex: "half",
            headers: { "Content-Type": "application/json", "Content-Length": String(length) },
            body: body(),
          });
        } finally {
          await file.close();
        }
      });
    },

    downloadAttachment(attachmentId, localPath, signal, override = true) {
      const id = normalizeAttachmentId(attachmentId);
      const path = resourcePath(id);
      return execute(signal, "下载附件", async ({ json, request, signal: active }) => {
        const attachment = await json(path);
        const size = Number(attachment?.size);
        const filename = attachment?.filename;
        if (
          attachment?.name !== id ||
          typeof filename !== "string" ||
          !filename ||
          !/^\d+$/.test(attachment.size) ||
          !Number.isSafeInteger(size)
        )
          throw new Error("Memos 下载附件返回无效的附件元数据。");
        if (attachment.externalLink) throw new Error("Memos 外部链接附件请从原地址下载。");
        const response = await request(`/file${path}/${encodeURIComponent(filename)}`, {
          redirect: "follow",
        });
        const html = /^text\/html(?:;|$)/i.test(response.headers.get("content-type") || "");
        if (
          response.status !== 200 ||
          !response.body ||
          (html && !/^attachment(?:;|$)/i.test(response.headers.get("content-disposition") || ""))
        ) {
          await response.body?.cancel();
          throw new Error("Memos 下载附件未返回完整文件，请检查实例文件路由与反向代理。");
        }
        const bytes = await saveDownload(response.body, localPath, active, size, override);
        return { attachmentId: id, savedPath: localPath, bytes };
      });
    },

    deleteAttachment(attachmentId, signal) {
      const id = normalizeAttachmentId(attachmentId);
      const path = resourcePath(id);
      return execute(signal, "删除附件", async ({ request, contract }) => {
        const response = await request(contract.prefix + path, {
          method: "DELETE",
        });
        if (response.status !== 204) await readJson(response, "删除确认");
        return { deleted: true, attachmentId: id };
      });
    },
  };
}
