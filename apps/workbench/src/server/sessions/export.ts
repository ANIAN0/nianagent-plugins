import type { LibraryItem, TranscriptMessage } from "@/sessions/library-types"
import {
  escapeHtml,
  renderTranscriptMarkdown,
} from "@/workbench/markdown-renderer"

export function exportConversation(
  data: {
    session: LibraryItem
    messages: TranscriptMessage[]
    partialReason: string
  },
  format: "md" | "html"
) {
  const { session: s, messages } = data
  const meta = [s.source, s.project, s.updated, s.id]
    .filter(Boolean)
    .join(" · ")
  const partial = s.partial
    ? "部分历史：" + (data.partialReason || "来源未提供完整记录")
    : ""
  const role = (m: TranscriptMessage) => (m.role === "user" ? "用户" : "助手")
  const toolLines = (m: TranscriptMessage) =>
    (m.tools ?? []).map((t) => t.name + " · " + t.status)
  if (format === "md")
    return [
      "# " + s.title,
      meta,
      partial,
      ...messages.map(
        (m) =>
          `## 第 ${m.turn} 轮 · ${role(m)} ${m.timestamp}\n\n${[m.text || "执行过程", ...toolLines(m)].join("\n\n")}`
      ),
    ]
      .filter(Boolean)
      .join("\n\n")
  const body = messages
    .map(
      (m) =>
        `<article><h2>第 ${m.turn} 轮 · ${role(m)}</h2><time>${escapeHtml(m.timestamp)}</time>${renderTranscriptMarkdown(m.text || "执行过程")}${
          m.tools?.length
            ? `<details><summary>工具调用（${m.tools.length}）</summary><ul>${toolLines(
                m
              )
                .map((t) => "<li>" + escapeHtml(t) + "</li>")
                .join("")}</ul></details>`
            : ""
        }</article>`
    )
    .join("")
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escapeHtml(s.title)}</title><style>body{max-width:52rem;margin:3rem auto;padding:0 1rem;font:16px/1.7 system-ui;overflow-wrap:anywhere}article{border-top:1px solid #ddd;padding:1rem 0}h2{font-size:1rem}time,small{color:#555}pre{white-space:pre-wrap;background:#f4f4f4;padding:1rem}table{border-collapse:collapse}td,th{padding:.3rem;border:1px solid #ccc}</style><h1>${escapeHtml(s.title)}</h1><small>${escapeHtml(meta)}</small><p>${escapeHtml(partial)}</p>${body}</html>`
}
