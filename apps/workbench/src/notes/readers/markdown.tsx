"use client"

import { useNoteResources } from "../comment-markdown"
// Markdown 阅读器（T06/T09 呈现层）：渲染冻结块投影、锚点高亮、授权图片资源。
// 定位/评论提交由工作台壳负责；本组件只消费 ReaderProps 契约。
import { MarkdownHtml } from "@/workbench/markdown-html"
import { useEffect, useMemo, useRef, useState, type RefObject } from "react"
import { ListTree } from "lucide-react"
import { Button } from "@/ui/button"
import type { ReaderProps } from "../reader-registry"

type MarkdownAnchor =
  | {
      kind: "markdown"
      block: number
      start: number
      end: number
      quote: string
    }
  | {
      kind: "markdown"
      segments: { block: number; start: number; end: number; quote: string }[]
    }

const isMarkdownAnchor = (
  anchor: ReaderProps["threads"][number]["anchor"]
): anchor is MarkdownAnchor => anchor.kind === "markdown"

/** 把块内码点偏移换算为该文本节点内的 UTF-16 偏移（Range API 使用 UTF-16 单位）。
 * AC17-二轮：此前双码点分支提前返回，("😀x",1) 返回 0 而非 2。 */
const utf16Offset = (text: string, codepoints: number) => {
  let consumed = 0
  for (let index = 0; index < text.length;) {
    if (consumed >= codepoints) return index
    const point = text.codePointAt(index) ?? 0
    consumed += 1
    index += point > 0xffff ? 2 : 1
  }
  return text.length
}

// 仅移除块级结构引入的换行，保留行内元素之间的空格。
const normalizedTextNodes = new WeakSet<Text>()
export const pruneStructuralWhitespace = (element: HTMLElement) => {
  const containers = new Set([
    "DIV",
    "SECTION",
    "UL",
    "OL",
    "LI",
    "BLOCKQUOTE",
    "TABLE",
    "THEAD",
    "TBODY",
    "TR",
  ])
  const prune = (parent: Node) => {
    if (parent instanceof HTMLElement && parent.tagName === "PRE") {
      // marked 给代码块补的最后一个换行不属于源文本；只移除这一个。
      const code = parent.querySelector("code")
      const last = code?.lastChild
      if (last instanceof Text && !normalizedTextNodes.has(last)) {
        if (last.data.endsWith("\n")) last.data = last.data.slice(0, -1)
        normalizedTextNodes.add(last)
      }
      return
    }
    for (const child of Array.from(parent.childNodes)) {
      if (child instanceof Text) {
        if (
          parent instanceof HTMLElement &&
          containers.has(parent.tagName) &&
          child.data.includes("\n") &&
          !/\S/.test(child.data)
        ) {
          child.remove()
        } else if (
          child.previousSibling instanceof HTMLInputElement &&
          child.previousSibling.type === "checkbox" &&
          child.data.startsWith(" ") &&
          !normalizedTextNodes.has(child)
        ) {
          child.data = child.data.slice(1)
          normalizedTextNodes.add(child)
        }
      } else if (child.nodeType === Node.ELEMENT_NODE) prune(child)
    }
  }
  prune(element)
}

export type ProjectionSpan = { node: Text; start: number; length: number }

type Edge = "start" | "end"

// 只校正排版空白。按码点顺序双向映射，重复引文也保留原位置。
function alignText(rendered: string, frozen: string) {
  if (rendered === frozen) {
    const identity = (offset: number) => offset
    return { toFrozen: identity, toRendered: identity }
  }
  const left = [...rendered]
  const right = [...frozen]
  const forward: number[] = []
  const backward: number[] = []
  const space = /^[ \t\r\n\u00a0]$/
  let i = 0,
    j = 0
  while (i < left.length || j < right.length) {
    if (left[i] === right[j]) {
      forward[i] = j
      backward[j] = i
      i++
      j++
    } else if (i < left.length && space.test(left[i])) i++
    else if (j < right.length && space.test(right[j])) j++
    else return null
  }
  // 左端取下一个匹配字符，右端取上一个匹配字符之后。
  const map =
    (positions: number[], from: number, to: number) =>
    (offset: number, edge: Edge) => {
      if (edge === "start") {
        while (offset < from && positions[offset] === undefined) offset++
        return positions[offset] ?? to
      }
      while (offset > 0 && positions[offset - 1] === undefined) offset--
      return offset ? positions[offset - 1] + 1 : 0
    }
  return {
    toFrozen: map(forward, left.length, right.length),
    toRendered: map(backward, right.length, left.length),
  }
}

