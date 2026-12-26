import { useEffect, useRef, useState } from "react"
import { ArrowLeft, ArrowRight, LayoutGrid, Loader2 } from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Dialog, DialogContent, DialogTitle } from "@/ui/dialog"
import { url, type Photo } from "./model"

type LayoutId = "row2" | "row3" | "hero3" | "grid4"

type Slot = { x: number; y: number; w: number; h: number }

const layouts: Record<
  LayoutId,
  { label: string; width: number; height: number; min: number; max: number; slots: (gap: number, w: number, h: number) => Slot[] }
> = {
  row2: {
    label: "双图并排 (3:2)",
    width: 2048,
    height: 1366,
    min: 2,
    max: 2,
    slots: (g, w, h) => {
      const cw = (w - g * 3) / 2
      const ch = h - g * 2
      return [
        { x: g, y: g, w: cw, h: ch },
        { x: g * 2 + cw, y: g, w: cw, h: ch },
      ]
    },
  },
  row3: {
    label: "三图横排 (16:9)",
    width: 2048,
    height: 1152,
    min: 3,
    max: 3,
    slots: (g, w, h) => {
      const cw = (w - g * 4) / 3
      const ch = h - g * 2
      return [0, 1, 2].map((i) => ({
        x: g + i * (cw + g),
        y: g,
        w: cw,
        h: ch,
      }))
    },
  },
  hero3: {
    label: "1大2小 (3:2)",
    width: 2048,
    height: 1366,
    min: 3,
    max: 3,
    slots: (g, w, h) => {
      const leftW = Math.round((w - g * 3) * 0.56)
      const rightW = w - g * 3 - leftW
      const rightH = (h - g * 3) / 2
      return [
        { x: g, y: g, w: leftW, h: h - g * 2 },
        { x: g * 2 + leftW, y: g, w: rightW, h: rightH },
        { x: g * 2 + leftW, y: g * 2 + rightH, w: rightW, h: rightH },
      ]
    },
  },
  grid4: {
    label: "2×2 四格 (4:3)",
    width: 2048,
    height: 1536,
    min: 4,
    max: 4,
    slots: (g, w, h) => {
      const cw = (w - g * 3) / 2
      const ch = (h - g * 3) / 2
      return [
        { x: g, y: g, w: cw, h: ch },
        { x: g * 2 + cw, y: g, w: cw, h: ch },
        { x: g, y: g * 2 + ch, w: cw, h: ch },
        { x: g * 2 + cw, y: g * 2 + ch, w: cw, h: ch },
      ]
    },
  },
}

function defaultLayout(count: number): LayoutId {
  if (count === 2) return "row2"
  if (count === 3) return "hero3"
  return "grid4"
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = "anonymous"
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error("原图加载失败，请确认素材可用"))
    img.src = src.startsWith("blob:") ? src : `${url(src)}&size=original`
  })
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  slot: Slot
) {
  const ir = img.naturalWidth / img.naturalHeight
  const sr = slot.w / slot.h
  let sx = 0
  let sy = 0
  let sw = img.naturalWidth
  let sh = img.naturalHeight
  if (ir > sr) {
    sw = img.naturalHeight * sr
    sx = (img.naturalWidth - sw) / 2
  } else {
    sh = img.naturalWidth / sr
    // Slight top bias for portraits so heads are not cropped.
    sy = (img.naturalHeight - sh) * 0.22
  }
  ctx.drawImage(img, sx, sy, sw, sh, slot.x, slot.y, slot.w, slot.h)
}

