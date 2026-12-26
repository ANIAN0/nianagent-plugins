import { useEffect, useRef, useState, type CSSProperties } from "react"
import type { PluginWebSDK } from "@moon/plugin-sdk"
import { createSharedPrimitives, errorText } from "./shared"
import type { Media, Pack } from "./types"

async function copyImage(url: string) {
  const png = async () => {
    const bitmap = await createImageBitmap(await (await fetch(url)).blob())
    try {
      const canvas = document.createElement("canvas")
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const context = canvas.getContext("2d")
      if (!context) throw new Error("无法读取三视图。")
      context.drawImage(bitmap, 0, 0)
      return await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (result) => (result ? resolve(result) : reject(new Error("无法转换三视图。"))),
          "image/png"
        )
      )
    } finally {
      bitmap.close()
    }
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png() })])
}

export function createCharacterAssets(sdk: PluginWebSDK) {
  const { Button } = sdk.ui
  const { getMedia } = createSharedPrimitives(sdk)

  function Asset({ pack, media, play }: { pack: Pack; media: Media; play?: boolean }) {
    const [result, setResult] = useState<{ path: string; url?: string }>({ path: "" })
    const [broken, setBroken] = useState(false)
    useEffect(() => {
      const controller = new AbortController()
      void getMedia(pack.id, media.src, controller.signal).then(
        (url) => {
          if (!controller.signal.aborted) setResult({ path: media.src, url })
        },
        () => {
          if (!controller.signal.aborted) setResult({ path: media.src })
        }
      )
      return () => controller.abort()
    }, [pack.id, media.src])
    const frames = media.frames ?? 1
    const steps = media.loop === false ? frames - 1 : frames
    const geometry = { aspectRatio: pack.naturalSize.width / pack.naturalSize.height }
    return (
      <div className="relative w-full overflow-hidden" style={geometry} aria-hidden="true">
        {result.path === media.src && result.url && !broken ? (
          <img
            data-playing={play && frames > 1 ? "" : undefined}
            className="moon-pet-preview-strip block h-full max-w-none"
            alt=""
            draggable={false}
            src={result.url}
            onError={() => setBroken(true)}
            style={
              {
                width: `${frames * 100}%`,
                "--pet-strip-steps": Math.max(1, steps),
                "--pet-strip-end": `-${(100 * steps) / frames}%`,
                "--pet-strip-duration": `${steps / (media.fps ?? 1)}s`,
                "--pet-strip-repeat": media.loop === false ? "1" : "infinite",
              } as CSSProperties
            }
          />
        ) : result.path === media.src ? (
          <span className="absolute inset-0 grid place-items-center text-xs text-muted-foreground">
            不可用
          </span>
        ) : (
          <span className="absolute inset-0 grid place-items-center text-xs text-muted-foreground">
            加载中
          </span>
        )}
      </div>
    )
  }

  function UploadButton({
    label,
    accept,
    disabled,
    upload,
  }: {
    label: string
    accept: string
    disabled: boolean
    upload: (file: File) => void
  }) {
    const input = useRef<HTMLInputElement>(null)
    return (
      <>
        <Button
          size="sm"
          variant="outline"
          className="h-7 px-2.5 text-xs"
          disabled={disabled}
          onClick={() => input.current?.click()}
        >
          {label}
        </Button>
        <input
          ref={input}
          type="file"
          accept={accept}
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ""
            if (file) upload(file)
          }}
        />
      </>
    )
  }

  function ReferenceImage({
    id,
    path,
    index,
    report,
  }: {
    id: string
    path: string
    index: number
    report: (message: string) => void
  }) {
    const [url, setUrl] = useState("")
    const [failed, setFailed] = useState(false)
    useEffect(() => {
      const controller = new AbortController()
      void getMedia(id, path, controller.signal).then(setUrl, () => {
        if (!controller.signal.aborted) setFailed(true)
      })
      return () => controller.abort()
    }, [id, path])
    return (
      <>
        <div className="grid h-28 place-items-center overflow-hidden rounded-lg bg-muted/35 p-1">
          {url ? (
            <img src={url} alt={`三视图 ${index + 1}`} className="h-full w-full object-contain" />
          ) : (
            <span className="text-xs text-muted-foreground">
              {failed ? "读取失败" : "加载中…"}
            </span>
          )}
        </div>
        <Button
          size="sm"
          variant="outline"
          className="h-7 px-2.5 text-xs"
          disabled={!url}
          onClick={() => {
            void copyImage(url).then(
              () => report("已复制三视图。"),
              (error) => report(errorText(error))
            )
          }}
        >
          复制
        </Button>
      </>
    )
  }

  return {
    Asset,
    UploadButton,
    ReferenceImage,
  }
}
