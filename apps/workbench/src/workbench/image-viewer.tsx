"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  Scan,
  X,
} from "lucide-react"
import { Button } from "@/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/ui/dialog"

export type Gallery = {
  images: HTMLImageElement[]
  index: number
  fullscreen?: boolean
}

export function galleryFor(
  image: HTMLImageElement,
  root: HTMLElement
): Gallery {
  const scope = root.closest("[data-image-gallery]") ?? root
  const images = Array.from(
    scope.querySelectorAll<HTMLImageElement>("img[data-note-image]")
  )
  const index = images.indexOf(image)
  return index < 0 ? { images: [image], index: 0 } : { images, index }
}

function filename(image: HTMLImageElement) {
  if (image.dataset.filename) return image.dataset.filename
  if (!URL.canParse(image.src)) return image.alt || "图片"
  const url = new URL(image.src)
  const raw =
    url.protocol === "http:" || url.protocol === "https:"
      ? url.pathname.split("/").pop()
      : ""
  if (raw) {
    try {
      return decodeURIComponent(raw)
    } catch {
      return raw
    }
  }
  return image.alt || "图片"
}

async function download(image: HTMLImageElement) {
  const response = await fetch(image.currentSrc || image.src, {
    referrerPolicy: "no-referrer",
    credentials: "same-origin",
  })
  if (!response.ok) throw new Error("下载失败")
  const blob = await response.blob()
  const type = blob.type.split(";")[0]
  const extension =
    /^image\/(png|apng|gif|jpe?g|webp|avif|bmp|ico|svg|tiff?)(?:\+xml)?$/i.exec(
      type
    )?.[1]
  const base = filename(image).replace(/[\\/:*?"<>|]/g, "_")
  const link = document.createElement("a")
  link.download = /\.(png|apng|gif|jpe?g|webp|avif|bmp|ico|svg|tiff?)$/i.test(
    base
  )
    ? base
    : base + "." + (extension ?? "img")
  link.href = URL.createObjectURL(blob)
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}

type Size = { width: number; height: number }
type View = { scale: number; x: number; y: number }
function clamp(view: View, box: Size, image: Size) {
  const bound = (offset: number, size: number, available: number) => {
    const limit = Math.max(0, (size * view.scale - available) / 2)
    return Math.min(limit, Math.max(-limit, offset))
  }
  return {
    ...view,
    x: bound(view.x, image.width, box.width),
    y: bound(view.y, image.height, box.height),
  }
}

function Action({
  label,
  children,
  onClick,
  disabled,
}: {
  label: string
  children: ReactNode
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      disabled={disabled}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {children}
    </Button>
  )
}

export function ImageViewer({
  gallery,
  close,
}: {
  gallery: Gallery
  close: () => void
}) {
  const [index, setIndex] = useState(gallery.index)
  const [full, setFull] = useState(false)
  const [notice, setNotice] = useState("")
  const panel = useRef<HTMLDivElement>(null)
  const count = gallery.images.length
  const current = gallery.images[index]

  useEffect(() => {
    const sync = () =>
      setFull(
        Boolean(panel.current && document.fullscreenElement === panel.current)
      )
    const frame = requestAnimationFrame(() => {
      if (gallery.fullscreen && document.fullscreenEnabled)
        void panel.current
          ?.requestFullscreen()
          .catch(() => setNotice("浏览器未允许全屏显示。"))
    })
    document.addEventListener("fullscreenchange", sync)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener("fullscreenchange", sync)
    }
  }, [gallery.fullscreen])

  function step(delta: number) {
    setNotice("")
    setIndex((i) => (i + delta + count) % count)
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent
        variant="reader"
        showCloseButton={false}
        className="h-[92dvh] w-[96vw] max-w-none"
        onMouseUp={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault()
            event.stopPropagation()
            step(event.key === "ArrowLeft" ? -1 : 1)
          }
        }}
      >
        <div
          ref={panel}
          className="flex h-full min-h-0 flex-col bg-background text-foreground"
        >
          <div className="flex items-center gap-1 border-b px-2 py-1.5">
            <DialogTitle
              className="min-w-0 flex-1 truncate px-1 text-sm"
              title={current.alt || filename(current)}
            >
              {current.alt || filename(current)}
            </DialogTitle>
            {count > 1 && (
              <>
                <Action label="上一张" onClick={() => step(-1)}>
                  <ChevronLeft />
                </Action>
                <span aria-live="polite" className="text-xs tabular-nums">
                  {index + 1} / {count}
                </span>
                <Action label="下一张" onClick={() => step(1)}>
                  <ChevronRight />
                </Action>
              </>
            )}
            {document.fullscreenEnabled && (
              <Action
                label={full ? "退出全屏" : "全屏查看"}
                onClick={() => {
                  const change = full
                    ? document.exitFullscreen()
                    : panel.current?.requestFullscreen()
                  void change?.catch(() => setNotice("浏览器未允许全屏显示。"))
                }}
              >
                {full ? <Minimize2 /> : <Maximize2 />}
              </Action>
            )}
            <Action label="关闭图片查看器" onClick={close}>
              <X />
            </Action>
          </div>
          {notice && (
            <p role="alert" className="px-3 py-1 text-xs text-destructive">
              {notice}
            </p>
          )}
          <ImageStage key={index} image={current} close={close} />
        </div>
      </DialogContent>
    </Dialog>
  )
}