export function SheetComposer({
  open,
  characterName,
  initialPhotos,
  busy,
  onClose,
  onSave,
}: {
  open: boolean
  characterName: string
  initialPhotos: Photo[]
  busy?: boolean
  onClose: () => void
  onSave: (photo: Photo, asBaseline: boolean) => void
}) {
  const [ordered, setOrdered] = useState<Photo[]>(initialPhotos)
  const [layout, setLayout] = useState<LayoutId>(() =>
    defaultLayout(initialPhotos.length)
  )
  const [title, setTitle] = useState(
    `${characterName} · 脸部多角度实拍母版`
  )
  const [tag, setTag] = useState("脸部设定")
  const [asBaseline, setAsBaseline] = useState(false)
  const [rendered, setRendered] = useState<{ photos: Photo[]; layout: LayoutId; error?: string }>()
  const hasVideo = ordered.some((p) => p.mediaType === "video")
  const loading = !hasVideo && (rendered?.photos !== ordered || rendered.layout !== layout)
  const error = hasVideo ? "拼版仅支持图片，请移除视频" : !loading && rendered?.error
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  const availableLayouts = (Object.keys(layouts) as LayoutId[]).filter(
    (k) => ordered.length >= layouts[k].min && ordered.length <= layouts[k].max
  )

  useEffect(() => {
    if (!open || !ordered.length || hasVideo) return
    const cfg = layouts[layout] || layouts[defaultLayout(ordered.length)]
    let cancelled = false
    Promise.all(ordered.map((p) => loadImage(p.src)))
      .then((imgs) => {
        if (cancelled) return
        const canvas = canvasRef.current
        if (!canvas) return
        canvas.width = cfg.width
        canvas.height = cfg.height
        const ctx = canvas.getContext("2d")
        if (!ctx) throw Error("无法创建画布")
        ctx.fillStyle = "#ffffff"
        ctx.fillRect(0, 0, cfg.width, cfg.height)
        const slots = cfg.slots(14, cfg.width, cfg.height)
        slots.forEach((slot, idx) => {
          if (imgs[idx]) drawCover(ctx, imgs[idx], slot)
        })
        setRendered({ photos: ordered, layout })
      })
      .catch((e) => {
        if (!cancelled) setRendered({ photos: ordered, layout,
          error: e instanceof Error ? e.message : "拼版渲染失败" })
      })
    return () => {
      cancelled = true
    }
  }, [open, ordered, layout, hasVideo])

  function move(idx: number, delta: -1 | 1) {
    const target = idx + delta
    if (target < 0 || target >= ordered.length) return
    const next = [...ordered]
    const [item] = next.splice(idx, 1)
    next.splice(target, 0, item)
    setOrdered(next)
  }

  function handleSave() {
    const canvas = canvasRef.current
    if (!canvas || loading || error) return
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          setRendered({ photos: ordered, layout, error: "导出拼版图片失败" })
          return
        }
        const blobUrl = URL.createObjectURL(blob)
        onSave(
          {
            src: blobUrl,
            role: "设定图",
            tags: tag,
            detail: title.trim() || `${characterName} · 多角度实拍母版`,
            origin: "",
            memo: `无损实拍拼版（${ordered.map((p) => p.detail || p.role).join(" / ")}）`,
          },
          asBaseline
        )
      },
      "image/jpeg",
      0.94
    )
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent variant="reader" className="gap-4 p-5">
        <DialogTitle className="flex items-center gap-2">
          <LayoutGrid className="size-4" />
          无损实拍拼版（2K 原图直拼，零 AI 重绘）
        </DialogTitle>

        <div className="flex flex-wrap items-center gap-2">
          {availableLayouts.map((k) => (
            <Button
              key={k}
              size="xs"
              variant={layout === k ? "default" : "outline"}
              onClick={() => setLayout(k)}
            >
              {layouts[k].label}
            </Button>
          ))}
        </div>

        <div className="relative flex max-h-[46vh] items-center justify-center overflow-hidden rounded-xl border bg-muted/30 p-2">
          <canvas
            ref={canvasRef}
            className="max-h-[43vh] max-w-full rounded object-contain shadow-xs"
          />
          {loading && (
            <div className="absolute inset-0 flex items-center justify-center gap-2 bg-background/70 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              正在加载高清原图并拼版…
            </div>
          )}
        </div>

        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {ordered.map((p, idx) => (
            <div
              key={p.src + idx}
              className="flex items-center gap-1 rounded-md border bg-muted/40 px-2 py-1 text-xs"
            >
              <span className="font-medium">#{idx + 1}</span>
              <span className="max-w-28 truncate text-muted-foreground">
                {p.detail || p.role}
              </span>
              <button
                type="button"
                disabled={idx === 0}
                onClick={() => move(idx, -1)}
                className="rounded p-0.5 hover:bg-muted disabled:opacity-30"
                title="前移"
              >
                <ArrowLeft className="size-3" />
              </button>
              <button
                type="button"
                disabled={idx === ordered.length - 1}
                onClick={() => move(idx, 1)}
                className="rounded p-0.5 hover:bg-muted disabled:opacity-30"
                title="后移"
              >
                <ArrowRight className="size-3" />
              </button>
            </div>
          ))}
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="母版名称"
            className="h-8 text-xs"
          />
          <div className="flex items-center gap-1.5">
            {["脸部设定", "全身设定"].map((t) => (
              <Button
                key={t}
                size="xs"
                variant={tag === t ? "secondary" : "outline"}
                onClick={() => setTag(t)}
              >
                {t}
              </Button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={asBaseline}
              onChange={(e) => setAsBaseline(e.target.checked)}
            />
            保存后同时设为「第 1 默认基准图」
          </label>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>
              取消
            </Button>
            <Button
              size="sm"
              disabled={busy || loading || !!error}
              onClick={handleSave}
            >
              保存为角色设定图
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