export function buildProjectionSpans(element: HTMLElement, frozen: string) {
  const spans: ProjectionSpan[] = []
  const parts: string[] = []
  // DOM 的 Range 使用 UTF-16，正文和中间映射统一按 Unicode 码点计数。
  let cpStart = 0
  const pushText = (node: Text) => {
    const text = node.data
    const cps = [...text].length
    if (cps === 0) return
    spans.push({ node, start: cpStart, length: cps })
    parts.push(text)
    cpStart += cps
  }
  const separator = (text: string) => {
    parts.push(text)
    cpStart += [...text].length
  }
  const visit = (node: Node) => {
    if (node instanceof Text) {
      pushText(node)
      return
    }
    if (!(node instanceof HTMLElement)) return
    if (node.tagName === "BR") {
      separator("\n")
      return
    }
    if (node instanceof HTMLImageElement) {
      separator(node.alt)
      return
    }
    if (node.tagName === "INPUT") return
    const children = Array.from(node.childNodes).filter(
      (child) =>
        !(child instanceof HTMLElement && child.hasAttribute("data-diagram"))
    )
    if (node instanceof HTMLTableElement) {
      Array.from(node.rows).forEach((row, rowIndex) => {
        if (rowIndex) separator("\n")
        Array.from(row.cells).forEach((cell, cellIndex) => {
          if (cellIndex) separator(" | ")
          visit(cell)
        })
      })
    } else if (node.tagName === "UL" || node.tagName === "OL") {
      const items = Array.from(node.children).filter(
        (child) => child.tagName === "LI"
      )
      items.forEach((child, index) => {
        if (index) separator("\n")
        visit(child)
      })
    } else if (node.tagName === "BLOCKQUOTE") {
      children.forEach((child, index) => {
        if (index) separator("\n")
        visit(child)
      })
    } else if (node.tagName === "LI") {
      let hasContent = false
      for (const child of children) {
        if (child instanceof HTMLInputElement) continue
        if (
          hasContent &&
          child instanceof HTMLElement &&
          ["UL", "OL", "P", "PRE", "BLOCKQUOTE", "TABLE"].includes(
            child.tagName
          )
        )
          separator(" ")
        const before = cpStart
        visit(child)
        hasContent ||= cpStart > before
      }
    } else {
      children.forEach(visit)
    }
  }
  visit(element)
  const alignment = alignText(parts.join(""), frozen)
  return alignment && { spans, ...alignment }
}

/** 定位：UTF-16 节点偏移 → 投影码点偏移；节点不在映射内返回 null（不猜测）。 */
export function projectionOffsetFor(
  spans: ProjectionSpan[],
  node: Node,
  utf16: number,
  edge: Edge
): number | null {
  const span = spans.find((item) => item.node === node)
  if (!span) {
    // 双击行尾或跨元素选择时，Range 端点可以是元素的子节点索引。
    // 按实际 DOM 边界排序映射，不能把合法元素端点误报为冻结内容损坏。
    if (
      (node.nodeType !== Node.ELEMENT_NODE &&
        !(node instanceof Text && !node.length)) ||
      utf16 < 0 ||
      utf16 > node.childNodes.length ||
      spans.length === 0
    )
      return null
    const boundary = document.createRange()
    boundary.setStart(node, utf16)
    boundary.collapse(true)
    let previous = 0
    for (const item of spans) {
      if (boundary.comparePoint(item.node, 0) >= 0)
        return edge === "start" ? item.start : previous
      previous = item.start + item.length
    }
    return previous
  }
  const text = (node as Text).data
  return span.start + [...text.slice(0, utf16)].length
}

// 跨修订只接受唯一、连续的原文。旧偏移不能直接套用到新正文。
export function locateQuote(
  anchor: MarkdownAnchor,
  blocks: { index: number; text: string }[],
  moved = false
) {
  const parts = "segments" in anchor ? anchor.segments : [anchor]
  const matches = parts.map((part) => {
    const original = blocks[part.block]?.text
    if (
      !moved &&
      original &&
      [...original].slice(part.start, part.end).join("") === part.quote
    )
      return part
    let hit: typeof part | undefined
    for (const block of blocks) {
      const offset = block.text.indexOf(part.quote)
      if (offset < 0) continue
      if (hit || block.text.lastIndexOf(part.quote) !== offset) return null
      const start = [...block.text.slice(0, offset)].length
      hit = {
        ...part,
        block: block.index,
        start,
        end: start + [...part.quote].length,
      }
    }
    return hit ?? null
  })
  const found = matches.filter((part) => part !== null)
  if (
    found.length !== parts.length ||
    found.some(
      (part, i) =>
        (i > 0 &&
          (part.block !== found[i - 1].block + 1 || part.start !== 0)) ||
        (i < found.length - 1 &&
          part.end !== [...blocks[part.block].text].length)
    )
  )
    return []
  return found
}

