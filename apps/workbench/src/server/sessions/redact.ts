const PATTERNS: Array<{ pattern: RegExp; replace: string }> = [
  // Authorization 头与 Bearer 令牌（保留 scheme，剔除凭据本体）
  { pattern: /bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, replace: "Bearer [已脱敏]" },
  // 常见凭据键值形态（key: value / key=value / key": "value"）
  {
    pattern:
      /(api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password|passwd|pwd)(["']?\s*[:=]\s*["']?)[^\s"',;}]{4,}/gi,
    replace: "$1$2[已脱敏]",
  },
  // 常见提供方密钥前缀
  {
    pattern:
      /\b(?:sk-(?:proj-|ant-[a-z0-9-]+-)?[A-Za-z0-9._-]{8,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})\b/g,
    replace: "[已脱敏]",
  },
  // 多行 PEM 私钥块
  {
    pattern:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: "[已脱敏私钥]",
  },
]

export function redactText(text: string): string {
  if (typeof text !== "string" || text === "") return text
  let out = text
  for (const { pattern, replace } of PATTERNS) {
    out = out.replace(pattern, replace)
  }
  return out
}

export function hasRedactionMarker(text: string): boolean {
  return text.includes("[已脱敏]") || text.includes("[已脱敏私钥]")
}

export function sanitizeTitle(rawTitle: string): {
  title: string
  titleSafe: boolean
} {
  const collapsed = rawTitle.replace(/\s+/g, " ").trim()
  if (!collapsed) {
    return { title: "未命名会话", titleSafe: false }
  }
  const redacted = redactText(collapsed)
  if (hasRedactionMarker(redacted)) {
    return { title: "未命名会话", titleSafe: false }
  }
  const clipped =
    redacted.length > 120 ? `${redacted.slice(0, 117)}...` : redacted
  return { title: clipped, titleSafe: true }
}

export function redactAndClip(text: string, maxChars: number): string {
  const redacted = redactText(text)
  if (redacted.length <= maxChars) return redacted
  return `${redacted.slice(0, Math.max(0, maxChars - 1))}…`
}

/**
 * Strip Markdown/XML formatting and fenced code blocks so compact floating
 * bubbles surface meaningful prose instead of leading headings or syntax noise.
 */
export function extractReplyPreview(rawText: string, maxChars = 220): string {
  const withoutTags = String(rawText || "")
    .replace(/<(thought|thinking|details|summary)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/?[a-z_][a-z0-9_-]*(?:\s+[^>]*)?>/gi, " ")
  const withoutFences = withoutTags.replace(/```[\s\S]*?```/g, " ")
  const lines = withoutFences
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*(?:\[![A-Z]+\]\s*)?|[-*+]\s+|\d+\.\s+)/, "")
        .replace(/^\s*[-*_]{3,}\s*$/, "")
        .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/(\*\*|__|\*|_|~~)/g, "")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter(Boolean)
  const joined = lines.join(" ").replace(/\s+/g, " ").trim()
  if (joined) return redactAndClip(joined, maxChars)
  // Fallback when the entire reply was code/blocks
  const fallback = withoutTags.replace(/\s+/g, " ").trim()
  return fallback ? redactAndClip(fallback, maxChars) : ""
}
