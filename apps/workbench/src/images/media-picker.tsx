import { confirmTransfer, receive } from "@/workbench/handoff"
import { useIncoming } from "@/workbench/transfer-actions"
import { useEffect, useRef, useState } from "react"
import { Images, ExternalLink, Check, Search } from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Dialog, DialogContent, DialogTitle } from "@/ui/dialog"
import { operation } from "./client"
import { url, type Photo } from "./model"

type MediaStatus = {
  capabilities: string[]
  libraries: { id: string; name: string }[]
  defaultLibrary: string
}
type Hit = { ticket: string; id: string; name: string; relPath: string }
type Page = { items: Hit[]; cursor: string }
type PickerAction = "native" | "verify" | "more"
type Props = {
  role: string
  add: (photos: Photo[]) => void
  disabled?: boolean
}
const message = (e: unknown) =>
  e instanceof Error ? e.message : "媒体库访问失败"
export function MediaPicker(props: Props) {
  const [shown, toggle] = useState(false)
  const incoming = useIncoming()
  const [pending, setPending] = useState(false)
  const [problem, report] = useState("")
  const lifetime = useRef<AbortController | null>(null)
  useEffect(() => () => lifetime.current?.abort(), [incoming, props.role])
  const latest = useRef(props.add)
  useEffect(() => {
    latest.current = props.add
  }, [props.add])
  async function accept() {
    const controller = new AbortController()
    lifetime.current = controller
    setPending(true)
    report("")
    try {
      const transfer = await receive("images", controller.signal)
      if (
        !window.confirm(
          "将 " + transfer.resources.length + " 个社媒素材加入当前编辑位置？"
        )
      )
        return
      const items = await operation<Photo[]>(
        "acceptMedia",
        { handoffId: transfer.id, kind: transfer.resources[0].kind },
        controller.signal
      )
      controller.signal.throwIfAborted()
      latest.current(items.map((item) => ({ ...item, role: props.role })))
      try {
        await confirmTransfer(transfer)
      } catch {
        report("已添加素材，但确认回执失败，请勿重复导入。")
      }
    } catch (error) {
      if (!controller.signal.aborted) report(message(error))
    } finally {
      setPending(false)
    }
  }
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={props.disabled}
        onClick={() => toggle(true)}
      >
        <Images />
        媒体库
      </Button>
      {incoming && (
        <Button
          type="button"
          size="sm"
          disabled={pending || props.disabled}
          onClick={() => void accept()}
        >
          接收社媒素材
        </Button>
      )}
      {problem && (
        <span className="text-destructive break-all" role="alert">
          {problem}
        </span>
      )}
      {shown && (
        <Dialog open onOpenChange={(open) => toggle(open)}>
          <DialogContent
            variant="reader"
            className="max-w-5xl gap-3 overflow-y-auto p-4"
          >
            <DialogTitle>从媒体库选择</DialogTitle>
            <Picker {...props} close={() => toggle(false)} />
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
function Picker({ role, add, close }: Props & { close: () => void }) {
  const [status, setStatus] = useState<MediaStatus>()
  const [kind, setKind] = useState("image")
  const [lib, setLib] = useState("")
  const [text, type] = useState("")
  const [query, search] = useState("")
  const [page, setPage] = useState<Page>({ items: [], cursor: "" })
  const [chosen, setChosen] = useState<Hit[]>([])
  const [review, setReview] = useState(false)
  const [invalid, mark] = useState<string[]>([])
  function select(items: Hit[]) {
    mark((old) => old.filter((id) => items.some((item) => item.id === id)))
    setChosen(items)
    if (!items.length) setReview(false)
  }
  const [retry, refresh] = useState(0)
  const [loading, load] = useState(true)
  const [pending, setPending] = useState<PickerAction | null>(null)
  const busy = pending !== null
  const [error, fail] = useState<{ message: string; action?: PickerAction }>()
  const [controllers] = useState(() => new Set<AbortController>())
  useEffect(
    () => () => {
      for (const c of controllers) c.abort()
    },
    [controllers]
  )
  useEffect(() => {
    const c = new AbortController()
    operation<MediaStatus>("mediaStatus", {}, c.signal)
      .then((s) => {
        if (c.signal.aborted) return
        if (!["search", "resolve"].every((cap) => s.capabilities.includes(cap)))
          throw new Error("请更新媒体库程序，或使用本机上传")
        if (!s.libraries.length) throw new Error("请先在媒体库中登记素材目录")
        setStatus(s)
        setLib(
          (current) =>
            s.libraries.find((l) => l.id === current)?.id ||
            s.libraries.find((l) => l.id === s.defaultLibrary)?.id ||
            s.libraries[0].id
        )
      })
      .catch((e) => {
        if (!c.signal.aborted) {
          load(false)
          fail({ message: message(e) })
        }
      })
    return () => c.abort()
  }, [retry])
  useEffect(() => {
    if (!lib || !status) return
    const c = new AbortController()
    const t = setTimeout(() => {
      operation<Page>("searchAssets", { libraryId: lib, kind, query }, c.signal)
        .then((data) => {
          if (!c.signal.aborted) setPage(data)
        })
        .catch((e) => {
          if (!c.signal.aborted) fail({ message: message(e) })
        })
        .finally(() => {
          if (!c.signal.aborted) load(false)
        })
    }, 160)
    return () => {
      clearTimeout(t)
      c.abort()
    }
  }, [lib, kind, query, status])
  function resetPage() {
    setReview(false)
    setPage({ items: [], cursor: "" })
    load(true)
    fail(undefined)
  }
  async function action(kind: PickerAction, fn: () => Promise<void>) {
    setPending(kind)
    fail(undefined)
    try {
      await fn()
    } catch (e) {
      if (
        kind === "verify" &&
        e instanceof Error &&
        "invalidIds" in e &&
        Array.isArray(e.invalidIds)
      ) {
        mark(e.invalidIds)
        setReview(true)
      }
      fail({ message: message(e), action: kind })
    } finally {
      setPending(null)
    }
  }
  function confirm(native = false) {
    if (
      native &&
      chosen.length &&
      !window.confirm(
        "确认原生选择后仅加入原生所选素材。取消原生选择将保留网页已选素材。继续？"
      )
    )
      return
    void action(native ? "native" : "verify", async () => {
      const controller = new AbortController()
      controllers.add(controller)
      try {
        const rows = await operation<Photo[]>(
          native ? "pickAssets" : "selectAssets",
          {
            libraryId: lib,
            kind,
            ids: chosen.map((h) => h.id),
            tickets: chosen.map((h) => h.ticket),
          },
          controller.signal
        )
        if (rows.length && !controller.signal.aborted) {
          add(rows.map((r) => ({ ...r, role })))
          close()
        }
      } finally {
        controllers.delete(controller)
      }
    })
  }
  return (
    <div className="iw-picker @container">
      <div className="ig-tools">
        {["原图", "设定图", "成片"].includes(role) && (
          <select
            aria-label="素材类型"
            disabled={busy}
            value={kind}
            onChange={(e) => {
              resetPage()
              setKind(e.target.value)
              select([])
            }}
          >
            <option value="image">图片</option>
            <option value="video">视频</option>
          </select>
        )}
        <select
          aria-label="选择媒体库"
          disabled={busy}
          value={lib}
          onChange={(e) => {
            resetPage()
            setLib(e.target.value)
            select([])
          }}
        >
          {status?.libraries.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        <form
          className="flex min-w-36 flex-1 gap-1"
          onSubmit={(e) => {
            e.preventDefault()
            e.stopPropagation()
            if (query !== text.trim()) {
              resetPage()
              search(text.trim())
            } else if (!loading) {
              resetPage()
              refresh(retry + 1)
            }
          }}
        >
          <Input
            disabled={busy || !lib}
            placeholder="搜索文件名或目录"
            aria-label="搜索媒体库"
            value={text}
            onChange={(e) => type(e.target.value)}
          />
          <Button type="submit" size="sm" disabled={busy}>
            <Search />
            搜索
          </Button>
        </form>
        {status?.capabilities.includes("pick") && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => confirm(true)}
          >
            <ExternalLink />
            {chosen.length ? "改用原生选择" : "原生选择"}
          </Button>
        )}
      </div>
      {error && (
        <div role="alert" className="flex items-start gap-2 text-xs">
          <div className="min-w-0 flex-1 wrap-anywhere">
            <p className="text-destructive">{error.message}</p>
            {error.action === "verify" && invalid.length > 0 && (
              <p className="mt-1 text-muted-foreground">
                移除标记项后可重新选择，其余素材和顺序会保留。
              </p>
            )}
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              resetPage()
              refresh(retry + 1)
            }}
          >
            {chosen.length ? "刷新结果" : "重试"}
          </Button>
        </div>
      )}
      <div className="iw-media-scroll" key={review ? "chosen" : "results"}>
        {!review && loading && <p role="status">正在读取媒体库…</p>}
        {!review && !loading && !page.items.length && !error && (
          <p role="status">没有找到素材，请尝试其他搜索词</p>
        )}
        <div className="iw-media-grid">
          {(review ? chosen : page.items).map((h) => {
            const index = chosen.findIndex((a) => a.relPath === h.relPath)
            return (
              <button
                key={h.id}
                disabled={busy || (index < 0 && chosen.length >= 256)}
                aria-pressed={index >= 0}
                title={h.relPath}
                onClick={() =>
                  select(
                    index < 0
                      ? [...chosen, h]
                      : chosen.filter((_, i) => i !== index)
                  )
                }
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img loading="lazy" alt="" src={url(h.id) + "&size=thumb"} />
                {invalid.includes(h.id) && (
                  <span className="block text-destructive">需重新选择</span>
                )}
                {review ? (
                  <span className="block p-1.5 wrap-anywhere">{h.relPath}</span>
                ) : (
                  <span className="block truncate p-1.5">{h.name}</span>
                )}
                {index >= 0 && (
                  <b>
                    <Check size={14} />
                    {index + 1}
                  </b>
                )}
              </button>
            )
          })}
        </div>
        {!review && page.cursor && (
          <Button
            disabled={busy}
            variant="outline"
            onClick={() =>
              action("more", async () => {
                const more = await operation<Page>("searchAssets", {
                  libraryId: lib,
                  query,
                  kind,
                  cursor: page.cursor,
                })
                setPage({
                  items: [...page.items, ...more.items],
                  cursor: more.cursor,
                })
              })
            }
          >
            加载更多
          </Button>
        )}
      </div>
      <div
        className={
          busy
            ? "flex items-center gap-2"
            : "grid grid-cols-2 items-center gap-2 @sm:flex"
        }
      >
        {busy ? (
          <span role="status" className="mr-auto text-sm wrap-anywhere">
            {pending === "native" ? (
              <>
                正在等待原生选择
                <span className="block text-xs text-muted-foreground">
                  {chosen.length > 0 && "仅添加原生窗口所选素材。"}
                  停止等待会请求取消本次选择，不影响媒体库主窗口。
                </span>
              </>
            ) : pending === "verify" ? (
              <>正在校验 {chosen.length} 张原件…</>
            ) : (
              "正在加载…"
            )}
          </span>
        ) : (
          <Button
            variant={review ? "secondary" : "ghost"}
            size="sm"
            className="mr-auto justify-self-start"
            disabled={!chosen.length}
            aria-pressed={review}
            onClick={() => setReview(!review)}
          >
            {review ? "返回搜索结果" : "查看已选"} ({chosen.length})
          </Button>
        )}
        {!busy && (
          <Button
            variant="ghost"
            className="justify-self-end"
            disabled={!chosen.length}
            onClick={() => select([])}
          >
            清空
          </Button>
        )}
        <Button
          variant="outline"
          onClick={() => {
            for (const c of controllers) c.abort()
            close()
          }}
        >
          {pending === "native" ? "停止等待" : "取消"}
        </Button>
        {!busy && (
          <Button disabled={!chosen.length} onClick={() => confirm()}>
            添加所选
          </Button>
        )}
      </div>
    </div>
  )
}

