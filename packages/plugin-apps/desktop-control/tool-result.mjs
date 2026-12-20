import { crc32 } from "node:zlib";
const MAX_TEXT_BYTES = 400 * 1024;
const MAX_IMAGE_BASE64_BYTES = 12 * 1024 * 1024;

export const OBSERVE_COMMANDS = new Set([
  "snapshot",
  "find",
  "get",
  "is",
  "screenshot",
  "list-apps",
  "list-windows",
  "list-displays",
  "list-surfaces",
  "list-notifications",
  "status",
  "permissions",
  "version",
  "skills",
]);

export const CLIPBOARD_COMMANDS = new Set(["clipboard-get", "clipboard-set", "clipboard-clear"]);

export const APP_LIFECYCLE_COMMANDS = new Set(["launch", "close-app"]);

export const PHYSICAL_COMMANDS = new Set([
  "press",
  "focus-window",
  "open-system-surface",
  "double-click",
  "triple-click",
  "right-click",
  "focus",
  "hover",
  "drag",
  "mouse-move",
  "mouse-click",
  "mouse-wheel",
  "key-down",
  "key-up",
  "mouse-down",
  "mouse-up",
]);

export const ACT_COMMANDS = new Set([
  "click",
  "double-click",
  "triple-click",
  "right-click",
  "type",
  "set-value",
  "clear",
  "focus",
  "select",
  "toggle",
  "check",
  "uncheck",
  "expand",
  "collapse",
  "scroll",
  "scroll-to",
  "press",
  "key-down",
  "key-up",
  "hover",
  "drag",
  "mouse-move",
  "mouse-click",
  "mouse-down",
  "mouse-up",
  "mouse-wheel",
  "launch",
  "close-app",
  "focus-window",
  "resize-window",
  "move-window",
  "minimize",
  "maximize",
  "restore",
  "open-system-surface",
  "dismiss-notification",
  "dismiss-all-notifications",
  "notification-action",
  "wait",
  "batch",
  ...CLIPBOARD_COMMANDS,
]);
const RESERVED_FLAGS = new Set([
  "--session",
  "--agent-id",
  "--trace",
  "--trace-strict",
  "--debug",
  "--screenshot",
  "--out",
  "--force",
]);
const LAUNCH_FLAGS = new Set(["--arg", "--env", "--cwd", "--cdp"]);
const SCREENSHOT_FLAGS = new Set(["--app", "--window-id", "--screen"]);
const STDIN_COMMANDS = new Set(["type", "set-value", "clipboard-set"]);

function commandIndex(args) {
  // These are the valueless global flags we accept before a command.
  return args.findIndex((arg) => !["--headed", "--verbose", "-v"].includes(arg));
}

export const observeInputSchema = {
  type: "object",
  properties: {
    arguments: {
      type: "array",
      minItems: 1,
      maxItems: 64,
      items: { type: "string", maxLength: 65536 },
      description:
        'agent-desktop 只读观测命令 argv，例如 ["status"]、["list-windows"]、["snapshot", "--app", "Notepad", "-i", "--compact"]、["screenshot", "--app", "Notepad"]、["skills", "get", "desktop"]。宿主自动注入 --session，勿传 --session。',
    },
  },
  required: ["arguments"],
  additionalProperties: false,
};

export const actInputSchema = {
  type: "object",
  properties: {
    arguments: {
      type: "array",
      minItems: 1,
      maxItems: 64,
      items: { type: "string", maxLength: 65536 },
      description:
        'agent-desktop 桌面交互命令 argv，例如 ["click", "@s8f3k2p9:e8"]、["set-value", "@s8f3k2p9:e9", "hello"]、["wait", "--window", "保存"]。宿主自动注入 --session 与策略守卫。',
    },
    stdinText: {
      type: "string",
      maxLength: 131072,
      description:
        "可选。当命令包含 --stdin（如 type --stdin / set-value --stdin / clipboard-set --stdin）时通过标准输入管道传入的文本，避免明文出现在进程命令行参数中。",
    },
  },
  required: ["arguments"],
  additionalProperties: false,
};

