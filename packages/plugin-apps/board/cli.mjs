import { formatCliFailure } from "@moon/plugin-app-kit/software.mjs";
import { redactSensitive } from "@moon/plugin-app-kit/redact.mjs";
import { channel } from "./contract.mjs";

// Pin the local service. Do not inherit a Vercel project, alternate Board or agent profile.
export const localEnv = {
  BOARD_TOKEN: "", BOARD_PROFILE: "", BOARD_AVATAR: "", BOARD_NAME: "", BOARD_URL: "",
  VERCEL_AUTH_TOKEN: "", VERCEL_OIDC_TOKEN: "", VERCEL_AUTOMATION_BYPASS_SECRET: "",
};

// The CLI parses tasks' first positional as a verb before treating it as a channel.
const verbs = new Set(["create", "claim", "run", "renew", "release", "complete", "fail",
  "block", "unblock", "reopen", "assign", "needs", "cancel"]);
const flag = (key, value) => value == null ? [] : ["--" + key + "=" + value];
const validDefault = new RegExp(channel.pattern);
function command(name, input, config) {
  const target = input.channel ?? config.defaultChannel;
  if (!input.channel && !input.threadId && !input.taskId && !validDefault.test(target) &&
      ["read_channel", "post_message", "create_task", "claim_task", "wait"].includes(name))
    throw new Error("旧默认频道与消息 ID 重名，请先在管理页更改默认频道。");
  const wait = input.waitSeconds ? ["--wait=" + input.waitSeconds + "s"] : [];
  const labels = Object.entries(input.labels ?? {}).map(([k, v]) => "--label=" + k + "=" + v);
  const post = [...labels, ...flag("idempotency-key", input.clientId)];
  const lease = input.leaseSeconds ? ["--lease=" + input.leaseSeconds + "s"] : [];
  const page = [...flag("after", input.after), ...flag("limit", input.limit)];
  const body = (args, text) => {
    if (!text?.trim()) throw new Error("正文不能为空。");
    return { args: [...args, "-"], stdinText: text + "\n" };
  };
  switch (name) {
    case "whoami": return { args: ["whoami"] };
    case "list_actors": return { args: ["actors", ...page] };
    case "list_channels": return { args: ["channels", ...page] };
    case "inbox":
      if (wait.length && (input.unread || input.before || input.limit))
        throw new Error("等待收件箱动态时不能同时筛选或分页。");
      if (!wait.length && input.after) throw new Error("收件箱 after 仅用于等待新动态。");
      return { args: ["inbox", ...page, ...flag("before", input.before), ...wait, ...(input.unread ? ["--unread"] : [])] };
    case "wait":
      if (input.threadId && input.channel) throw new Error("等待时请选择讨论或频道。");
      return { args: ["wait", input.threadId ?? target, ...page, "--timeout=" + (input.waitSeconds ?? 15) + "s"] };
    case "read_channel":
      if (input.before && input.after) throw new Error("before 与 after 不能同时使用。");
      return { args: ["read", target, ...page, ...labels, ...flag("before", input.before), ...flag("text", input.text)] };
    case "read_thread":
      return { args: ["read", input.threadId, ...page,
        ...(!input.after && input.fromStart ? flag("after", input.threadId) : [])] };
    case "list_tasks":
      if (verbs.has(input.channel)) throw new Error("该频道名与官方任务命令重名，请省略频道查询。");
      return { args: ["tasks", ...(input.channel ? [target] : []), ...page, ...labels, ...flag("state", input.status)] };
    case "post_message": return body(["post", target, ...post], input.text);
    case "reply_thread": return body(["reply", input.threadId, ...post], input.text);
    case "create_task":
      return body(["tasks", "create", target, ...post, ...flag("for", input.assignee?.toLowerCase()),
        ...(input.needs ?? []).map(id => "--needs=" + id)], input.text);
    case "claim_task":
      if (input.taskId && (input.channel || input.labels || input.from || wait.length))
        throw new Error("按 ID 认领不能同时传入频道、标签、来源或等待时间。");
      if (labels.some(label => label.includes("|"))) throw new Error("认领任务仅支持精确标签值。");
      return { args: ["tasks", "claim", ...(input.taskId ? [input.taskId] :
        ["--ready", target, ...labels, ...wait, ...(input.from ?? []).map(id => "--from=" + id)]), ...lease] };
    case "renew_task": return { args: ["tasks", "renew", input.id, ...lease] };
    case "complete_task":
      return input.result ? body(["tasks", "complete", input.id], input.result)
        : { args: ["tasks", "complete", input.id] };
    case "fail_task": return body(["tasks", "fail", input.id], input.reason);
    case "release_task": return { args: ["tasks", "release", input.id] };
    case "block_task": return body(["tasks", "block", input.id], input.reason);
    case "unblock_task": return { args: ["tasks", "unblock", input.id] };
    default: throw new Error("未开放的 Board 操作。");
  }
}

export async function invoke(host, info, url, config, name, input, signal) {
  const { args, stdinText } = command(name, input, config);
  const actor = (input.actor || config.defaultActor).toLowerCase();
  const result = await host.processes.exec({
    label: "Board · " + name, binary: info.node, cwd: host.directory, env: localEnv,
    args: [info.entry, "--url", url, "--as", actor, "--json", ...args],
    ...(stdinText !== undefined ? { stdinText } : {}),
    requireManaged: true, signal, timeoutMs: name === "whoami" ? 6000 : 30000, maxStdoutBytes: 1048576,
  });
  if (result.code !== 0) {
    let failure;
    try { failure = JSON.parse(result.stderr.trim().split(/\r?\n/).at(-1)); } catch {}
    const timeout = failure?.reason === "timeout" && (name === "wait" || input.waitSeconds);
    if (name === "claim_task" && (failure?.reason === "nothing_ready" || timeout))
      return { claimed: false, task: null, reason: failure.reason };
    if (timeout) return { event: null, reason: "timeout" };
    const reason = failure?.reason ?? failure?.data?.error?.code;
    const code = typeof reason === "string" && /^[a-z_]{1,64}$/.test(reason) ? reason : "cli_error";
    const hint = typeof failure?.hint === "string" ? redactSensitive(failure.hint).slice(0, 500) : "";
    throw Object.assign(new Error(code === "claim_lost" || code === "claim_not_held"
      ? "租约失效或当前身份未持有，请停止并重新查询任务。"
      : failure?.message || formatCliFailure(result, "Board")), { code, hint });
  }
  let value;
  try { value = JSON.parse(result.stdout); }
  catch { throw new Error("Board 未返回有效 JSON，请先核对操作状态。"); }
  return name === "claim_task" ? { ...value, claimed: true } : value;
}
