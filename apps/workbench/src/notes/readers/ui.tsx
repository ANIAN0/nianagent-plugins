"use client"

// UI 产物阅读器（T14）：随机会话子域 iframe 内嵌，产物免构建直接体验。
// 支持体验/评论模式切换、manifest 多路由切换、视口宽度预设、全屏/刷新、元素评论角标与定位。
import { useEffect, useMemo, useRef, useState } from "react"
import { Loader2, Maximize2, Minimize2, RefreshCw } from "lucide-react"
import type { ReaderProps } from "../reader-registry"
import { isNotesPreviewSessionId, v2Api } from "../v2-api"
import { Alert, AlertDescription, AlertTitle } from "@/ui/alert"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/ui/select"

type ViewportPreset = "full" | "desktop" | "tablet" | "mobile"

const PREVIEW_READY_TIMEOUT_MS = 15000

const VIEWPORT_OPTIONS: {
  value: ViewportPreset
  label: string
  width?: string
}[] = [
  { value: "full", label: "自适应宽度" },
  { value: "desktop", label: "桌面 1280px", width: "1280px" },
  { value: "tablet", label: "平板 768px", width: "768px" },
  { value: "mobile", label: "手机 390px", width: "390px" },
]

const VIEWPORT_WIDTHS: Record<ViewportPreset, string | undefined> = {
  full: undefined,
  desktop: "1280px",
  tablet: "768px",
  mobile: "390px",
}

const VIEWPORT_ITEMS = VIEWPORT_OPTIONS.map(({ value, label }) => ({
  value,
  label,
}))