function ImageStage({
  image,
  close,
}: {
  image: HTMLImageElement
  close: () => void
}) {
  const area = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; y: number; view: View } | null>(
    null
  )
  const [box, setBox] = useState<Size>({ width: 0, height: 0 })
  const [size, setSize] = useState<Size | null>(null)
  const [manual, setManual] = useState<View | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [downloadFailed, setDownloadFailed] = useState(false)
  const fit = size
    ? Math.min(16, box.width / size.width, box.height / size.height)
    : 1
  const minimum = Math.min(0.5, fit / 2)
  const view =
    manual && size ? clamp(manual, box, size) : { scale: fit, x: 0, y: 0 }

  useEffect(() => {
    const root = area.current!
    const observer = new ResizeObserver(([entry]) =>
      setBox({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      })
    )
    observer.observe(root)
    return () => observer.disconnect()
  }, [])

  function zoom(factor: number, x = 0, y = 0) {
    if (!size || !fit) return
    setManual((previous) => {
      const old = previous
        ? clamp(previous, box, size)
        : { scale: fit, x: 0, y: 0 }
      const scale = Math.max(minimum, Math.min(16, old.scale * factor))
      const ratio = scale / old.scale
      return clamp(
        { scale, x: x - (x - old.x) * ratio, y: y - (y - old.y) * ratio },
        box,
        size
      )
    })
  }

  useEffect(() => {
    const root = area.current!
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const rect = root.getBoundingClientRect()
      zoom(
        event.deltaY < 0 ? 1.15 : 1 / 1.15,
        event.clientX - rect.left - rect.width / 2,
        event.clientY - rect.top - rect.height / 2
      )
    }
    root.addEventListener("wheel", wheel, { passive: false })
    return () => root.removeEventListener("wheel", wheel)
  })

  function originalOrFit() {
    setManual(view.scale === 1 ? null : { scale: 1, x: 0, y: 0 })
  }

  return (
    <>
      <div
        ref={area}
        className="relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden bg-muted/60 select-none"
        onClick={(event) => {
          if (event.target === event.currentTarget) close()
        }}
      >
        {failed ? (
          <div role="alert" className="flex items-center gap-2 text-sm">
            图片加载失败
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setFailed(false)
                setAttempt((n) => n + 1)
              }}
            >
              重试
            </Button>
          </div>
        ) : (
          <>
            {!size && (
              <span
                role="status"
                className="absolute text-sm text-muted-foreground"
              >
                正在加载图片…
              </span>
            )}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              key={attempt}
              referrerPolicy="no-referrer"
              src={image.currentSrc || image.src}
              alt={image.alt}
              draggable={false}
              onLoad={(event) => {
                const { naturalWidth, naturalHeight } = event.currentTarget
                setSize({
                  width: Number(image.dataset.diagramWidth) || naturalWidth,
                  height: Number(image.dataset.diagramHeight) || naturalHeight,
                })
              }}
              onError={() => {
                setSize(null)
                setFailed(true)
              }}
              className="max-w-none shrink-0 cursor-grab active:cursor-grabbing"
              style={{
                visibility: size ? "visible" : "hidden",
                width: size?.width,
                height: size?.height,
                transform:
                  "translate(" +
                  view.x +
                  "px," +
                  view.y +
                  "px) scale(" +
                  view.scale +
                  ")",
                background: image.closest("[data-diagram]")
                  ? "white"
                  : undefined,
              }}
              onDoubleClick={originalOrFit}
              onPointerDown={(event) => {
                if (!event.isPrimary || event.button !== 0) return
                event.currentTarget.setPointerCapture(event.pointerId)
                drag.current = {
                  id: event.pointerId,
                  x: event.clientX,
                  y: event.clientY,
                  view,
                }
              }}
              onPointerMove={(event) => {
                const start = drag.current
                if (!start || start.id !== event.pointerId || !size) return
                setManual(
                  clamp(
                    {
                      scale: start.view.scale,
                      x: start.view.x + event.clientX - start.x,
                      y: start.view.y + event.clientY - start.y,
                    },
                    box,
                    size
                  )
                )
              }}
              onLostPointerCapture={() => {
                drag.current = null
              }}
            />
          </>
        )}
      </div>
      {downloadFailed && (
        <p role="alert" className="px-3 pt-2 text-center text-xs">
          无法下载图片，可能是来源网站限制了跨域读取。{" "}
          <a
            className="underline"
            href={image.currentSrc || image.src}
            target="_blank"
            rel="noopener noreferrer"
          >
            打开原图
          </a>
        </p>
      )}
      <div className="flex flex-wrap items-center justify-center gap-1 border-t p-2">
        <Action
          label="缩小"
          disabled={!size || view.scale <= minimum}
          onClick={() => zoom(1 / 1.25)}
        >
          <Minus />
        </Action>
        <Button
          size="sm"
          variant="ghost"
          className="min-w-16 tabular-nums"
          disabled={!size}
          title="原始尺寸"
          onClick={originalOrFit}
        >
          {size ? Math.round(view.scale * 100) + "%" : "—"}
        </Button>
        <Action
          label="放大"
          disabled={!size || view.scale >= 16}
          onClick={() => zoom(1.25)}
        >
          <Plus />
        </Action>
        <Action
          label="适应窗口"
          disabled={!size}
          onClick={() => setManual(null)}
        >
          <Scan />
        </Action>
        <Action
          label="下载原图"
          disabled={!size || saving}
          onClick={() => {
            setSaving(true)
            setDownloadFailed(false)
            void download(image)
              .catch(() => setDownloadFailed(true))
              .finally(() => setSaving(false))
          }}
        >
          <Download />
        </Action>
      </div>
    </>
  )
}