export function validateCommandPolicy({ mode, args, config, stdinText }) {
  if (
    !Array.isArray(args) ||
    args.length === 0 ||
    args.length > 64 ||
    args.some((arg) => typeof arg !== "string" || arg.length > 65536 || arg.includes("\0"))
  ) {
    throw new Error("arguments 必须包含 1 至 64 个有效字符串。");
  }

  const flags = new Set(args.map((arg) => arg.split("=", 1)[0]));
  if ([...RESERVED_FLAGS].some((flag) => flags.has(flag))) {
    throw new Error("工具禁止指定会话、追踪或输出路径，也禁止使用 --force。");
  }
  const index = commandIndex(args);
  const command = args[index];
  const headed = flags.has("--headed");
  const observation = mode === "observe";
  if (!(observation ? OBSERVE_COMMANDS : ACT_COMMANDS).has(command)) {
    throw new Error(observation ? "观察工具仅接受只读命令。" : "交互工具仅接受已声明的桌面操作。");
  }
  if (!observation && config.readOnly) {
    throw new Error("桌面控制当前处于只读模式，已拒绝写入与交互操作。");
  }

  const files = [];
  const optionValues = (flag) =>
    args.flatMap((arg, i) =>
      arg === flag ? [args[i + 1]] : arg.startsWith(flag + "=") ? [arg.slice(flag.length + 1)] : [],
    );
  function clipboardFiles(image, refs) {
    if (!Array.isArray(refs)) throw new Error("剪贴板文件引用应为路径列表。");
    if (image !== undefined) files.push({ path: image, image: true });
    files.push(...refs.map((path) => ({ path, image: false })));
  }

  function checkAction(name, options, batch = false) {
    const has = (key) => options.has(key);
    if (
      batch &&
      ([...RESERVED_FLAGS].some((flag) => has(flag)) || has("--stdin") || has("--output-path"))
    ) {
      throw new Error("批量命令禁止覆盖托管会话、输出、输入管道或追踪策略。");
    }
    if (name === "permissions" && (has("--request") || has("--guide")))
      throw new Error("系统授权仅限插件设置页。");
    if (name === "launch" && [...LAUNCH_FLAGS].some(has))
      throw new Error("仅支持直接启动应用，禁止附加环境、工作目录或调试端口。");
    const relativeClick =
      name === "mouse-click" && has("--window-id") && has("--window-xy") && !has("--xy");
    const physical =
      (PHYSICAL_COMMANDS.has(name) && !relativeClick) || (name === "launch" && has("--activate"));
    if ((observation || !config.allowHeaded) && (headed || has("--headed") || physical))
      throw new Error("当前策略禁止物理输入或前台焦点切换。");
    if (CLIPBOARD_COMMANDS.has(name) && !config.allowClipboard)
      throw new Error("当前策略禁止访问系统剪贴板。");
    if (APP_LIFECYCLE_COMMANDS.has(name) && !config.allowAppLifecycle)
      throw new Error("当前策略禁止启动或关闭应用。");
  }

  if (command === "screenshot") {
    for (let i = index + 1; i < args.length; i += 1) {
      const token = args[i];
      const [flag] = token.split("=", 1);
      if (["--verbose", "-v"].includes(token)) continue;
      if (
        !SCREENSHOT_FLAGS.has(flag) ||
        (!token.includes("=") && (!args[i + 1] || args[++i].startsWith("-")))
      ) {
        throw new Error("截图只接受 --app、--window-id 或 --screen，图片直接返回给调用方。");
      }
    }
  }
  checkAction(command, flags);
  if (command === "clipboard-set") {
    const images = optionValues("--image");
    if (images.length > 1) throw new Error("仅允许一张剪贴板图片。");
    clipboardFiles(images[0], optionValues("--file-url"));
  }

  if (command === "batch") {
    let entries;
    try {
      entries = JSON.parse(args[index + 1]);
    } catch {
      throw new Error("batch 必须提供 JSON 命令数组。");
    }
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new Error("batch 必须是非空数组。");
    }
    for (const entry of entries) {
      const name = entry?.command;
      const params = entry?.args ?? {};
      if (
        (!ACT_COMMANDS.has(name) && !OBSERVE_COMMANDS.has(name)) ||
        name === "batch" ||
        name === "screenshot" ||
        Object.keys(entry).some((key) => !["command", "args"].includes(key)) ||
        typeof params !== "object" ||
        Array.isArray(params)
      )
        throw new Error("批量子命令或参数不受支持。");
      checkAction(
        name,
        new Set(
          Object.keys(params)
            .filter((key) => params[key] !== false && params[key] != null)
            .map((key) => "--" + key.replaceAll("_", "-")),
        ),
        true,
      );
      if (name === "clipboard-set") clipboardFiles(params.image, params.file_url ?? []);
    }
    // Forward precisely the objects that passed policy, including clipboard file references.
    args[index + 1] = JSON.stringify(entries);
  }

  const usesStdin = flags.has("--stdin");
  if (
    usesStdin !== (stdinText !== undefined) ||
    (usesStdin &&
      (!STDIN_COMMANDS.has(command) ||
        typeof stdinText !== "string" ||
        Buffer.byteLength(stdinText) > 131072))
  ) {
    throw new Error(
      "type、set-value 或 clipboard-set 必须同时提供 --stdin 与有效 stdinText，最多 128 KiB。",
    );
  }
  return { command, files };
}

