"use client"

import {
  createContext,
  useContext,
  useCallback,
  useMemo,
  useState,
  type ComponentProps,
} from "react"
import { createPortal } from "react-dom"
import { assetUrl } from "./v2-api"
import { ImageViewer, galleryFor, type Gallery } from "./image-viewer"
import { MermaidDiagram } from "./mermaid-diagram"

type Diagram = { mount: HTMLElement; pre: HTMLElement; source: string }

async function openLocal(path: string) {
  const response = await fetch("/api/v2/open-path", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-workbench-action": "open-path",
    },
    body: JSON.stringify({ path }),
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || !result?.value?.opened)
    throw new Error(result?.error || "无法打开本地路径，请重试。")
}

export const NoteAssetContext = createContext<{
  versionId: string
  revision: string
} | null>(null)
function relativeAsset(raw: string, versionId: string, revision: string) {
  if (!raw || /^(?:#|\?|[a-z][\w+.-]*:|[\\/]{2})/i.test(raw)) return
  try {
    const url = new URL(raw.replaceAll("\\", "/"), location.origin)
    if (url.origin !== location.origin) return
    const encoded = url.pathname.slice(1)
    let path = encoded
    try {
      path = decodeURIComponent(encoded)
    } catch {}
    return { href: assetUrl(versionId, revision, path) + url.hash, path }
  } catch {
    return
  }
}
type Props = ComponentProps<"div"> & {
  html: string
  revision?: string
  allowLocal?: boolean
  versionId?: string
  prepare?: (element: HTMLDivElement) => void
}

// Keep the original pre/code nodes in the text projection used by comments.
export function MarkdownHtml({
  html,
  versionId,
  revision,
  allowLocal = false,
  prepare,
  ...props
}: Props) {
  const board = useContext(NoteAssetContext)
  versionId ??= board?.versionId
  revision ??= board?.revision
  const [gallery, setGallery] = useState<Gallery | null>(null)
  const [localPath, showPath] = useState("")
  const markup = useMemo(
    () => ({
      __html: html.replace(
        /(<img\b[^>]*?\s)src="([^"]+)"/gi,
        (_, prefix, src) =>
          prefix +
          'loading="lazy" decoding="async" referrerpolicy="no-referrer" data-asset="' +
          src +
          '"'
      ),
    }),
    [html]
  )
  const [diagrams, setDiagrams] = useState<Diagram[]>([])
  const attach = useCallback(
    (root: HTMLDivElement | null) => {
      if (!root) return
      prepare?.(root)
      const restore: (() => void)[] = []
      for (const image of root.querySelectorAll("img")) {
        const asset = image.dataset.asset
        const resolved =
          versionId && revision && asset
            ? relativeAsset(asset, versionId, revision)
            : undefined
        if (resolved)
          image.dataset.filename = resolved.path.split("/").pop() || "图片"
        const src = resolved?.href ?? asset
        if (!src) continue
        const action = document.createElement("button")
        action.type = "button"
        action.dataset.diagram = ""
        action.className = "mx-1 text-xs text-primary underline"
        const link = image.closest("a[href]")
        const update = (failed: boolean) => {
          action.hidden = !link && !failed
          action.textContent = failed ? "图片加载失败，重试" : "查看大图"
          action.onclick = () => {
            if (failed) {
              image.src = src
            } else setGallery(galleryFor(image, root))
          }
        }
        update(false)
        image.onerror = () => update(true)
        image.onload = () => update(false)
        ;(link ?? image).after(action)
        restore.push(() => {
          action.remove()
          image.onerror = null
          image.onload = null
        })
        image.src = src
        image.dataset.noteImage = ""
        image.style.cursor = "zoom-in"
        if (!image.closest("a[href]")) {
          image.tabIndex = 0
          image.setAttribute("role", "button")
          image.setAttribute(
            "aria-label",
            "查看大图：" + (image.alt || image.dataset.filename || "图片")
          )
        }
      }
      for (const link of root.querySelectorAll<HTMLAnchorElement>(
        "a[data-local-path]"
      )) {
        if (!allowLocal && !board) {
          link.removeAttribute("href")
          restore.push(() => link.setAttribute("href", "#"))
          continue
        }
        link.classList.add("before:content-['📂_']")
        link.onfocus = link.onmouseenter = () =>
          showPath(link.dataset.localPath ?? "")
        link.onblur = link.onmouseleave = () => showPath("")
        restore.push(() => {
          link.onfocus =
            link.onmouseenter =
            link.onblur =
            link.onmouseleave =
              null
        })
      }
      if (versionId && revision && markup.__html.includes("<a ")) {
        for (const link of root.querySelectorAll<HTMLAnchorElement>(
          "a[href]"
        )) {
          const raw = link.getAttribute("href") || ""
          if (!raw || /^(?:#|\?|[a-z][\w+.-]*:|[\\/]{2})/i.test(raw)) continue
          restore.push(() => {
            link.setAttribute("href", raw)
            link.removeAttribute("target")
            link.removeAttribute("rel")
          })
          const target = relativeAsset(raw, versionId, revision)
          if (!target) {
            link.removeAttribute("href")
            continue
          }
          link.href = target.href
          link.target = "_blank"
          link.rel = "noopener noreferrer"
        }
      }
      const entries: Diagram[] = []
      for (const code of root.querySelectorAll("pre > code.language-mermaid")) {
        const pre = code.parentElement!
        const mount = document.createElement("div")
        mount.dataset.diagram = ""
        pre.before(mount)
        pre.hidden = true
        entries.push({ mount, pre, source: code.textContent || "" })
      }
      setDiagrams((previous) =>
        previous.length || entries.length ? entries : previous
      )
      return () => {
        for (const reset of restore) reset()
        for (const { mount, pre } of entries) {
          pre.hidden = false
          mount.remove()
        }
      }
    },
    [prepare, versionId, revision, allowLocal, board, markup]
  )

  return (
    <>
      <div
        {...props}
        ref={attach}
        dangerouslySetInnerHTML={markup}
        onKeyDown={(event) => {
          if (
            !(event.target instanceof HTMLImageElement) ||
            !["Enter", " "].includes(event.key)
          )
            return
          event.preventDefault()
          event.stopPropagation()
          setGallery(galleryFor(event.target, event.currentTarget))
        }}
        onClick={(event) => {
          if (
            event.target instanceof HTMLImageElement &&
            !event.target.closest("a[href]") &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey
          ) {
            event.preventDefault()
            event.stopPropagation()
            setGallery(galleryFor(event.target, event.currentTarget))
            return
          }
          const link = (event.target as Element).closest<HTMLAnchorElement>(
            "a[data-local-path]"
          )
          if (!link) return
          event.preventDefault()
          if (!allowLocal && !board) return
          if (!event.nativeEvent.isTrusted || link.ariaBusy === "true") return
          link.ariaBusy = "true"
          void openLocal(link.dataset.localPath!)
            .catch((error) => window.alert(error.message))
            .finally(() => {
              link.ariaBusy = null
            })
        }}
      />
      {localPath && (
        <div
          role="status"
          className="pointer-events-none fixed bottom-2 left-2 z-50 max-w-[90vw] rounded bg-popover px-3 py-2 text-xs break-all text-popover-foreground shadow"
        >
          {localPath}
        </div>
      )}
      {gallery && (
        <ImageViewer gallery={gallery} close={() => setGallery(null)} />
      )}
      {diagrams.map(({ mount, pre, source }, index) =>
        createPortal(
          <MermaidDiagram
            pre={pre}
            source={source}
            onPreview={(image, fullscreen) =>
              setGallery({ ...galleryFor(image, mount), fullscreen })
            }
          />,
          mount,
          String(index)
        )
      )}
    </>
  )
}
