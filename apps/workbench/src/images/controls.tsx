import { cropFile } from "./reference-model"
import { MediaPicker, MediaLink } from "./media-picker"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { ArrowLeft, Film, ImageOff, Plus, X } from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Textarea } from "@/ui/textarea"
import { Dialog, DialogContent, DialogTitle } from "@/ui/dialog"
import {
  caption,
  photoTags,
  providers,
  url,
  type Fields,
  type Photo,
} from "./model"

export function Field({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  return (
    <label className="grid min-w-0 gap-1.5 text-xs font-medium text-muted-foreground">
      {title}
      {children}
    </label>
  )
}
export function Choose({
  value,
  options,
  change,
  label,
}: {
  value: string
  options: string[]
  change: (v: string) => void
  label: string
}) {
  return (
    <select
      aria-label={label}
      className="h-8 w-full min-w-0 truncate rounded-lg border bg-card px-2 text-sm font-normal text-foreground focus:outline-primary"
      value={value}
      onChange={(e) => change(e.target.value)}
    >
      {options.map((v) => (
        <option key={v} value={v}>
          {v}
        </option>
      ))}
    </select>
  )
}
export function Text({
  f,
  set,
  k,
  title,
  placeholder = "",
  long = false,
}: {
  f: Fields
  set: (f: Fields) => void
  k: string
  title: string
  placeholder?: string
  long?: boolean
}) {
  const props = {
    value: f[k] || "",
    placeholder,
    className: "text-foreground font-normal",
    title: f[k] || title,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      set({ ...f, [k]: e.target.value }),
  }
  return (
    <Field title={title}>
      {long ? <Textarea {...props} rows={4} /> : <Input {...props} />}
    </Field>
  )
}

export function Params({ f, set }: { f: Fields; set: (f: Fields) => void }) {
  const local = !["GPT", "Gemini", "手动"].includes(f.provider)
  const field = (k: string, title: string, placeholder?: string) => (
    <Text {...{ f, set, k, title, placeholder }} />
  )
  return (
    <div className="grid min-w-0 gap-3">
      <Field title="执行方式">
        <Choose
          value={f.provider}
          options={providers}
          label="执行方式"
          change={(provider) => {
            const next: Fields = {
              ...f,
              provider,
              model:
                provider === "Colab"
                  ? "Qwen/Qwen-Image-2.1"
                  : !["GPT", "Gemini"].includes(provider)
                    ? ""
                    : provider + " Image",
              preset: "",
              presetName: "",
            }
            for (const k of [
              "extra",
              "checkpoint",
              "modelPath",
              "adapter",
              "presetRev",
              "baseSeed",
              "walkSeed",
              "sampleIndex",
              "lora",
              "weight",
              "trigger",
              "precision",
              "steps",
              "cfg",
              "seed",
            ])
              delete next[k]
            if (!["GPT", "Gemini", "手动"].includes(provider))
              Object.assign(next, { steps: "28", cfg: "4", precision: "BF16" })
            set(next)
          }}
        />
      </Field>
      {!f.modelId && field("model", "模型")}
      <div className="grid grid-cols-2 gap-2">
        {field("size", "尺寸 / 比例")}
        {field("count", "生成数量")}
      </div>
      {local && (
        <>
          {!f.stack && field("lora", "风格 LoRA")}
          <div className="grid grid-cols-2 gap-2">
            {!f.stack && field("weight", "强度")}
            {field("precision", "精度")}
            {field("steps", "步数")}
            {field("cfg", "CFG")}
          </div>
          {field("seed", "Seed", "随机")}
          {!f.stack && field("trigger", "触发词")}
        </>
      )}
      {field("extra", "其他参数")}
    </div>
  )
}

function CropPicture({
  photo,
  className,
  full,
}: {
  photo: Photo
  className: string
  full: boolean
}) {
  const [src, set] = useState("")
  const [failed, fail] = useState(false)
  const [retry, again] = useState(0)
  useEffect(() => {
    const c = new AbortController()
    let object = ""
    fetch(
      url(photo.src) +
        (!full && !photo.src.startsWith("blob:") ? "&size=thumb" : ""),
      { signal: c.signal }
    )
      .then((r) => {
        if (!r.ok) throw Error()
        return r.blob()
      })
      .then((b) => cropFile(b, photo.crop!))
      .then((b) => {
        if (!c.signal.aborted) {
          object = URL.createObjectURL(b)
          set(object)
        }
      })
      .catch(() => {
        if (!c.signal.aborted) fail(true)
      })
    return () => {
      c.abort()
      if (object) URL.revokeObjectURL(object)
    }
  }, [photo.src, photo.crop, full, retry])
  if (failed)
    return (
      <span
        className="text-xs"
        onClick={(e) => {
          e.stopPropagation()
          fail(false)
          again(retry + 1)
        }}
      >
        局部预览失败，点此重试
      </span>
    )
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={photo.region || photo.detail || photo.role}
      className={"h-full w-full " + className}
    />
  ) : (
    <span className="text-xs">裁剪中…</span>
  )
}
export function isVideo(photo?: Photo) {
  return (
    !!photo &&
    (photo.mediaType === "video" ||
      /\.(mp4|webm|mov|m4v)$/i.test(photo.detail || ""))
  )
}
export function isSupportedMediaFile(file: File) {
  if (/^(image\/(jpeg|webp|png)|video\/(mp4|webm|quicktime))$/.test(file.type))
    return true
  return /\.(jpe?g|png|webp|mp4|webm|mov|m4v)$/i.test(file.name || "")
}
export function isVideoFile(file: File) {
  return (
    file.type.startsWith("video/") ||
    /\.(mp4|webm|mov|m4v)$/i.test(file.name || "")
  )
}
export function Picture({
  photo,
  className = "",
  full = false,
}: {
  full?: boolean
  photo: Photo
  className?: string
}) {
  const [broken, setBroken] = useState("")
  const video = isVideo(photo)
  if (photo.crop)
    return (
      <CropPicture
        key={photo.src + photo.crop}
        {...{ photo, className, full }}
      />
    )
  if (video && full && broken !== photo.src)
    return (
      <video
        key={photo.src}
        controls
        playsInline
        preload="metadata"
        className={"h-full w-full " + className}
        src={url(photo.src)}
        onError={() => setBroken(photo.src)}
      />
    )
  if (video && !full)
    return (
      <span className="flex h-full w-full flex-col items-center justify-center gap-0.5 bg-zinc-900 text-white">
        <Film className="size-4" />
        <span className="text-[10px] leading-none">视频</span>
      </span>
    )
  return broken === photo.src ? (
    <span className="flex h-full items-center justify-center gap-1 text-xs text-muted-foreground">
      <ImageOff size={15} />
      {video ? "视频不可用" : "图片不可用"}
    </span>
  ) : (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      loading="lazy"
      src={
        url(photo.src) +
        (!full && !photo.src.startsWith("blob:") ? "&size=thumb" : "")
      }
      alt={photo.detail || photo.role}
      className={"h-full w-full " + className}
      onError={() => setBroken(photo.src)}
    />
  )
}
export function Preview({
  photo,
  close,
}: {
  photo: Photo | null
  close: () => void
}) {
  return (
    <Dialog
      open={!!photo}
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <DialogContent variant="reader" className="p-4">
        <DialogTitle className="truncate pr-8">
          {photo && caption(photo)}
        </DialogTitle>
        {photo && (
          <>
            {" "}
            <MediaLink key={photo.src} photo={photo} />
            <div className="h-[65dvh]">
              <Picture full photo={photo} className="object-contain" />
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

// The draft survives navigation, so its owning page manages object URLs.
export function useLocalPhotos(photos: Photo[], outputs: Photo[]) {
  const previous = useRef(new Set<string>())
  useEffect(() => {
    const current = new Set(
      [...photos, ...outputs]
        .map((p) => p.src)
        .filter((src) => src.startsWith("blob:"))
    )
    for (const src of previous.current)
      if (!current.has(src)) URL.revokeObjectURL(src)
    previous.current = current
  }, [photos, outputs])
  useEffect(
    () => () => {
      for (const src of previous.current) URL.revokeObjectURL(src)
    },
    []
  )
}

export function Upload({
  role,
  add,
  children,
}: {
  role: string
  add: (p: Photo[]) => void
  children?: ReactNode
}) {
  const ref = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        type="file"
        hidden
        ref={ref}
        multiple
        accept="image/jpeg,image/png,image/webp"
        onChange={(e) => {
          const photos = Array.from(e.target.files || []).map((file) => ({
            src: URL.createObjectURL(file),
            role,
            detail: file.name,
            origin: "",
          }))
          e.target.value = ""
          if (photos.length) add(photos)
        }}
      />
      <Button variant="outline" size="sm" onClick={() => ref.current?.click()}>
        <Plus />
        {children || "添加图片"}
      </Button>
      <MediaPicker role={role} add={add} />
    </>
  )
}

export function PhotoList({
  photos,
  options,
  change,
  view,
  portrait = false,
}: {
  photos: Photo[]
  options: string[]
  change: (p: Photo[]) => void
  view: (p: Photo) => void
  portrait?: boolean
}) {
  return (
    <div className="grid gap-2">
      {photos.map((p, i) => {
        const patch = (values: Partial<Photo>) =>
          change(photos.map((a, j) => (i === j ? { ...p, ...values } : a)))
        return (
          <div
            key={p.src + i}
            className="iw-photo flex min-w-0 items-center gap-2"
          >
            <button
              className="size-[74px] shrink-0 overflow-hidden rounded-lg bg-muted"
              onClick={() => view(p)}
            >
              <Picture photo={p} className="object-cover" />
            </button>
            <div className="grid min-w-0 flex-1 gap-1">
              <div className="flex gap-1">
                <Choose
                  label="图片用途"
                  options={
                    portrait
                      ? options
                      : Array.from(new Set([...options, p.role]))
                  }
                  value={portrait && p.role !== "原图" ? "设定图" : p.role}
                  change={(role) =>
                    patch(
                      portrait
                        ? { role, tags: photoTags(p).join(",") }
                        : { role }
                    )
                  }
                />
                {i > 0 && (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="前移"
                    title="前移"
                    onClick={() => {
                      const next = photos.slice()
                      next.splice(i, 1)
                      next.splice(i - 1, 0, p)
                      change(next)
                    }}
                  >
                    <ArrowLeft />
                  </Button>
                )}
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="移除"
                  onClick={() => change(photos.filter((_, j) => j !== i))}
                >
                  <X />
                </Button>
              </div>
              <Input
                aria-label="图片描述"
                value={p.detail}
                placeholder="图片描述"
                onChange={(e) => patch({ detail: e.target.value })}
              />
              {portrait && (
                <Input
                  aria-label="图片标签"
                  placeholder="标签，用逗号分隔"
                  value={p.tags ?? photoTags(p).join(",")}
                  onChange={(e) => patch({ tags: e.target.value })}
                />
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