function validPng(data) {
  if (
    typeof data !== "string" ||
    data.length > MAX_IMAGE_BASE64_BYTES ||
    !data.startsWith("iVBORw0KGgo")
  )
    return false;
  const bytes = Buffer.from(data, "base64");
  if (
    bytes.length < 57 ||
    bytes.toString("base64") !== data ||
    bytes.readUInt32BE(8) !== 13 ||
    !bytes.readUInt32BE(16) ||
    !bytes.readUInt32BE(20) ||
    bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 100000000
  )
    return false;
  let image = false;
  for (let pos = 8; pos + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(pos),
      end = pos + 8 + size;
    if (end + 4 > bytes.length || crc32(bytes.subarray(pos + 4, end)) !== bytes.readUInt32BE(end))
      return false;
    const type = bytes.toString("latin1", pos + 4, pos + 8);
    if (pos === 8 && type !== "IHDR") return false;
    if (type === "IDAT" && size) image = true;
    if (type === "IEND") return image && !size && end + 4 === bytes.length;
    pos = end + 4;
  }
  return false;
}

function outcome(item, write) {
  if (item?.not_started_reason) return "未执行";
  const delivery = (item?.data ?? item?.error)?.disposition?.delivery;
  if (delivery === "not_delivered") return "未执行";
  if (delivery === "delivered_verified") return "已验证";
  if (delivery === "delivered_unverified") return "已送达，待验证";
  if (delivery || !item?.ok) return "结果未知";
  return write ? "命令完成，待核对" : "查询完成";
}

export function formatDesktopToolResult({ stdout, stderr, code, command, mode, warning }) {
  let env;
  try {
    env = JSON.parse(stdout);
  } catch {}
  const write = mode === "act";
  const response = (text, isError = false) => ({
    ...(isError && { isError: true }),
    content: [{ type: "text", text }],
  });
  const uncertain = "请重新观察并核对实际结果，禁止直接重复已发出的操作。";
  if (typeof env?.ok !== "boolean" || (env.ok && (code !== 0 || env.data == null))) {
    const trimmedOut = (stdout || "").trim();
    const trimmedErr = (stderr || "").trim();
    const raw =
      trimmedOut && trimmedErr && code !== 0
        ? `${trimmedOut}\n\n[stderr]\n${trimmedErr}`
        : trimmedOut || trimmedErr || `agent-desktop 退出码 ${code}`;
    const bounded =
      Buffer.byteLength(raw) <= MAX_TEXT_BYTES
        ? raw
        : `${Buffer.from(raw).subarray(0, MAX_TEXT_BYTES).toString("utf8").replace(/\uFFFD+$/, "")}\n\n[结果超过 400 KiB 已截断]`;
    const isError =
      code !== 0 || env?.ok === false || (typeof env?.ok !== "boolean" && !trimmedOut);
    return response(bounded, isError);
  }
  if (command === "screenshot" && env.ok) {
    if (env.data.format !== "png" || !validPng(env.data.data))
      return response("截图格式无效、不完整或超过 12 MiB 编码上限，请缩小范围。", true);
    return { content: [{ type: "image", data: env.data.data, mimeType: "image/png" }] };
  }
  let failed = !env.ok || code !== 0;
  const summary = { outcome: outcome(env, write), warning };
  if (command === "batch" && env.ok) {
    const { results, total_entries: total, not_started_entries: skipped, stopped } = env.data;
    if (
      !Array.isArray(results) ||
      !Number.isSafeInteger(total) ||
      total <= 0 ||
      results.length > total
    )
      return response("批量结果未知。" + uncertain, true);
    const success = results.filter((item) => item?.ok === true).length;
    failed = success !== total || !!skipped || !!stopped;
    summary.outcome = !failed
      ? "全部命令完成，待核对"
      : success
        ? "部分成功"
        : skipped === total
          ? "未执行"
          : "批量失败或结果未知";
    summary.batch = {
      total,
      success,
      skipped,
      stopped,
      steps: results.map((item, index) => ({
        index,
        ok: item?.ok === true,
        outcome: outcome(item, !OBSERVE_COMMANDS.has(item?.command)),
        error: item?.error?.code,
      })),
    };
  }
  if (write) summary.next = uncertain;
  if (!env.ok) summary.code = env.error?.code;
  const text = JSON.stringify(write ? { ...env, ok: !failed, moon: summary } : env);
  if (Buffer.byteLength(text) <= MAX_TEXT_BYTES) return response(text, failed);
  const reduced = {
    ok: !failed,
    moon: summary,
    truncated: true,
    hint: "结果超过 400 KiB，请缩小观察范围。批量写操作不可整批重放。",
  };
  if (summary.batch) summary.batch.steps = summary.batch.steps.slice(0, 256);
  else if (env.error) reduced.error = { code: env.error.code, disposition: env.error.disposition };
  else if (env.data?.snapshot_id) {
    reduced.snapshot_id = env.data.snapshot_id;
    reduced.refs = [...new Set(text.match(/@[a-zA-Z0-9_-]{1,128}:e\d{1,12}/g) ?? [])].slice(0, 128);
  }
  const compact = JSON.stringify(reduced);
  return Buffer.byteLength(compact) <= MAX_TEXT_BYTES
    ? response(compact, failed)
    : response(write ? "结果过长。" + uncertain : "结果过长，请缩小观察范围。", true);
}
