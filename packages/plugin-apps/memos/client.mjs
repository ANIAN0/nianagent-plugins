import { installedBinary } from "./software.mjs";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { publishStagedFile } from "@moon/plugin-app-kit/download-file.mjs";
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

export function createMemosClient({ config, credentials, exec, onAuthFailure }) {
  const timeout = config.timeoutSeconds;
  async function run(args, signal, empty = false) {
    signal?.throwIfAborted();
    const binary = installedBinary();
    await credentials.requireActive(binary);
    signal?.throwIfAborted();
    // Use a fixed argv array. No caller-provided command, shell or configuration path.
    let result;
    try {
      result = await exec({
        binary,
        args: ["--json", "--timeout=" + timeout, ...args],
        timeoutMs: timeout * 1000,
        maxStdoutBytes: 8 * 1024 * 1024,
        label: "Memos",
        signal,
      });
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.code === "ENOENT") throw new Error("尚未安装 memos-cli，请在 Memos 设置页安装。");
      if (error?.code === "ENAMETOOLONG" || error?.code === "E2BIG")
        throw new Error("超过 Windows 命令行长度限制，请缩短正文。");
      throw new Error("memos-cli 执行中断，请先核对操作结果。");
    }
    if (result.code !== 0) {
      // CLI error text may contain the command input. Only expose the HTTP status.
      const status = Number(/\bHTTP (\d{3})\b/.exec(result.stderr || "")?.[1]);
      const message = status === 401 || status === 403
        ? `Memos 授权失败（HTTP ${status}），请核对服务地址和 Access Token。`
        : status ? `Memos 请求失败（HTTP ${status}）。`
        : `memos-cli 执行失败（退出码 ${result.code}），请检查输入、配置或网络。`;
      if (status === 401 || status === 403) onAuthFailure(message);
      throw Object.assign(new Error(message), { status: status || undefined });
    }
    if (empty) return;
    let value;
    try {
      value = JSON.parse(result.stdout);
    } catch {
      throw new Error("memos-cli 未返回有效 JSON，请核对操作结果。");
    }
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("memos-cli 返回格式不正确。");
    return value;
  }

  async function page(args, key, { pageSize, pageToken }, signal) {
    args.push("--page-size=" + (pageSize ?? config.defaultPageSize));
    if (pageToken) args.push("--page-token=" + pageToken);
    const data = await run(args, signal);
    if (!Array.isArray(data.items)) throw new Error("memos-cli 未返回列表。");
    return {
      [key]: data.items,
      ...(data.nextPageToken ? { nextPageToken: data.nextPageToken } : {}),
    };
  }

  return {
    requireConnection: () => credentials.requireActive(installedBinary()),

    async whoami(signal) {
      const data = await run(["whoami"], signal);
      if (!data.username || typeof data.username !== "string")
        throw new Error("Memos 未返回已认证用户。");
      return data;
    },

    listMemos(input = {}, signal) {
      const args = ["memo", "list"];
      if (input.sort) args.push("--sort=" + input.sort);
      if (input.filter) args.push("--filter=" + input.filter);
      return page(args, "memos", input, signal);
    },

    searchMemos(input, signal) {
      // Keep even flag-like search strings inside a single option value.
      return this.listMemos({
        ...input,
        filter: "content.contains(" + JSON.stringify(input.query) + ")",
      }, signal);
    },

    async getMemo(memoId, offset, signal) {
      const memo = await run(["memo", "get", normalizeMemoId(memoId)], signal);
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

    createMemo({ content, visibility }, signal) {
      return run(["memo", "create", "--content=" + content,
        "--visibility=" + (visibility || config.defaultVisibility)], signal);
    },

    updateMemo({ memoId, content, visibility }, signal) {
      if (content === "") throw new Error("memos-cli 不支持将正文清空。");
      if (!content && !visibility) throw new Error("更新时至少需要提供 content 或 visibility。");
      const args = ["memo", "update", normalizeMemoId(memoId)];
      if (content !== undefined) args.push("--content=" + content);
      if (visibility) args.push("--visibility=" + visibility);
      return run(args, signal);
    },

    async deleteMemo(memoId, signal) {
      const id = normalizeMemoId(memoId);
      await run(["memo", "delete", id], signal, true);
      return { deleted: true, memoId: id };
    },

    async listComments(input, signal) {
      const memoId = normalizeMemoId(input.memoId);
      const result = await page(["comment", "list", memoId], "comments", input, signal);
      return { memoId, ...result };
    },

    createComment({ memoId, content }, signal) {
      return run(["comment", "create", normalizeMemoId(memoId), "--content=" + content], signal);
    },

    listAttachments(input = {}, signal) {
      return page(["attachment", "list"], "attachments", input, signal);
    },

    uploadAttachment(localPath, signal) {
      return run(["attachment", "upload", localPath], signal);
    },

    async downloadAttachment(attachmentId, localPath, signal, override = true) {
      const id = normalizeAttachmentId(attachmentId);
      const file = join(dirname(localPath), ".moon-" + randomUUID() + ".part");
      try {
        await run(["attachment", "get", id, "--output=" + file], signal, true);
        const bytes = await publishStagedFile(file, localPath, signal, undefined, override);
        return { attachmentId: id, savedPath: localPath, bytes };
      } finally {
        await rm(file, { force: true });
      }
    },

    async deleteAttachment(attachmentId, signal) {
      const id = normalizeAttachmentId(attachmentId);
      await run(["attachment", "delete", id], signal, true);
      return { deleted: true, attachmentId: id };
    },
  };
}