export function useMarkdownHighlights(
  rootRef: RefObject<HTMLDivElement | null>,
  blocks: NonNullable<ReaderProps["version"]["blocks"]>,
  threads: ReaderProps["threads"],
  name: string,
  revision?: string
) {
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const registry =
      typeof CSS !== "undefined" && "highlights" in CSS ? CSS.highlights : null
    registry?.delete(name)
    const anchors = threads.flatMap((thread) =>
      thread.status === "open" && isMarkdownAnchor(thread.anchor)
        ? locateQuote(
            thread.anchor,
            blocks,
            Boolean(
              thread.createdRevision &&
              revision &&
              thread.createdRevision !== revision
            )
          )
        : []
    )
    if (anchors.length === 0) return
    const ranges: Range[] = []
    const projections = new Map<
      number,
      ReturnType<typeof buildProjectionSpans>
    >()
    const collect = (blockIndex: number, startCp: number, endCp: number) => {
      if (!projections.has(blockIndex)) {
        const element = root.querySelector<HTMLElement>(
          '[data-block="' + blockIndex + '"]'
        )
        const frozen = blocks.find((block) => block.index === blockIndex)?.text
        if (!element || frozen === undefined) return
        projections.set(blockIndex, buildProjectionSpans(element, frozen))
      }
      const projection = projections.get(blockIndex)
      if (!projection) return
      const { spans, toRendered } = projection
      startCp = toRendered(startCp, "start")
      endCp = toRendered(endCp, "end")
      if (endCp <= startCp) return
      for (const span of spans) {
        const spanEnd = span.start + span.length
        if (spanEnd <= startCp || span.start >= endCp) continue
        const fromCp = Math.max(startCp, span.start) - span.start
        const toCp = Math.min(endCp, spanEnd) - span.start
        const range = document.createRange()
        range.setStart(span.node, utf16Offset(span.node.data, fromCp))
        range.setEnd(span.node, utf16Offset(span.node.data, toCp))
        if (!range.collapsed) ranges.push(range)
      }
    }
    for (const anchor of anchors)
      collect(anchor.block, anchor.start, anchor.end)
    if (ranges.length > 0 && typeof Highlight !== "undefined" && registry)
      registry.set(name, new Highlight(...ranges))
    return () => {
      registry?.delete(name)
    }
  }, [threads, blocks, rootRef, name, revision])
}

