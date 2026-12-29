"use client"

import { useEffect, useRef, useState } from "react"
import { CodeXml, Maximize2, Minus, Plus } from "lucide-react"
import { Button } from "@/ui/button"

async function loadMermaid() {
  const { default: mermaid } = await import("mermaid")
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    htmlLabels: false,
    theme: "neutral",
  })
  return mermaid
}

let library: ReturnType<typeof loadMermaid> | undefined

const cache = new Map<string, string>()
let queue = Promise.resolve()
async function renderDiagram(source: string, disposed: () => boolean) {
  if (source.length > 50000) throw new Error("图表过大")
  const task = queue.then(async () => {
    if (disposed()) return ""
    const saved = cache.get(source)
    if (saved) return saved
    const mermaid = await (library ??= loadMermaid().catch((e) => {
      library = undefined
      throw e
    }))
    if (disposed()) return ""
    const { svg } = await mermaid.render("note-" + crypto.randomUUID(), source)
    if (svg.length < 1000000) {
      if (cache.size >= 24) cache.delete(cache.keys().next().value!)
      cache.set(source, svg)
    }
    return svg
  })
  queue = task.then(
    () => {},
    () => {}
  )
  return task
}
export function MermaidDiagram({
  pre,
  source,
  onPreview,
}: {
  pre: HTMLElement
  source: string
  onPreview: (image: HTMLImageElement, fullscreen?: boolean) => void
}) {
  const [visible, activate] = useState(() => !pre.previousElementSibling || !window.IntersectionObserver)
  useEffect(() => {
    const target = pre.previousElementSibling
    if (!target || !window.IntersectionObserver) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          activate(true)
          observer.disconnect()
        }
      },
      { rootMargin: "400px" }
    )
    observer.observe(target)
    return () => observer.disconnect()
  }, [pre])
  const diagram = useRef<HTMLImageElement>(null)
  const [url, setUrl] = useState("")
  const [bounds, setBounds] = useState<number[]>([])
  const [failed, setFailed] = useState(false)
  const [showSource, setShowSource] = useState(false)
  const [zoom, setZoom] = useState(100)
  const [attempt, retry] = useState(0)

  useEffect(() => {
    pre.toggleAttribute("hidden", !showSource && !failed)
  }, [pre, showSource, failed])

  useEffect(() => {
    if (!visible) return
    let disposed = false
    let image = ""
    const timer = window.setTimeout(async () => {
      try {
        const svg = await renderDiagram(source, () => disposed)
        if (disposed) return
        // Percentage-sized SVGs can report a 300px intrinsic width in an img.
        const viewBox = svg.match(/<svg\b[^>]*\bviewBox="([^"]+)"/i)?.[1]
        setBounds(
          viewBox
            ?.trim()
            .split(/[\s,]+/)
            .map(Number) ?? []
        )
        // An image keeps SVG scripts, links and styles out of the note DOM.
        image = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }))
        setUrl(image)
      } catch {
        if (!disposed) setFailed(true)
      }
    }, 200)
    return () => {
      disposed = true
      clearTimeout(timer)
      if (image) URL.revokeObjectURL(image)
    }
  }, [source, attempt, visible])

  return (
    <div className="flex max-w-full min-w-0 flex-col rounded-lg border bg-background text-foreground">
      <div className="flex flex-wrap items-center justify-end gap-1 p-1 select-none">
        {failed ? (
          <>
            <span
              role="alert"
              className="mr-auto pl-2 text-xs text-destructive"
            >
              图表渲染失败，请检查 Mermaid 源码。
            </span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                setFailed(false)
                setUrl("")
                retry((n) => n + 1)
              }}
            >
              重试
            </Button>
          </>
        ) : url ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="显示源码"
              aria-pressed={showSource}
              onClick={() => setShowSource(!showSource)}
            >
              <CodeXml />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="缩小"
              disabled={zoom <= 25}
              onClick={() => setZoom(zoom - 25)}
            >
              <Minus />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              title="重置缩放"
              onClick={() => setZoom(100)}
            >
              {zoom}%
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="放大"
              disabled={zoom >= 800}
              onClick={() => setZoom(zoom + 25)}
            >
              <Plus />
            </Button>
            {document.fullscreenEnabled && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="全屏查看"
                onClick={() => {
                  if (diagram.current) onPreview(diagram.current, true)
                }}
              >
                <Maximize2 />
              </Button>
            )}
          </>
        ) : (
          <span role="status" className="p-1 text-xs text-muted-foreground">
            正在绘制图表…
          </span>
        )}
      </div>
      {url && !failed && (
        <div className="max-h-[70vh] overflow-auto rounded-b-lg bg-white">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            ref={diagram}
            data-note-image=""
            data-filename="Mermaid.svg"
            data-diagram-width={bounds[2]}
            data-diagram-height={bounds[3]}
            tabIndex={0}
            role="button"
            aria-label="查看 Mermaid 大图"
            className="cursor-zoom-in"
            onClick={(event) => onPreview(event.currentTarget)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault()
                onPreview(event.currentTarget)
              }
            }}
            alt="Mermaid 图表"
            src={url}
            onError={() => setFailed(true)}
            style={{
              display: "block",
              width: zoom + "%",
              maxWidth: "none",
              height: "auto",
              margin: "0 auto",
            }}
          />
        </div>
      )}
    </div>
  )
}
