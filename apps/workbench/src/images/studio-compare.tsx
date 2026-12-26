import { useEffect, useState } from "react"
import {
  BookmarkPlus,
  CheckCircle2,
  Columns2,
  GitBranch,
  ImagePlus,
  Maximize2,
  MessageSquare,
  Trash2,
  UserPlus,
} from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { isVideo, Picture } from "./controls"
import { mark, pickOf, picks } from "./creation"
import { caption, url, type Item, type Photo } from "./model"

const pickStyle: Record<string, string> = {
  正式成片: "bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700",
  候选: "bg-primary text-primary-foreground border-primary",
  待修改: "bg-amber-500/15 text-amber-700 border-amber-500/40 dark:text-amber-300",
  淘汰: "bg-destructive/10 text-destructive border-destructive/30",
  待筛选: "",
}

export function StudioCompare({
  run,
  character,
  baselinePhotos,
  busy,
  view,
  onSave,
  onReceiveOutputs,
  onIterate,
  onPromote,
}: {
  run: Item
  character?: Item
  baselinePhotos: Photo[]
  busy: boolean
  view: (p: Photo) => void
  onSave: (next: Item) => void
  onReceiveOutputs?: (files: FileList | null) => void
  onIterate?: (run: Item, output: Photo) => void
  onPromote?: (run: Item, output: Photo, character?: Item) => void
}) {
  const [outIndex, setOutIndex] = useState(0)
  const [refIndex, setRefIndex] = useState(0)
  const [sideBySide, setSideBySide] = useState(true)
  const [noteDraft, setNoteDraft] = useState(run.note || "")
  const [trackedId, setTrackedId] = useState(run.id)
  const [syncedNote, setSyncedNote] = useState(run.note || "")

  if (trackedId !== run.id) {
    setTrackedId(run.id)
    setOutIndex(0)
    setRefIndex(0)
    setNoteDraft(run.note || "")
    setSyncedNote(run.note || "")
  } else if ((run.note || "") !== syncedNote) {
    const incoming = run.note || ""
    setSyncedNote(incoming)
    if (noteDraft === syncedNote) {
      setNoteDraft(incoming)
    }
  }

  const outputs = run.outputs || []
  const safeOutIndex = Math.min(outIndex, Math.max(0, outputs.length - 1))
  const currentOut = outputs[safeOutIndex]
  const safeRefIndex = Math.min(refIndex, Math.max(0, baselinePhotos.length - 1))
  const currentRef = baselinePhotos[safeRefIndex]

  useEffect(() => {
    if (outputs.length <= 1) return
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return
      }
      if (e.key === "ArrowLeft") {
        setOutIndex((i) => Math.max(0, i - 1))
      } else if (e.key === "ArrowRight") {
        setOutIndex((i) => Math.min(outputs.length - 1, i + 1))
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [outputs.length])

  if (!outputs.length) {
    return (
      <div
        tabIndex={0}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          onReceiveOutputs?.(e.dataTransfer.files)
        }}
        onPaste={(e) => onReceiveOutputs?.(e.clipboardData.files)}
        className="flex h-full min-h-72 flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed bg-card/60 p-8 text-center text-sm text-muted-foreground transition-colors hover:border-primary/60 focus:ring-2 focus:ring-primary focus:outline-none"
      >
        <ImagePlus className="size-8 opacity-50" />
        <p className="font-medium text-foreground/85">尚无生成成片</p>
        <p className="max-w-md text-xs">
          在左侧一键复制参考图与提示词发给模型，出图后直接把图片或视频拖到这里，或点击此处按 Ctrl+V 粘贴回填。
        </p>
      </div>
    )
  }

  const currentPick = pickOf(run, currentOut)
  const noteDirty = noteDraft !== (run.note || "")
  const videoCurrent = isVideo(currentOut)

  function setPick(value: string) {
    const nextPicks = {
      ...run.meta,
      ["pick." + currentOut.src]: value,
    }
    const hasApproved = outputs.some(
      (p) => (p.src === currentOut.src ? value : pickOf(run, p)) === "正式成片"
    )
    const nextState = hasApproved
      ? "已完成"
      : outputs.length < +run.fields.count
        ? "部分完成"
        : "待选片"
    onSave(
      mark(run, {
        ...nextPicks,
        state: nextState,
      })
    )
  }

  function removeCurrentOutput() {
    if (
      currentPick === "正式成片" &&
      !window.confirm("此成片已标记为「正式成片」，确认从本次创作移除？（媒体库原件保留）")
    ) {
      return
    }
    const nextOutputs = outputs.filter((_, i) => i !== safeOutIndex)
    const nextMeta = { ...run.meta }
    delete nextMeta["pick." + currentOut.src]
    const hasApproved = nextOutputs.some((p) => pickOf(run, p) === "正式成片")
    if (!nextOutputs.length) {
      nextMeta.state = "待执行"
    } else if (hasApproved) {
      nextMeta.state = "已完成"
    } else if (nextMeta.state === "已完成") {
      nextMeta.state = "待选片"
    }
    onSave({
      ...run,
      meta: nextMeta,
      outputs: nextOutputs,
    })
    setOutIndex((i) => Math.max(0, Math.min(i, nextOutputs.length - 1)))
  }

  function saveNote(prefix = "") {
    const body = noteDraft.trim()
    const finalNote =
      prefix && body && !body.startsWith(prefix) ? `${prefix} ${body}` : body
    setNoteDraft(finalNote)
    setSyncedNote(finalNote)
    onSave({ ...run, note: finalNote })
  }

  return (
    <section
      className="flex h-full min-h-0 flex-col gap-3"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        onReceiveOutputs?.(e.dataTransfer.files)
      }}
    >
      {/* Top Canvas Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <strong className="text-sm">成片对照与选片</strong>
          <span className="text-xs text-muted-foreground">
            {safeOutIndex + 1} / {outputs.length}
            {outputs.length > 1 ? "（← / →）" : ""}
          </span>
          {sideBySide && baselinePhotos.length > 1 && (
            <div className="ml-1 flex flex-wrap items-center gap-1">
              <span className="text-xs text-muted-foreground">基准：</span>
              {baselinePhotos.map((bp, idx) => (
                <button
                  key={bp.src + idx}
                  type="button"
                  title={caption(bp)}
                  onClick={() => setRefIndex(idx)}
                  className={
                    "rounded px-1.5 py-0.5 text-[11px] transition-colors " +
                    (idx === safeRefIndex
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground")
                  }
                >
                  {idx + 1}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {baselinePhotos.length > 0 && (
            <Button
              size="xs"
              variant={sideBySide ? "secondary" : "outline"}
              onClick={() => setSideBySide((v) => !v)}
            >
              <Columns2 className="size-3.5" />
              {sideBySide ? "并排实拍" : "单图模式"}
            </Button>
          )}
          <Button size="xs" variant="outline" onClick={() => view(currentOut)}>
            <Maximize2 className="size-3.5" />
            大图
          </Button>
        </div>
      </div>

      {/* Hero Comparison Stage (flex-1 fills exact remaining height) */}
      <div
        className={
          "grid min-h-0 flex-1 gap-3 " +
          (sideBySide && currentRef ? "md:grid-cols-2" : "grid-cols-1")
        }
      >
        {sideBySide && currentRef && (
          <div className="flex min-h-0 flex-col gap-1">
            <div className="flex shrink-0 items-center justify-between text-xs text-muted-foreground">
              <span className="truncate">
                基准 #{safeRefIndex + 1}
                {currentRef.detail ? ` · ${currentRef.detail}` : ""}
              </span>
            </div>
            <button
              type="button"
              onClick={() => view(currentRef)}
              className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl border bg-card"
            >
              <Picture
                photo={currentRef}
                className="h-full w-full object-contain"
              />
            </button>
          </div>
        )}

        <div className="flex min-h-0 flex-col gap-1">
          <div className="flex shrink-0 items-center justify-between text-xs text-muted-foreground">
            <span className="truncate">
              成片 #{safeOutIndex + 1}
              {currentOut.detail ? ` · ${currentOut.detail}` : ""}
            </span>
            <span className="shrink-0 font-medium text-foreground">
              {currentPick}
            </span>
          </div>
          {videoCurrent ? (
            <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl border bg-black">
              <video
                key={currentOut.src}
                src={url(currentOut.src)}
                controls
                playsInline
                className="h-full w-full object-contain"
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => view(currentOut)}
              className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl border bg-card"
            >
              <Picture
                photo={currentOut}
                className="h-full w-full object-contain"
              />
            </button>
          )}
        </div>
      </div>

      {/* Pinned Bottom Review & Pick Dock (Always visible above the fold) */}
      <div className="grid shrink-0 gap-2.5 rounded-xl border bg-card p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Quick Pick Buttons */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-0.5 text-xs font-medium text-muted-foreground">
              选片
            </span>
            {picks.map((p) => (
              <Button
                key={p}
                size="xs"
                variant="outline"
                disabled={busy}
                className={currentPick === p ? pickStyle[p] : ""}
                onClick={() => setPick(p)}
              >
                {p}
              </Button>
            ))}
          </div>

          {/* Downstream Closed-Loop Actions */}
          <div className="flex flex-wrap items-center gap-1.5">
            {!videoCurrent && onIterate && (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => onIterate(run, currentOut)}
                title="将此成片设为上一步成片并开启新一轮创作"
              >
                <GitBranch className="size-3.5" />
                继续迭代
              </Button>
            )}
            {!videoCurrent && character && onPromote && (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => onPromote(run, currentOut, character)}
                title={`将此成片加入角色「${character.name}」设定图`}
              >
                <UserPlus className="size-3.5" />
                加入角色设定
              </Button>
            )}
            {!videoCurrent && onPromote && (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => onPromote(run, currentOut)}
                title="以此成片新建参考素材"
              >
                <BookmarkPlus className="size-3.5" />
                存为素材
              </Button>
            )}
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={removeCurrentOutput}
              title="从本次创作移除此成片（保留媒体库原件）"
            >
              <Trash2 className="size-3.5" />
              移除
            </Button>
          </div>
        </div>

        {/* Thumbnails + Inline Note Row */}
        <div className="flex flex-wrap items-center gap-2.5 border-t pt-2">
          {outputs.length > 1 && (
            <div className="flex max-w-[45%] shrink-0 gap-1.5 overflow-x-auto py-0.5">
              {outputs.map((p, idx) => {
                const st = pickOf(run, p)
                return (
                  <button
                    key={p.src + idx}
                    type="button"
                    onClick={() => setOutIndex(idx)}
                    title={`${idx + 1} · ${st} · ${caption(p)}`}
                    className={
                      "relative size-11 shrink-0 overflow-hidden rounded-md border " +
                      (idx === safeOutIndex
                        ? "ring-2 ring-primary ring-offset-1"
                        : "opacity-75 hover:opacity-100")
                    }
                  >
                    <Picture photo={p} className="h-full w-full object-cover" />
                    {st === "正式成片" && (
                      <CheckCircle2 className="absolute top-0.5 right-0.5 size-3 rounded-full bg-emerald-600 text-white" />
                    )}
                    <span className="absolute bottom-0 left-0 rounded-tr bg-black/65 px-1 text-[9px] text-white">
                      {idx + 1}
                    </span>
                  </button>
                )
              })}
            </div>
          )}

          <div className="flex min-w-60 flex-1 items-center gap-1.5">
            <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
            <Input
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && noteDirty && !busy) {
                  e.preventDefault()
                  saveNote()
                }
              }}
              placeholder="记录脸型、光线、动作偏差或选中理由（回车保存）…"
              className="h-8 flex-1 text-xs"
            />
            <Button
              size="xs"
              variant="ghost"
              disabled={busy || !noteDirty}
              onClick={() => saveNote("[Agent初选]")}
            >
              Agent 初选
            </Button>
            <Button
              size="xs"
              variant="secondary"
              disabled={busy || !noteDirty}
              onClick={() => saveNote()}
            >
              保存意见
            </Button>
          </div>
        </div>
      </div>
    </section>
  )
}
