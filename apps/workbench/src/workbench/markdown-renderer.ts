import { localLinkAttributes } from "../local-link.mjs"
import { Marked } from "marked"
export const escapeHtml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

/** 评论 URL 净化：仅允许 http/https/mailto、data:image 与相对路径，拒绝控制字符与脚本协议。 */
export function safeCommentUrl(url: string | null | undefined, image = false) {
  const raw = String(url ?? "").trim()
  if (!raw) return null
  if (
    [...raw].some(
      (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
    )
  )
    return null
  if (/^https?:\/\//i.test(raw)) return raw
  if (/^mailto:/i.test(raw)) return image ? null : raw
  if (/^data:image\//i.test(raw)) return image ? raw : null
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null
  return raw
}

const renderer = (
  images: boolean,
  localImage?: (path: string) => string | null
) =>
  new Marked({
    gfm: true,
    breaks: true,
    renderer: {
      html(token) {
        return escapeHtml(token.text ?? token.raw ?? "")
      },
      link(token) {
        const text = this.parser.parseInline(token.tokens ?? [])
        const local = images && !localImage && localLinkAttributes(token.href)
        if (local) return `<a ${local}>${text}</a>`
        const href = safeCommentUrl(token.href)
        if (href === null) return `<a>${text}</a>`
        const external = /^https?:\/\//i.test(href)
        return external
          ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${text}</a>`
          : `<a href="${escapeHtml(href)}">${text}</a>`
      },
      image(token) {
        const alt = escapeHtml(token.text ?? "")
        const src = localImage
          ? localImage(token.href)
          : safeCommentUrl(token.href, true)
        if (!images || src === null) return alt
        return `<img src="${escapeHtml(src)}" alt="${alt}">`
      },
    },
  })

const commentMarked = renderer(true)
const transcriptMarked = renderer(false)
export const renderTranscriptMarkdown = (text: string) =>
  String(transcriptMarked.parse(text))

export function renderCommentMarkdown(markdown: string): string {
  return String(commentMarked.parse(String(markdown ?? "")))
}

export function renderLocalMarkdown(
  text: string,
  resolveImage: (path: string) => string | null
) {
  return String(renderer(true, resolveImage).parse(text))
}
