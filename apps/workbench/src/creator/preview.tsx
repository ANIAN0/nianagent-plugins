import { SendPublication } from "@/workbench/transfer-actions"
import { useEffect, useState } from "react"
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FolderOpen,
  RefreshCw,
  Sparkles,
} from "lucide-react"
import { Button } from "@/ui/button"
import { DialogTitle } from "@/ui/dialog"
import { WorkbenchSegmented } from "@/ui/workbench-shell"
import { renderLocalMarkdown } from "@/workbench/markdown-renderer"
import { endpoint, message, request } from "./client"
import { child, leaf, type Post, type Root, type Rule } from "./model"

export function Picture({
  src,
  alt,
  cover = false,
}: {
  src: string
  alt: string
  cover?: boolean
}) {
  const [failed, setFailed] = useState("")
  if (failed === src)
    return (
      <span className="text-xs text-muted-foreground">
        {cover ? "图片不可读，请刷新重试" : "图片不可读"}
        {!cover && (
          <Button variant="ghost" onClick={() => setFailed("")}>
            重试
          </Button>
        )}
      </span>
    )
  // These files are local and can change outside Next's image cache.
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      loading={cover ? "lazy" : "eager"}
      src={src}
      alt={alt}
      onError={() => setFailed(src)}
      className={
        cover
          ? "size-full object-cover"
          : "max-h-full max-w-full object-contain shadow-md"
      }
    />
  )
}

function DocumentView({
  root,
  post,
  markdown,
}: {
  root: Root
  post: Post
  markdown: boolean
}) {
  const [content, setContent] = useState<string>()
  const [error, setError] = useState("")
  const [session, setSession] = useState("")
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let current = true
    const job = markdown
      ? request<Rule>("file", root, child(post.path, "content.md")).then(
          (data) =>
            renderLocalMarkdown(data.text, (src) => {
              try {
                const path = decodeURIComponent(src.split(/[?#]/)[0]).replace(
                  /^\.\//,
                  ""
                )
                if (
                  !/\.(png|jpe?g|gif|webp|avif)$/i.test(path) ||
                  path
                    .split("/")
                    .some((p) => !p || p.startsWith(".") || /[\\:]/.test(p))
                )
                  return null
                return endpoint("file", root, child(post.path, path))
              } catch {
                return null
              }
            })
        )
      : request<{ url: string; id: string }>(
          "preview",
          root,
          post.path,
          {}
        ).then((data) => {
          if (current) setSession(data.id)
          return data.url
        })
    job.then(
      (value) => {
        if (current) setContent(value)
      },
      (err) => {
        if (current) setError(message(err))
      }
    )
    return () => {
      current = false
    }
  }, [attempt, root, post.path, markdown])
  useEffect(() => {
    if (!session || markdown) return
    let alive = true
    const check = () => {
      if (document.hidden) return
      request("renew", root, post.path, { id: session }).catch((e) => {
        if (!alive) return
        setSession("")
        if (e.status === 404) {
          setContent(undefined)
          setAttempt((a) => a + 1)
        } else setError(message(e))
      })
    }
    const timer = setInterval(check, 60000)
    window.addEventListener("focus", check)
    return () => {
      alive = false
      clearInterval(timer)
      window.removeEventListener("focus", check)
    }
  }, [session, root, post.path, markdown])
  if (error)
    return (
      <div>
        {error}
        <Button
          variant="ghost"
          onClick={() => {
            setError("")
            setAttempt((a) => a + 1)
          }}
        >
          重试
        </Button>
      </div>
    )
  if (content === undefined) return <>正在读取…</>
  return markdown ? (
    <article
      className="creator-paper"
      dangerouslySetInnerHTML={{ __html: content }}
    />
  ) : (
    <iframe
      title={leaf(post.path)}
      sandbox=""
      referrerPolicy="no-referrer"
      className="size-full border-none bg-white"
      src={content}
    />
  )
}

