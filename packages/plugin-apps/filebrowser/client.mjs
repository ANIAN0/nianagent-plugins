import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { posix } from "node:path";
import { saveDownload } from "@moon/plugin-app-kit/download-file.mjs";
import { redactSensitive } from "@moon/plugin-app-kit/redact.mjs";

const MAX_READ_TEXT_BYTES = 256 * 1024;

export function normalizeBaseUrl(raw) {
  const text = String(raw || "").trim();
  if (!text) throw new Error("尚未配置 FileBrowser 服务地址，请先在插件页填写。");
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error("FileBrowser 服务地址格式无效，请使用完整的 http(s):// 地址。");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    throw new Error("FileBrowser 服务地址仅支持 http:// 或 https:// 协议。");
  if (parsed.username || parsed.password || /[?#]/.test(text))
    throw new Error("服务地址不能包含账号密码、查询参数或片段。");
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

export function normalizeRootPrefix(raw) {
  const text = String(raw ?? "/")
    .trim()
    .replaceAll("\\", "/");
  if (text === "/") return "/";
  if (text.split("/").includes("..") || /[\0-\x1f]/.test(text))
    throw new Error("远程根目录不能包含上级目录或控制字符。");
  const normalized = posix.normalize(text.startsWith("/") ? text : `/${text}`);
  if (normalized === "/" || normalized === ".") throw new Error("如需访问全部目录，请明确填写 /。");
  return normalized.replace(/\/+$/, "");
}

export function resolveRemotePath(rawPath, rootPrefix = "/") {
  const prefix = normalizeRootPrefix(rootPrefix);
  const text = String(rawPath ?? "/")
    .trim()
    .replaceAll("\\", "/");
  const candidate = text ? (text.startsWith("/") ? text : `/${text}`) : "/";
  const segments = candidate.split("/");
  if (/[\0-\x1f]/.test(text) || segments.includes(".."))
    throw new Error("远程路径不允许包含 .. 目录跳转。");
  const normalized = posix.normalize(candidate).replace(/\/+$/, "") || "/";
  if (prefix === "/") return normalized;
  if (normalized === prefix || normalized.startsWith(`${prefix}/`)) return normalized;
  if (normalized === "/") return prefix;
  throw new Error(`远程路径超出允许范围（仅允许访问 ${prefix} 及其子路径）。`);
}

function encodeRemotePath(remotePath, trailingSlash = false) {
  const clean = remotePath === "/" ? "" : remotePath.replace(/^\/+/, "");
  const encoded = clean
    ? `/${clean
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/")}`
    : "/";
  if (trailingSlash && !encoded.endsWith("/")) return `${encoded}/`;
  return encoded;
}

function buildResourceUrl(prefix, remotePath, query, trailingSlash = false) {
  const pathPart = encodeRemotePath(remotePath, trailingSlash);
  const search = query ? query.toString() : "";
  return `${prefix}${pathPart}${search ? `?${search}` : ""}`;
}

function decodeUser(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return payload?.user ?? null;
  } catch {
    return null;
  }
}

function classifyHttpError(action, status, baseUrl) {
  if (status >= 300 && status < 400)
    return new Error("服务返回重定向，请填写可直接访问的实例地址。");
  if (status === 403) return new Error("FileBrowser 拒绝访问，请检查账号权限和根目录。");
  if (status === 401)
    return new Error(`FileBrowser ${action}认证失败（HTTP ${status}），请检查插件页中的账号和密码`);
  if (status === 404) return new Error(`FileBrowser ${action}未找到目标路径（HTTP 404）`);
  if (status === 409)
    return new Error(
      `FileBrowser ${action}发生路径冲突（HTTP 409），如需覆盖请显式传 override: true`,
    );
  if (status >= 500) return new Error(`FileBrowser 服务端异常（HTTP ${status}，实例 ${baseUrl}）`);
  return new Error(`FileBrowser ${action}失败（HTTP ${status}）`);
}

function pageOf(items, offset = 0, limit = 200) {
  const page = [];
  let chars = 0;
  for (const item of items.slice(offset, offset + limit)) {
    const size = JSON.stringify(item, null, 2).length + 100;
    if (chars + size > 90000) break;
    chars += size;
    page.push(item);
  }
  if (!page.length && offset < items.length) throw new Error("单条记录过大，请缩小查询范围。");
  const next = offset + page.length;
  return { page, continuation: next < items.length ? { nextOffset: next } : {} };
}

async function* searchRows(body) {
  if (!body) throw new Error("搜索未返回响应流。");
  let pending = "";
  for await (const chunk of body.pipeThrough(new TextDecoderStream("utf-8", { fatal: true }))) {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop();
    if (pending.length > 65536) throw new Error("搜索结果单行过长。");
    yield* lines;
  }
  if (pending) yield pending;
}

export function createFileBrowserClient({ getConfig, getCredentials, onAuthFailure }) {
  let token = "";
  let loginPending;
  const clearToken = () => {
    token = "";
    loginPending?.controller.abort();
    loginPending = undefined;
  };

  const doFetch = async (action, path, options = {}) => {
    const config = getConfig();
    const baseUrl = normalizeBaseUrl(config.instanceUrl);
    const timeoutMs = Math.min(Math.max(Number(config.timeoutSeconds) || 60, 5), 300) * 1000;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal;

    try {
      return await fetch(`${baseUrl}${path}`, {
        method: options.method || "GET",
        headers: options.headers || {},
        body: options.body,
        duplex: options.duplex,
        signal,
        redirect: "manual",
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      if (timeoutSignal.aborted || error?.name === "TimeoutError")
        throw new Error(`FileBrowser ${action}超时（${timeoutMs / 1000} 秒）：${baseUrl}`, {
          cause: error,
        });
      throw new Error(
        `无法连接 FileBrowser 服务（${baseUrl}）：${redactSensitive(error?.message || "网络错误")}`,
        { cause: error },
      );
    }
  };

  async function failure(action, response, signal) {
    await response.body?.cancel().catch(() => {});
    signal.throwIfAborted();
    const error = classifyHttpError(
      action,
      response.status,
      normalizeBaseUrl(getConfig().instanceUrl),
    );
    if (response.status === 401 || response.status === 403) onAuthFailure(error.message);
    throw error;
  }

  async function login(signal) {
    signal.throwIfAborted();
    const creds = getCredentials();
    if (!creds?.username || !creds.password) throw new Error("请先保存绑定当前实例的账号密码。");
    if (!loginPending) {
      const entry = { controller: new AbortController(), waiting: 0 };
      loginPending = entry;
      entry.promise = (async () => {
        const response = await doFetch("登录", "/api/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: creds.username, password: creds.password }),
          signal: entry.controller.signal,
        });
        entry.controller.signal.throwIfAborted();
        if (!response.ok) return failure("登录", response, entry.controller.signal);
        const jwt = (await response.text()).trim();
        entry.controller.signal.throwIfAborted();
        if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(jwt))
          throw new Error("登录响应无效，请检查实例地址和登录方式。");
        token = jwt;
        return jwt;
      })().finally(() => {
        if (loginPending === entry) loginPending = undefined;
      });
    }
    const entry = loginPending;
    entry.waiting++;
    const aborted = Promise.withResolvers();
    const stop = () => aborted.reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    try {
      return await Promise.race([entry.promise, aborted.promise]);
    } finally {
      signal.removeEventListener("abort", stop);
      if (!--entry.waiting && loginPending === entry) clearToken();
    }
  }

  const authedRequest = async (action, path, options = {}) => {
    const { signal, method = "GET" } = options;
    let jwt = token || (await login(signal));
    signal.throwIfAborted();
    const send = () =>
      doFetch(action, path, {
        ...options,
        body: options.bodyFactory?.() ?? options.body,
        headers: { "X-Auth": jwt, ...options.headers },
      });
    let response;
    try {
      response = await send();
      if (response.status === 401) {
        if (token === jwt) token = "";
        if (method === "GET") {
          await response.body?.cancel();
          jwt = token || (await login(signal));
          signal.throwIfAborted();
          response = await send();
        }
      }
    } catch (error) {
      if (method !== "GET")
        throw new Error(action + "结果未确认，请核对远程状态后再操作。", { cause: error });
      throw error;
    }
    signal.throwIfAborted();
    if (!(options.expectedStatuses || [200]).includes(response.status)) {
      if (response.status === 401 && token === jwt) token = "";
      if (method !== "GET" && (response.status >= 500 || response.status === 408)) {
        await response.body?.cancel();
        throw new Error(action + "结果未确认，请核对远程状态（HTTP " + response.status + "）。");
      }
      return failure(action, response, signal);
    }
    if (method !== "GET" && /^text\/html/i.test(response.headers.get("content-type") || "")) {
      await response.body?.cancel();
      throw new Error(action + "返回网页，结果未确认，请检查反向代理。");
    }
    if (method !== "GET" && !options.jsonResponse) await response.body?.cancel().catch(() => {});
    return response;
  };

  const authedJson = async (action, path, options = {}) => {
    const response = await authedRequest(action, path, { ...options, jsonResponse: true });
    const text = await response.text();
    if (!text.trim()) throw new Error(action + "返回空响应，请核对服务状态。");
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`FileBrowser ${action}返回了非 JSON 响应。`);
    }
  };

  const remote = (rawPath) => resolveRemotePath(rawPath, getConfig().rootPrefix || "/");

  const checkedPath = (path, base = "/") => {
    if (typeof path !== "string" || !path.trim()) throw new Error("文件服务未返回有效路径。");
    if (path !== path.trim()) throw new Error("服务返回的路径包含首尾空白，无法安全定位。");
    const value = path.replaceAll("\\", "/");
    const actual = resolveRemotePath(value.startsWith("/") ? value : base + "/" + value);
    if (
      remote(actual) !== actual ||
      (base !== "/" && actual !== base && !actual.startsWith(base + "/"))
    )
      throw new Error("服务返回的路径超出查询目录。");
    return actual;
  };
  const mutable = (path) => {
    if (typeof path !== "string" || !path.trim()) throw new Error("目标路径不能为空。");
    const target = remote(path);
    if (target === remote("/")) throw new Error("禁止更改受保护的根目录：" + target);
    return target;
  };
  async function metadata(target, signal, checksum = false) {
    const query = checksum ? new URLSearchParams({ checksum: "sha256" }) : undefined;
    const data = await authedJson(
      "读取路径详情",
      buildResourceUrl("/api/resources", target, query),
      { signal },
    );
    if (typeof data?.isDir !== "boolean" || checkedPath(data.path) !== target)
      throw new Error("文件服务返回的路径或类型与请求不符。");
    return data;
  }
  async function listing(target, signal) {
    const data = await metadata(target, signal);
    if (!data.isDir || (data.items != null && !Array.isArray(data.items)))
      throw new Error("目标不是可读取的目录：" + target);
    return {
      path: target,
      isDir: true,
      numDirs: Number(data.numDirs) || 0,
      numFiles: Number(data.numFiles) || 0,
      items: (data.items ?? []).map((item) => {
        const path = checkedPath(item.path, target);
        if (path === target || posix.dirname(path) !== target)
          throw new Error("目录返回了非直接子项。");
        return {
          name: item.name,
          path,
          isDir: Boolean(item.isDir),
          isSymlink: Boolean(item.isSymlink),
          size: Number(item.size) || 0,
          modified: item.modified || "",
          type: item.type || "",
          extension: item.extension || "",
        };
      }),
    };
  }
  async function shares(path, signal) {
    const rows = await authedJson(
      "读取分享",
      path ? buildResourceUrl("/api/share", path) : "/api/shares",
      { signal },
    );
    if (!Array.isArray(rows)) throw new Error("分享列表响应无效。");
    const owner = decodeUser(token)?.id;
    return rows.flatMap((item) => {
      if (!item?.hash || typeof item.path !== "string" || !item.path.startsWith("/")) return [];
      if (remote("/") !== "/" && (!owner || String(item.userID) !== String(owner))) return [];
      let actual;
      try {
        actual = checkedPath(item.path);
      } catch {
        return [];
      }
      if (path && actual !== path) return [];
      const { hash, userID, expire, hasPassword } = item;
      return [{ hash, userID, expire, hasPassword, path: actual }];
    });
  }
  async function confirmChange(target, signal, size) {
    try {
      const info = await metadata(target, signal);
      if (size !== undefined && (info.isDir || info.size !== size)) throw new Error();
      return info;
    } catch {
      throw new Error("写入已发送，但目标状态未确认，请先核对远程路径：" + target);
    }
  }

  return {
    clearToken,

    async testLogin(signal) {
      token = "";
      const jwt = await login(signal);
      const root = await metadata(remote("/"), signal);
      if (!root.isDir) throw new Error("配置的根路径不是目录。");
      return decodeUser(jwt)?.username || getCredentials().username;
    },

    async listDir({ path = "/", offset, limit }, signal) {
      const data = await listing(remote(path), signal);
      const { page, continuation } = pageOf(data.items, offset, limit);
      return { ...data, items: page, total: data.items.length, ...continuation };
    },

    async getInfo(rawPath, signal) {
      const info = await metadata(remote(rawPath), signal, true);
      const {
        path,
        name,
        isDir,
        size,
        modified,
        mode,
        extension,
        type,
        isSymlink,
        checksums,
        numDirs,
        numFiles,
        resolution,
      } = info;
      return {
        path: checkedPath(path),
        name,
        isDir,
        size,
        modified,
        mode,
        extension,
        type,
        isSymlink,
        checksums,
        numDirs,
        numFiles,
        resolution,
      };
    },

    async tree({ path = "/", maxDepth = 3, maxEntries = 200 } = {}, signal) {
      const rootPath = remote(path);
      const depthLimit = Math.min(Math.max(Number(maxDepth) || 3, 1), 6);
      const entryLimit = Math.min(Math.max(Number(maxEntries) || 200, 1), 1000);
      let budget = 80000;
      let count = 0;
      let truncated = false;

      // Expand siblings in bounded groups without queuing the whole remote tree.
      const nodes = [];
      const pending = [{ path: rootPath, depth: 1, children: nodes }];
      const stop = new AbortController();
      const active = AbortSignal.any([signal, stop.signal]);
      try {
        while (pending.length && count < entryLimit && budget > 0) {
          const batch = pending.splice(0, Math.min(4, entryLimit - count));
          const directories = await Promise.all(batch.map(({ path }) => listing(path, active)));
          for (const [index, directory] of directories.entries()) {
            const { depth, children } = batch[index];
            for (const item of directory.items) {
              budget -= JSON.stringify(item).length + 320;
              if (count >= entryLimit || budget < 0) {
                truncated = true;
                break;
              }
              count++;
              const node = { name: item.name, path: item.path, isDir: item.isDir, size: item.size };
              children.push(node);
              if (!item.isDir) continue;
              if (depth >= depthLimit || count >= entryLimit || item.isSymlink) {
                truncated = true;
                continue;
              }
              node.children = [];
              pending.push({ path: item.path, depth: depth + 1, children: node.children });
            }
          }
        }
        truncated ||= pending.length > 0;
      } finally {
        stop.abort();
      }
      return {
        path: rootPath,
        maxDepth: depthLimit,
        totalEntries: count,
        truncated,
        ...(truncated && { hint: "请用 list_dir 分页读取未展开的目录。" }),
        items: nodes,
      };
    },

    async readTextFile(rawPath, signal, offset = 0) {
      const target = remote(rawPath);
      const info = await this.getInfo(target, signal);
      if (info.isDir) throw new Error(`目标路径是目录，无法按文本文件读取：${target}`);
      if (typeof info.size === "number" && info.size > MAX_READ_TEXT_BYTES) {
        throw new Error(
          `文件体积 ${info.size} 字节超过只读文本上限（256 KiB），请改用 download_file 下载后读取。`,
        );
      }
      const response = await authedRequest("读取文本文件", buildResourceUrl("/api/raw", target), {
        signal,
      });
      if (!response.body || !Number.isSafeInteger(info.size)) throw new Error("文本文件响应无效。");
      const chunks = [];
      let bytes = 0;
      for await (const chunk of response.body) {
        bytes += chunk.length;
        if (bytes > MAX_READ_TEXT_BYTES)
          throw new Error("文本超过 256 KiB，请改用 download_file。");
        chunks.push(chunk);
      }
      const buffer = Buffer.concat(chunks);
      if (
        bytes !== info.size ||
        (info.checksums?.sha256 &&
          createHash("sha256").update(buffer).digest("hex") !== info.checksums.sha256)
      )
        throw new Error("文件大小或校验值与元数据不一致，请重新读取。");
      if (buffer.includes(0)) throw new Error("二进制文件请用 download_file 下载。");
      let text;
      try {
        text = redactSensitive(new TextDecoder("utf-8", { fatal: true }).decode(buffer));
      } catch {
        throw new Error("文件不是有效 UTF-8 文本，请下载后按原编码读取。");
      }
      if (offset > text.length) throw new Error("文本位置越界，请从头读取。");
      let end = Math.min(text.length, offset + 16000);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      return {
        path: target,
        bytes,
        offset,
        content: text.slice(offset, end),
        ...(end < text.length && { nextOffset: end }),
      };
    },

    async searchFiles({ query, path = "/", limit = 50, offset = 0 }, signal) {
      const target = remote(path);
      const q = new URLSearchParams({ query });
      const response = await authedRequest("搜索文件", buildResourceUrl("/api/search", target, q), {
        signal,
      });
      if (/text\/html/i.test(response.headers.get("content-type") || "")) {
        await response.body?.cancel();
        throw new Error("搜索返回网页，请检查反向代理。");
      }
      let total = 0;
      let budget = 90000;
      const results = [];
      for await (const line of searchRows(response.body)) {
        signal.throwIfAborted();
        const value = line.trim();
        if (!value || /^(?:event:|id:|retry:|:)/.test(value)) continue;
        const data = value.replace(/^data:\s*/, "");
        if (!data || data === "[DONE]" || data === "ping") continue;
        let row;
        try {
          row = JSON.parse(data);
        } catch {
          throw new Error("无法识别搜索响应，请核对 FileBrowser 接口。");
        }
        if (
          typeof row?.path !== "string" ||
          (row.dir !== undefined && typeof row.dir !== "boolean")
        )
          throw new Error("搜索结果缺少路径或类型。");
        const result = { path: checkedPath(row.path, target), dir: Boolean(row.dir) };
        if (total++ < offset || results.length >= limit) continue;
        budget -= JSON.stringify(result).length + 60;
        if (budget >= 0) results.push(result);
      }
      if (offset < total && !results.length) throw new Error("搜索结果过大，请缩小范围。");
      const next = offset + results.length;
      return {
        path: target,
        query,
        total,
        truncated: next < total,
        results,
        ...(next < total && { nextOffset: next }),
      };
    },

    async mkdir(rawPath, signal) {
      const target = mutable(rawPath);
      await authedRequest("创建目录", buildResourceUrl("/api/resources", target, null, true), {
        method: "POST",
        expectedStatuses: [200, 201],
        signal,
      });
      if (!(await confirmChange(target, signal)).isDir) throw new Error("创建结果不是目录。");
      return { created: true, path: target };
    },

    async uploadFile({ localPath, remotePath, override = false }, signal) {
      const target = mutable(remotePath);
      const file = await open(localPath, "r");
      try {
        const info = await file.stat();
        if (!info.isFile()) throw new Error("只能上传本机常规文件。");
        const q = new URLSearchParams({ override: String(override) });
        await authedRequest("上传文件", buildResourceUrl("/api/resources", target, q), {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Length": String(info.size),
          },
          bodyFactory: () => file.createReadStream({ signal, autoClose: false }),
          duplex: "half",
          expectedStatuses: [200, 201],
          signal,
        });
        await confirmChange(target, signal, info.size);
        return { uploaded: true, remotePath: target, bytes: info.size };
      } finally {
        await file.close();
      }
    },

    async downloadFile({ remotePath, localPath, override = true }, signal) {
      const target = remote(remotePath);
      const info = await this.getInfo(target, signal);
      if (info.isDir || !Number.isSafeInteger(info.size) || info.size < 0)
        throw new Error("下载目标不是大小可确认的文件。");
      const response = await authedRequest("下载文件", buildResourceUrl("/api/raw", target), {
        signal,
      });
      if (!response.body) throw new Error("下载响应缺少文件内容。");
      const digest = info.checksums?.sha256;
      const html = /^text\/html/i.test(response.headers.get("content-type") || "");
      if (
        !digest &&
        html &&
        !/\.html?$/i.test(target) &&
        !/^attachment/i.test(response.headers.get("content-disposition") || "")
      ) {
        await response.body.cancel();
        throw new Error("下载返回意外网页，请核对反向代理。");
      }
      const bytes = await saveDownload(
        response.body,
        localPath,
        signal,
        info.size,
        override,
        digest,
      );
      return { remotePath: target, savedPath: localPath, bytes };
    },

    async movePath({ src, dst }, signal) {
      const from = mutable(src);
      const to = mutable(dst);
      if (from === to || to.startsWith(from + "/") || from === "/")
        throw new Error("源和目标不能相同或嵌套。");
      const q = new URLSearchParams({ action: "rename", destination: to });
      await authedRequest("移动/重命名路径", buildResourceUrl("/api/resources", from, q), {
        method: "PATCH",
        expectedStatuses: [200, 204],
        signal,
      });
      await confirmChange(to, signal);
      return { moved: true, src: from, dst: to };
    },

    async copyPath({ src, dst }, signal) {
      const from = mutable(src);
      const to = mutable(dst);
      if (from === to || to.startsWith(from + "/") || from === "/")
        throw new Error("源和目标不能相同或嵌套。");
      const q = new URLSearchParams({ action: "copy", destination: to });
      await authedRequest("复制路径", buildResourceUrl("/api/resources", from, q), {
        method: "PATCH",
        expectedStatuses: [200, 204],
        signal,
      });
      await confirmChange(to, signal);
      return { copied: true, src: from, dst: to };
    },

    async deletePath(rawPath, signal) {
      const target = mutable(rawPath);
      await authedRequest("删除路径", buildResourceUrl("/api/resources", target), {
        method: "DELETE",
        expectedStatuses: [200, 204],
        signal,
      });
      return { deleted: true, path: target };
    },

    async listShares({ path, offset, limit }, signal) {
      const target = path ? remote(path) : undefined;
      const rows = await shares(target, signal);
      const { page, continuation } = pageOf(rows, offset, limit);
      return { ...(target && { path: target }), shares: page, total: rows.length, ...continuation };
    },

    async createShare({ path, expires, unit, password }, signal) {
      const config = getConfig();
      if (!path.trim()) throw new Error("请明确指定要分享的路径。");
      const target = remote(path);
      const baseUrl = normalizeBaseUrl(config.instanceUrl);
      const body = {
        expires: String(expires ?? config.defaultShareExpires ?? 24),
        unit: unit || config.defaultShareUnit || "hours",
        ...(password ? { password } : {}),
      };
      const share = await authedJson("创建分享链接", buildResourceUrl("/api/share", target), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });
      if (
        typeof share?.hash !== "string" ||
        !/^[\w-]+$/.test(share.hash) ||
        checkedPath(share.path) !== target
      )
        throw new Error("分享结果未确认，请先查询已有分享。");
      const { hash, userID, expire, hasPassword } = share;
      return {
        share: { hash, path: target, userID, expire, hasPassword },
        url: baseUrl + "/share/" + hash,
      };
    },

    async deleteShare(hash, signal) {
      const clean = String(hash || "").trim();
      if (!/^[\w-]+$/.test(clean)) throw new Error("分享标识无效。");
      const matches = (await shares(undefined, signal)).filter((item) => item.hash === clean);
      if (matches.length !== 1) throw new Error("无法确认分享属于允许范围，已拒绝撤销。");
      await authedRequest("删除分享链接", `/api/share/${encodeURIComponent(clean)}`, {
        method: "DELETE",
        expectedStatuses: [200, 204],
        signal,
      });
      return { deleted: true, hash: clean };
    },
  };
}