export function MediaLink({ photo }: { photo: Photo }) {
  const [info, set] = useState("")
  const [busy, lock] = useState(false)
  const [storage, setStorage] = useState<{ id: string; libraryId: string }>()
  useEffect(() => {
    if (photo.src.startsWith("blob:")) return
    const c = new AbortController()
    operation<{ libraryId: string }>(
      "assetInfo",
      { ids: [photo.src] },
      c.signal
    )
      .then((v) => {
        if (!c.signal.aborted)
          setStorage({ id: photo.src, libraryId: v.libraryId })
      })
      .catch(() => {})
    return () => c.abort()
  }, [photo.src])
  if (photo.src.startsWith("blob:")) return null
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      {storage?.id === photo.src && storage.libraryId ? (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={async () => {
            lock(true)
            try {
              await operation("openAsset", { ids: [photo.src] })
              set("已请求打开原件")
            } catch (e) {
              set(message(e))
            } finally {
              lock(false)
            }
          }}
        >
          <ExternalLink />
          在媒体库打开
        </Button>
      ) : (
        <a
          href={url(photo.src)}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 underline"
        >
          <ExternalLink size={14} />
          查看原图
        </a>
      )}
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={async () => {
          lock(true)
          try {
            const [r] = await operation<
              {
                status: string
                relPath: string
                width: number
                height: number
                libraryId: string
                mode: string
                candidates?: string[]
              }[]
            >("resolveAssets", { ids: [photo.src] })
            const labels: Record<string, string> = {
              available: "正常",
              moved: "已更新位置",
              missing: "原件缺失",
              offline: "媒体库离线",
              ambiguous: "文件身份待确认",
              modified: "原件已修改",
              error: "访问失败",
            }
            set(
              [
                labels[r.status],
                !r.libraryId
                  ? "原目录 · 未入库"
                  : r.mode === "managed"
                    ? "统一媒体库"
                    : "引用原件",
                r.width && r.width + "×" + r.height,
                r.relPath,
                ...(r.candidates || []),
              ]
                .filter(Boolean)
                .join(" · ")
            )
          } catch (e) {
            set(message(e))
          } finally {
            lock(false)
          }
        }}
      >
        检查原件
      </Button>
      <span className="wrap-anywhere" role="status">
        {busy ? "正在检查…" : info}
      </span>
    </div>
  )
}