export function Preview({
  root,
  post,
  onExported,
  onTask,
  onManage,
  onRules,
}: {
  root: Root
  post: Post
  onExported: () => Promise<void>
  onTask: () => void
  onRules: () => void
  onManage: () => void
}) {
  const [tab, setTab] = useState(
    post.html
      ? "HTML"
      : post.images.length
        ? "图片"
        : post.md
          ? "Markdown"
          : "其他图片"
  )
  const [index, setIndex] = useState(0)
  const [reload, setReload] = useState(0)
  const [error, setError] = useState("")

  const [exporting, setExporting] = useState(false)
  const [notice, setNotice] = useState("")

  async function exportPictures() {
    if (exporting) return
    const confirmReplace = () =>
      window.confirm("该作品已有导出图片，确定替换上一次导出的批次吗？")
    const replace = post.images.length > 0
    if (replace && !confirmReplace()) return
    setError("")
    setNotice("")
    setExporting(true)
    const run = (replace: boolean) =>
      request<{ images: unknown[]; warnings?: string[] }>(
        "export",
        root,
        post.path,
        { replace }
      )
    try {
      const result = await run(replace).catch((e) => {
        if (replace || e.status !== 422 || !message(e).includes("明确确认替换"))
          throw e
        return confirmReplace() ? run(true) : null
      })
      if (!result) return
      await onExported()
      setIndex(0)
      setReload((n) => n + 1)
      setTab("图片")
      setNotice(
        [
          "已导出 " + result.images.length + " 张图片",
          ...(result.warnings ?? []),
        ].join(" · ")
      )
    } catch (e) {
      setError(message(e))
    } finally {
      setExporting(false)
    }
  }

  const options = [
    ...(post.md ? ["Markdown"] : []),
    ...(post.html ? ["HTML"] : []),
    ...(post.images.length ? ["图片"] : []),
    ...(post.extra.length ? ["其他图片"] : []),
  ]
  const active = options.includes(tab) ? tab : options[0]
  const pictures = active === "其他图片" ? post.extra : post.images
  const gallery = active === "图片" || active === "其他图片"
  const i = Math.min(index, pictures.length - 1)
  const url = (name: string) =>
    endpoint("file", root, child(post.path, name)) +
    "&v=" +
    post.revision +
    "-" +
    reload
  useEffect(() => {
    if (!gallery) return
    function arrow(e: KeyboardEvent) {
      if (e.key === "ArrowLeft") setIndex(Math.max(i - 1, 0))
      if (e.key === "ArrowRight") setIndex(Math.min(i + 1, pictures.length - 1))
    }
    window.addEventListener("keydown", arrow)
    return () => window.removeEventListener("keydown", arrow)
  }, [gallery, i, pictures.length])
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 py-3 pr-12 pl-4">
        <DialogTitle className="min-w-32 flex-1 truncate" title={post.path}>
          {leaf(post.path)}
        </DialogTitle>
        <SendPublication
          key={post.revision + root.rootId + root.projectId}
          input={{
            rootId: root.rootId,
            projectId: root.projectId,
            path: post.path,
            revision: post.revision,
            images: post.images,
          }}
        />
        <WorkbenchSegmented
          value={active}
          options={options.map((value) => ({ label: value, value }))}
          onChange={(value) => {
            setIndex(0)
            setTab(value)
          }}
          ariaLabel="预览格式"
        />
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="重新读取"
          title="重新读取"
          onClick={() => setReload((n) => n + 1)}
        >
          <RefreshCw />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="打开作品目录"
          title="打开作品目录"
          onClick={() =>
            request("open", root, post.path, {}).catch((e) =>
              setError(message(e))
            )
          }
        >
          <FolderOpen />
        </Button>
        {post.html && (
          <Button
            size="sm"
            variant="outline"
            disabled={exporting}
            onClick={exportPictures}
          >
            <Download />
            {exporting ? "导出中…" : "导出图片"}
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={onTask}>
          <Sparkles />
          交给 Agent
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-muted p-3">
        {gallery ? (
          <Picture src={url(pictures[i])} alt={pictures[i]} />
        ) : (
          <DocumentView
            key={active + post.revision + ":" + reload}
            root={root}
            post={post}
            markdown={active === "Markdown"}
          />
        )}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2 p-3 text-xs text-muted-foreground">
        {gallery ? (
          <>
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={!i}
              aria-label="上一页"
              onClick={() => setIndex(i - 1)}
            >
              <ChevronLeft />
            </Button>
            <span className="max-w-48 truncate">{pictures[i]}</span>
            {i + 1} / {pictures.length}
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={i === pictures.length - 1}
              aria-label="下一页"
              onClick={() => setIndex(i + 1)}
            >
              <ChevronRight />
            </Button>
            {post.stale && (
              <span className="text-status-warning">请核对发布图和源文件</span>
            )}
          </>
        ) : active === "HTML" ? (
          "index.html"
        ) : (
          "content.md"
        )}
        <Button variant="ghost" size="sm" onClick={onRules}>
          AGENTS.md
        </Button>
        <Button variant="ghost" size="sm" onClick={onManage}>
          管理目录
        </Button>
        {notice && !post.stale && post.images.length > 0 && (
          <span role="status" className="max-h-20 overflow-auto wrap-anywhere">
            {notice}
          </span>
        )}
        {error && (
          <span
            role="alert"
            className="max-h-20 overflow-auto wrap-anywhere text-destructive"
          >
            {error}
          </span>
        )}
      </div>
    </>
  )
}
