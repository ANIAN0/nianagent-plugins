import { isAbsolute, resolve } from "node:path";
import { redactSensitive } from "./redact.mjs";

export const schema = {
  object: (properties = {}, required = []) => ({
    type: "object",
    properties,
    required,
    additionalProperties: false,
  }),
  string: (description, extra = {}) => ({
    type: "string",
    description,
    ...extra,
  }),
  integer: (description, minimum, maximum) => ({
    type: "integer",
    description,
    ...(minimum === undefined ? {} : { minimum }),
    ...(maximum === undefined ? {} : { maximum }),
  }),
  number: (description, extra = {}) => ({
    type: "number",
    description,
    ...extra,
  }),
  boolean: (description) => ({ type: "boolean", description }),
  array: (items, extra = {}) => ({ type: "array", items, ...extra }),
};

export function createToolRegistry(specs, { adapt = (spec) => spec } = {}) {
  const tools = specs.map(adapt);
  return {
    tools,
    sharedTools: tools.filter(
      (tool, index) => specs[index].shareable !== false && tool.shareable !== false,
    ),
  };
}

export function resolveLocalFilePath(rawPath, context) {
  const input = String(rawPath || "").trim();
  if (!input) throw new Error("localPath 不能为空。");
  if (isAbsolute(input)) return resolve(input);
  const baseDir = context?.workspace || context?.cwd;
  if (baseDir && typeof baseDir === "string") return resolve(baseDir, input);
  throw new Error("外部调用请提供本机文件的绝对路径。");
}

export function formatToolResult(
  payload,
  { maxChars = 128 * 1024, overflowHint = "结果超过上限，请缩小范围。", overflowError } = {},
) {
  const raw = JSON.stringify(payload, null, 2);
  const safe = redactSensitive(raw);
  if (overflowError && Math.max(raw.length, safe.length) > maxChars) throw new Error(overflowError);
  const truncated = safe.length > maxChars;
  const text = truncated ? safe.slice(0, maxChars) + "\n" + overflowHint : safe;
  const content = [{ type: "text", text }];
  if (truncated) return { content };
  try {
    const value = safe === raw ? payload : JSON.parse(safe);
    return {
      content,
      structuredContent:
        value && typeof value === "object" && !Array.isArray(value) ? value : { value },
    };
  } catch {
    return { content };
  }
}

export function formatToolError(error, fallback = "工具调用失败。") {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: redactSensitive(error?.message || String(error || fallback)),
      },
    ],
  };
}