export function UiReader({
  version,
  threads,
  onTargetSelect,
  focusRequest,
  onReport,
  compact,
}: ReaderProps) {
  const [loaded, setLoaded] = useState<{
    versionId: string
    attempt: number
    sessionUrl: string | null
    sid: string
    error: string
  } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [frameState, setFrameState] = useState<{
    sessionUrl: string
    status: "loading" | "ready" | "failed"
    page?: string
  } | null>(null)
  const frameTimer = useRef<number | undefined>(undefined)
  const [mode, setMode] = useState<"experience" | "comment">("experience")
  const [viewport, setViewport] = useState<ViewportPreset>("full")
  const [fullscreen, setFullscreen] = useState(false)
  const [notice, setNotice] = useState("")
  const frameRef = useRef<HTMLIFrameElement>(null)

  const current =
    loaded?.versionId === version.versionId && loaded.attempt === attempt
      ? loaded
      : null
  const sessionUrl = current?.sessionUrl ?? null

  const routes = useMemo(
    () => Object.keys(version.manifest?.routes ?? {}),
    [version.manifest]
  )
  const routeItems = useMemo(
    () => routes.map((item) => ({ value: item, label: item })),
    [routes]
  )

  const currentFrame = frameState?.sessionUrl === sessionUrl ? frameState : null
  const page = currentFrame?.page
  const status = currentFrame?.status ?? "loading"

  const uiThreadPayload = useMemo(
    () =>
      threads
        .filter(
          (
            thread
          ): thread is typeof thread & {
            anchor: Extract<typeof thread.anchor, { kind: "ui" }>
          } => thread.anchor.kind === "ui"
        )
        .map((thread) => ({
          threadId: thread.id,
          page: thread.anchor.page,
          tag: thread.anchor.tag,
          id: thread.anchor.id,
          text: thread.anchor.text,
          classes: thread.anchor.classes,
          rect: thread.anchor.rect,
          open: thread.status === "open",
        })),
    [threads]
  )
  const uiThreadCount = uiThreadPayload.length

  const modeRef = useRef(mode)
  const uiThreadsRef = useRef(uiThreadPayload)
  useEffect(() => {
    modeRef.current = mode
    uiThreadsRef.current = uiThreadPayload
  })

  const armFrameTimeout = (targetSessionUrl: string, targetPage?: string) => {
    window.clearTimeout(frameTimer.current)
    frameTimer.current = window.setTimeout(() => {
      setFrameState((prev) =>
        prev?.sessionUrl === targetSessionUrl && prev.status === "ready"
          ? prev
          : { sessionUrl: targetSessionUrl, status: "failed", page: targetPage }
      )
    }, PREVIEW_READY_TIMEOUT_MS)
  }

  const selectRoute = (route: string) => {
    const frame = frameRef.current
    if (!frame || !sessionUrl || !routes.includes(route)) return
    const url = new URL(sessionUrl)
    url.pathname = route
    setFrameState({ sessionUrl, status: "loading", page: route })
    armFrameTimeout(sessionUrl, route)
    if (frame.src === url.href) {
      frame.contentWindow?.location.reload()
    } else {
      frame.src = url.href
    }
  }

  const refreshFrame = () => {
    const frame = frameRef.current
    if (!frame || !sessionUrl) {
      setAttempt((prev) => prev + 1)
      return
    }
    setNotice("")
    setFrameState({ sessionUrl, status: "loading", page })
    armFrameTimeout(sessionUrl, page)
    try {
      frame.contentWindow?.location.reload()
    } catch {
      frame.src = frame.src
    }
  }

  useEffect(() => {
    let cancelled = false
    let sid: string | undefined
    const versionId = version.versionId
    const close = (ownedSid: string) => {
      void v2Api.closePreview(ownedSid, versionId).catch((error) => {
        console.error("预览会话释放失败", error)
      })
    }
    v2Api
      .openPreview(versionId, version.revision)
      .then((result) => {
        if (!isNotesPreviewSessionId(result.sid)) {
          throw new Error("预览会话回执无效。")
        }
        sid = result.sid
        if (cancelled) {
          close(sid)
          return
        }
        const url = new URL(result.sessionUrl)
        if (
          url.hostname !== `${sid}.localhost` ||
          url.port !== window.location.port ||
          url.pathname !== "/"
        ) {
          throw new Error("预览地址无效。")
        }
        setLoaded({ versionId, attempt, sessionUrl: url.href, sid, error: "" })
        setNotice("")
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          if (sid) close(sid)
          sid = undefined
          setLoaded({
            versionId,
            attempt,
            sessionUrl: null,
            sid: "",
            error: error instanceof Error ? error.message : "打开预览失败。",
          })
        }
      })
    return () => {
      cancelled = true
      if (sid) close(sid)
    }
  }, [version.versionId, version.revision, attempt])

  useEffect(() => {
    if (!sessionUrl) return
    armFrameTimeout(sessionUrl)
    return () => window.clearTimeout(frameTimer.current)
  }, [sessionUrl])

  useEffect(() => {
    const frame = frameRef.current
    if (!frame || !sessionUrl) return
    frame.contentWindow?.postMessage(
      { type: "moon-preview-mode", mode },
      new URL(sessionUrl).origin
    )
  }, [mode, sessionUrl])

  useEffect(() => {
    const frame = frameRef.current
    if (!frame || !sessionUrl || status !== "ready") return
    frame.contentWindow?.postMessage(
      { type: "moon-preview-threads", threads: uiThreadPayload },
      new URL(sessionUrl).origin
    )
  }, [uiThreadPayload, sessionUrl, status, page])

  const requestRef = useRef<ReaderProps["focusRequest"]>(null)
  useEffect(() => {
    requestRef.current = focusRequest ?? null
  })
  const deliverRef = useRef<() => void>(() => {})
  useEffect(() => {
    deliverRef.current = () => {
      const request = requestRef.current
      const frame = frameRef.current
      if (
        !request ||
        request.status !== "pending" ||
        !frame ||
        !sessionUrl ||
        !loaded?.sid
      )
        return
      if (request.versionId !== loaded.versionId) return
      const origin = new URL(sessionUrl, window.location.origin).origin
      frame.contentWindow?.postMessage(
        {
          type: "moon-preview-focus",
          requestId: request.requestId,
          target: request.target,
        },
        origin
      )
    }
  })
  useEffect(() => {
    if (focusRequest?.status === "pending") deliverRef.current()
  }, [focusRequest])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current
      if (!frame || !sessionUrl || event.source !== frame.contentWindow) return
      const expectedOrigin = new URL(sessionUrl, window.location.origin).origin
      if (event.origin !== expectedOrigin) return
      const data = event.data as {
        type?: unknown
        target?: unknown
        page?: unknown
        elements?: unknown
        reason?: unknown
        requestId?: unknown
      } | null
      if (data?.type === "moon-preview-inventory") {
        if (!loaded?.sid) return
        if (typeof data.page !== "string" || !Array.isArray(data.elements)) {
          setNotice("元素清单结构无效，未上报。")
          return
        }
        void v2Api
          .previewInventory({
            versionId: loaded.versionId,
            sid: loaded.sid,
            page: data.page,
            elements: data.elements,
          })
          .catch(() => {
            setNotice("元素清单上报失败；预览将随下次加载重试。")
          })
        return
      }
      if (data?.type === "moon-preview-route") {
        if (typeof data.page === "string") {
          setFrameState((prev) => ({
            sessionUrl,
            status: prev?.sessionUrl === sessionUrl ? prev.status : "ready",
            page: data.page as string,
          }))
        }
        return
      }
      if (data?.type === "moon-preview-ready") {
        window.clearTimeout(frameTimer.current)
        setFrameState({
          sessionUrl,
          status: "ready",
          page: typeof data.page === "string" ? data.page : undefined,
        })
        const origin = new URL(sessionUrl, window.location.origin).origin
        frame.contentWindow?.postMessage(
          { type: "moon-preview-mode", mode: modeRef.current },
          origin
        )
        frame.contentWindow?.postMessage(
          { type: "moon-preview-threads", threads: uiThreadsRef.current },
          origin
        )
        frame.contentWindow?.postMessage(
          { type: "moon-preview-collect" },
          origin
        )
        deliverRef.current()
        return
      }
      if (
        data?.type === "moon-preview-focus-ok" ||
        data?.type === "moon-preview-focus-miss"
      ) {
        const request = requestRef.current
        if (!request || data.requestId !== request.requestId) return
        if (data.type === "moon-preview-focus-miss") {
          onReport?.(
            request.requestId,
            "failed",
            data.reason === "page"
              ? "目标页面导航失败，无法定位。"
              : "目标元素在该页面不可定位。"
          )
        } else {
          onReport?.(request.requestId, "delivered")
        }
        return
      }
      if (data?.type === "moon-preview-notice") {
        setNotice("跨页定位记录读取失败，请重新点击意见。")
        return
      }
      if (data?.type !== "moon-preview-target" || modeRef.current !== "comment")
        return
      const target = (data?.target ?? null) as
        | Record<string, unknown>
        | null
        | undefined
      if (
        !target ||
        typeof target !== "object" ||
        Array.isArray(target) ||
        target.kind !== "ui" ||
        typeof target.page !== "string" ||
        target.page.length < 1 ||
        typeof target.tag !== "string" ||
        target.tag.length < 1
      )
        return
      onTargetSelect?.(target)
    }
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [onTargetSelect, sessionUrl, loaded, onReport])

  const presetWidth = VIEWPORT_WIDTHS[viewport]
  const error =
    current?.error ||
    (status === "failed"
      ? "会话已创建，但页面通信超时。请重试，若仍失败请检查页面资源、脚本和 HTML 结构。"
      : "")

  return (
    <div
      className={
        fullscreen
          ? "fixed inset-0 z-50 flex flex-col bg-background"
          : "flex min-h-0 flex-1 flex-col"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-card px-4 py-2 text-sm">
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2 max-sm:contents">
          <ToggleGroup
            type="single"
            size="sm"
            value={mode}
            onValueChange={(value) => {
              if (value === "experience" || value === "comment") setMode(value)
            }}
            aria-label="预览模式"
          >
            <ToggleGroupItem value="experience">体验</ToggleGroupItem>
            <ToggleGroupItem value="comment">评论</ToggleGroupItem>
          </ToggleGroup>
          {routes.length > 1 && (
            <Select
              items={routeItems}
              value={page && routes.includes(page) ? page : (routes[0] ?? "/")}
              onValueChange={selectRoute}
            >
              <SelectTrigger
                size="sm"
                aria-label="预览页面路由"
                className="max-w-full min-w-28 flex-1 basis-28 font-mono text-xs sm:max-w-64"
                title={page || routes[0]}
              >
                <span className="min-w-0 truncate">
                  {page && routes.includes(page) ? page : routes[0]}
                </span>
              </SelectTrigger>
              <SelectContent>
                {routes.map((item) => (
                  <SelectItem
                    key={item}
                    value={item}
                    className="max-w-[min(24rem,85vw)] font-mono text-xs [overflow-wrap:anywhere]"
                  >
                    {item}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Select
            items={VIEWPORT_ITEMS}
            value={viewport}
            onValueChange={(value) => setViewport(value as ViewportPreset)}
          >
            <SelectTrigger size="sm" aria-label="视口宽度" className="min-w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {VIEWPORT_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {uiThreadCount > 0 && (
            <Badge variant="secondary" className="text-xs font-normal">
              {uiThreadCount} 条元素定位
            </Badge>
          )}
          {sessionUrl && status === "loading" && (
            <span
              role="status"
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
            >
              <Loader2 className="size-3.5 animate-spin" />
              正在连接预览…
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={refreshFrame}
            aria-label="刷新预览"
            title="刷新预览"
          >
            <RefreshCw data-icon="inline-start" />
            刷新
          </Button>
          {!compact && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setFullscreen((prev) => !prev)}
              aria-label={fullscreen ? "退出全屏" : "全屏预览"}
            >
              {fullscreen ? (
                <Minimize2 data-icon="inline-start" />
              ) : (
                <Maximize2 data-icon="inline-start" />
              )}
              {fullscreen ? "退出全屏" : "全屏"}
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div className="border-b bg-card px-4 py-2">
          <Alert className="border-destructive/40 bg-destructive/5 text-destructive">
            <AlertTitle>预览加载异常</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 flex-1 basis-48 wrap-anywhere">
                {error}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setAttempt((prev) => prev + 1)}
              >
                <RefreshCw data-icon="inline-start" />
                重试
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      )}

      {!error && mode === "comment" && (
        <div className="border-b bg-amber-500/10 px-4 py-1.5 text-xs text-amber-900 dark:text-amber-200">
          点击元素添加评论，切回「体验」可操作页面。
        </div>
      )}

      {!error && notice && (
        <div className="border-b bg-muted/50 px-4 py-1.5 text-xs text-muted-foreground">
          {notice}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto bg-muted/20">
        {sessionUrl ? (
          <div
            className={
              presetWidth
                ? "mx-auto flex h-full flex-col border-x bg-card shadow-sm transition-[width]"
                : "h-full w-full bg-card"
            }
            style={
              presetWidth ? { width: presetWidth, maxWidth: "100%" } : undefined
            }
          >
            {presetWidth && (
              <div className="flex items-center justify-center border-b bg-muted/40 py-0.5 font-mono text-[11px] text-muted-foreground">
                {presetWidth}
              </div>
            )}
            <iframe
              key={sessionUrl}
              ref={frameRef}
              src={sessionUrl}
              title="界面产物预览"
              className="block h-full min-h-0 w-full flex-1 border-0"
              sandbox="allow-scripts allow-same-origin allow-forms"
              onLoad={() => {
                const frame = frameRef.current
                if (!frame || !sessionUrl) return
                if (currentFrame?.status !== "ready") {
                  armFrameTimeout(sessionUrl, page)
                }
                frame.contentWindow?.postMessage(
                  { type: "moon-preview-connect" },
                  new URL(sessionUrl).origin
                )
              }}
            />
          </div>
        ) : !error ? (
          <div
            role="status"
            className="flex h-full items-center justify-center gap-2 p-6 text-sm text-muted-foreground"
          >
            <Loader2 className="size-4 animate-spin" />
            <span>正在打开预览会话…</span>
          </div>
        ) : null}
      </div>
    </div>
  )
}