export function MarkdownReader({
  version,
  threads,
  containerRef,
  onSelect,
  onOpenThread,
}: ReaderProps) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [tocOpen, setTocOpen] = useState(false)
  // AC17：高亮按冻结投影偏移映射（block.start/end 为码点偏移），不再对原始 HTML 按
  // quote 正则替换——重复词、富文本、emoji、跨块与重叠意见均按偏移精确定位，
  // 且经 CSS Custom Highlight 呈现，不改写 DOM 属性。
  const resources = useNoteResources(version.versionId, version.revision)
  const blocks = useMemo(() => version.blocks ?? [], [version.blocks])
  useMarkdownHighlights(rootRef, blocks, threads, "v2-anchor", version.revision)

  const headings = useMemo(() => {
    return blocks
      .filter((block) => block.type === "heading" && block.text.trim())
      .map((block) => {
        const match = block.html.match(/^<h([1-6])\b/i)
        const level = match ? Number(match[1]) : 2
        return {
          index: block.index,
          level,
          text: block.text.trim(),
        }
      })
  }, [blocks])

  const jumpToHeading = (index: number) => {
    const el = rootRef.current?.querySelector<HTMLElement>(
      `[data-block="${index}"]`
    )
    el?.scrollIntoView({ behavior: "smooth", block: "start" })
    setTocOpen(false)
  }

  return (
    <div
      ref={containerRef}
      className="relative min-w-0 flex-1 overflow-auto bg-card px-4 py-6 sm:px-8 sm:py-10"
      onMouseUp={() => {
        const selection = window.getSelection()
        if (!selection?.isCollapsed || !selection.anchorNode || !onOpenThread) {
          onSelect()
          return
        }
        const node = selection.anchorNode
        const block = node.parentElement?.closest<HTMLElement>("[data-block]")
        if (!block || node.nodeType !== Node.TEXT_NODE) return
        const frozen = blocks.find(
          (item) => item.index === Number(block.dataset.block)
        )
        if (!frozen) return
        const projection = buildProjectionSpans(block, frozen.text)
        if (!projection) return
        const point = projectionOffsetFor(
          projection.spans,
          node,
          selection.anchorOffset,
          "start"
        )
        if (point === null) return
        const offset = projection.toFrozen(point, "start")
        const match = threads.find(
          (thread) =>
            thread.status === "open" &&
            isMarkdownAnchor(thread.anchor) &&
            locateQuote(
              thread.anchor,
              blocks,
              Boolean(
                thread.createdRevision &&
                thread.createdRevision !== version.revision
              )
            ).some(
              (part) =>
                part.block === Number(block.dataset.block) &&
                offset >= part.start &&
                offset < part.end
            )
        )
        if (match) onOpenThread(match.id)
      }}
    >
      {headings.length >= 2 && (
        <div
          className="sticky top-2 z-10 float-right ml-3"
          onMouseUp={(event) => event.stopPropagation()}
        >
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-expanded={tocOpen}
            aria-label="文档大纲"
            className="bg-card/90 backdrop-blur-xs"
            onClick={() => setTocOpen((open) => !open)}
          >
            <ListTree className="size-3.5" />
            大纲
          </Button>
          {tocOpen && (
            <nav
              aria-label="文档大纲"
              className="mt-1.5 max-h-72 w-60 overflow-auto rounded-lg border bg-popover/95 p-2 shadow-lg backdrop-blur-xs"
            >
              <ul className="flex flex-col gap-0.5">
                {headings.map((item) => (
                  <li key={item.index}>
                    <button
                      type="button"
                      onClick={() => jumpToHeading(item.index)}
                      className="w-full cursor-pointer truncate rounded px-2 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      style={{
                        paddingLeft: `${8 + Math.max(0, item.level - 1) * 10}px`,
                      }}
                    >
                      {item.text}
                    </button>
                  </li>
                ))}
              </ul>
            </nav>
          )}
        </div>
      )}
      <div
        ref={rootRef}
        data-image-gallery=""
        className="mx-auto max-w-3xl pb-20"
      >
        {blocks.map((block) => (
          <MarkdownHtml
            key={block.index}
            {...resources}
            prepare={pruneStructuralWhitespace}
            className="v2-block mb-3"
            data-block={block.index}
            data-block-kind={block.type}
            html={block.html}
          />
        ))}
      </div>
      <style>{markdownReaderStyles}</style>
    </div>
  )
}

export const markdownReaderStyles = `
  .v2-block h1 { font-size: 1.4rem; font-weight: 600; margin: 0.8rem 0 0.4rem; color: var(--foreground); }
  .v2-block h2 { font-size: 1.2rem; font-weight: 600; margin: 0.7rem 0 0.35rem; color: var(--foreground); }
  .v2-block h3 { font-size: 1.05rem; font-weight: 600; margin: 0.6rem 0 0.3rem; color: var(--foreground); }
  .v2-block p { margin: 0.4rem 0; line-height: 1.7; color: var(--foreground); }
  .v2-block ul, .v2-block ol { margin: 0.4rem 0 0.4rem 1.4rem; list-style: revert; color: var(--foreground); }
  .v2-block li { margin: 0.15rem 0; line-height: 1.6; }
  .v2-block blockquote { border-left: 3px solid var(--border); padding-left: 0.8rem; color: var(--muted-foreground); margin: 0.5rem 0; }
  .v2-block img { display: inline-block; max-width: min(100%, 560px); border-radius: 6px; }
  .v2-block pre { background: var(--muted); color: var(--foreground); padding: 12px; border-radius: 8px; overflow-x: auto; font-size: 0.85em; border: 1px solid var(--border); }
  .v2-block code { background: var(--muted); color: var(--foreground); padding: 1px 5px; border-radius: 4px; font-size: 0.9em; }
  .v2-block pre code { background: transparent; padding: 0; border: 0; }
  .v2-block table { border-collapse: collapse; margin: 0.5rem 0; }
  .v2-block th, .v2-block td { border: 1px solid var(--border); padding: 6px 10px; color: var(--foreground); }
  .v2-block th { background: var(--muted); font-weight: 600; }
  .v2-block a { color: var(--primary); text-decoration: underline; text-underline-offset: 2px; }
  ::highlight(v2-anchor), ::highlight(v2-left-anchor), ::highlight(v2-right-anchor) { background: rgba(250, 204, 21, 0.38); border-radius: 2px; }
`
