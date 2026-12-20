import { MediaLink } from "./media-picker"
import { useState, useRef, type ReactNode } from "react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Dialog, DialogContent, DialogTitle } from "@/ui/dialog"
import { Choose, Picture } from "./controls"
import { caption, type Photo, type Item } from "./model"
import {
  Grid2x2,
  List,
  UserRound,
  ZoomIn,
  ChevronLeft,
  ChevronRight,
} from "lucide-react"

export function Modal({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <DialogContent variant="reader" className="max-w-5xl p-4">
        <DialogTitle className="mb-3 shrink-0 truncate pr-9">
          {title}
        </DialogTitle>
        <div className="grid min-h-0 auto-rows-max grid-cols-[minmax(0,1fr)] gap-3 overflow-auto">
          {children}
        </div>
      </DialogContent>
    </Dialog>
  )
}
export function Tools({ children }: { children: ReactNode }) {
  return <div className="ig-tools">{children}</div>
}
export function Action({
  children,
  on,
  active = false,
  disabled = false,
}: {
  children: ReactNode
  on: () => void
  active?: boolean
  disabled?: boolean
}) {
  return (
    <Button
      variant={active ? "default" : "outline"}
      disabled={disabled}
      size="sm"
      onClick={on}
    >
      {children}
    </Button>
  )
}
export type Tile = {
  id: string
  photo?: Photo
  title: string
  info?: string
  search?: string
  item?: Item
  badge?: string
  footer?: ReactNode
  hoverPhoto?: Photo
  content?: ReactNode
}
export function Gallery<T extends Tile>({
  tiles,
  open,
  actions,
  tools,
  placeholder = "搜索图片或标注",
  empty = "暂无图片",
  size = 188,
  previewActions,
  selectable = () => true,
  children,
}: {
  tiles: T[]
  open?: (v: T) => void
  actions?: (v: T[], clear: () => void) => ReactNode
  tools?: ReactNode
  placeholder?: string
  empty?: string
  size?: number
  previewActions?: (v: T, close: () => void) => ReactNode
  selectable?: (v: T) => boolean
  children?: ReactNode
}) {
  const [ids, pick] = useState<string[]>([])
  const [anchor, setAnchor] = useState("")
  const [query, search] = useState("")
  const [width, resize] = useState(size)
  const [list, toggle] = useState(false)
  const [focus, show] = useState("")
  const [compare, pair] = useState(false)
  const [zoom, scale] = useState(1)
  const [menu, context] = useState<number[] | null>(null)
  const [box, draw] = useState<number[] | null>(null)
  const drag = useRef<number[] | null>(null)
  const blocked = useRef(false)
  const visible = tiles.filter((t) =>
    [t.title, t.info, t.badge, t.search, t.photo && caption(t.photo)]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase())
  )
  const allowed = visible.filter(selectable)
  const selected = allowed.filter((t) => ids.includes(t.id))
  const photos = visible.filter((t) => t.photo)
  const index = photos.findIndex((t) => t.id === focus)
  const current = photos[index]
  function clear() {
    pick([])
    context(null)
    setAnchor("")
  }
  function flip(t: T, shift: boolean) {
    if (!selectable(t)) return
    const a = allowed.findIndex((i) => i.id === anchor),
      b = allowed.indexOf(t)
    if (shift && a >= 0)
      pick([
        ...new Set([
          ...ids,
          ...allowed.slice(Math.min(a, b), Math.max(a, b) + 1).map((v) => v.id),
        ]),
      ])
    else {
      pick(ids.includes(t.id) ? ids.filter((i) => i !== t.id) : [...ids, t.id])
      setAnchor(t.id)
    }
  }
  function close() {
    show("")
    pair(false)
    scale(1)
  }
  function move(n: number) {
    show(photos[(index + n + photos.length) % photos.length].id)
    scale(1)
  }
  const buttons = (
    <>
      {selected.filter((t) => t.photo).length > 1 && (
        <Action on={() => pair(true)}>并排对比</Action>
      )}
      {selected.length > 0 && actions?.(selected, clear)}
      <Action on={clear}>取消选择</Action>
    </>
  )
  return (
    <div className="ig-wrap">
      <Tools>
        <Input
          aria-label={placeholder}
          className="max-w-sm min-w-36 flex-1"
          value={query}
          onChange={(e) => {
            search(e.target.value)
            clear()
          }}
          placeholder={placeholder}
        />
        {tools}
        <span className="ml-auto text-xs text-muted-foreground">
          {visible.length} 项
        </span>
        {!list && (
          <input
            className="w-20 accent-primary"
            type="range"
            aria-label="缩略图大小"
            min="128"
            max="340"
            value={width}
            onChange={(e) => resize(+e.target.value)}
          />
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="切换视图"
          onClick={() => toggle(!list)}
        >
          {list ? <Grid2x2 /> : <List />}
        </Button>
        {!!allowed.length && (
          <Action on={() => pick(allowed.map((t) => t.id))}>全选</Action>
        )}
      </Tools>
      {children}
      {!!selected.length && (
        <div className="ig-bar">
          <Tools>
            <b>已选 {selected.length}</b>
            <Action
              on={() =>
                pick(
                  allowed.filter((t) => !ids.includes(t.id)).map((t) => t.id)
                )
              }
            >
              反选
            </Action>
            {buttons}
          </Tools>
        </div>
      )}
      {menu && !!selected.length && (
        <div
          className="fixed inset-0 z-40"
          onClick={() => context(null)}
          onContextMenu={(e) => {
            e.preventDefault()
            context(null)
          }}
        >
          <div
            className="fixed max-h-[55vh] w-60 max-w-full overflow-auto rounded-lg border bg-popover p-3 shadow-xl"
            style={{ left: menu[0], top: menu[1] }}
          >
            <Tools>{buttons}</Tools>
          </div>
        </div>
      )}
      {!visible.length && (
        <div className="ig-empty">
          {query ? "没有匹配结果" : empty}{" "}
          {query && <Action on={() => search("")}>清除搜索</Action>}
        </div>
      )}
      <div
        className={"ig-grid " + (list ? "ig-list" : "")}
        style={{
          columnWidth: list ? undefined : width,
          gridTemplateColumns: list
            ? "1fr"
            : "repeat(auto-fill,minmax(min(100%," + width + "px),1fr))",
        }}
        onPointerDown={(e) => {
          blocked.current = false
          if (
            e.pointerType === "mouse" &&
            e.button === 0 &&
            !(e.target as HTMLElement).closest(
              "input,footer,button:not(.ig-main)"
            )
          )
            drag.current = [e.clientX, e.clientY]
        }}
        onPointerMove={(e) => {
          if (!drag.current || e.buttons !== 1) return
          const [x, y] = drag.current,
            l = Math.min(x, e.clientX),
            r = Math.max(x, e.clientX),
            t = Math.min(y, e.clientY),
            b = Math.max(y, e.clientY)
          if (!blocked.current && b - t + r - l < 8) return
          blocked.current = true
          e.currentTarget.setPointerCapture(e.pointerId)
          draw([l, t, r - l, b - t])
          const hits = Array.from(
            e.currentTarget.querySelectorAll<HTMLElement>("[data-tile]")
          )
            .filter((el) => {
              const rect = el.getBoundingClientRect()
              return (
                rect.left < r &&
                rect.right > l &&
                rect.top < b &&
                rect.bottom > t
              )
            })
            .map((el) => el.dataset.tile!)
          pick(hits)
        }}
        onPointerUp={() => {
          drag.current = null
          draw(null)
        }}
        onLostPointerCapture={() => {
          drag.current = null
          draw(null)
        }}
      >
        {visible.map((t) => (
          <article
            key={t.id}
            data-tile={t.id}
            data-picked={ids.includes(t.id)}
            onContextMenu={(e) => {
              if (!selectable(t)) return
              e.preventDefault()
              if (!ids.includes(t.id)) pick([t.id])
              context([
                Math.max(0, Math.min(innerWidth - 250, e.clientX)),
                Math.min(innerHeight * 0.4, e.clientY),
              ])
            }}
          >
            <button
              className="ig-main"
              onClick={(e) => {
                if (blocked.current) return
                if (
                  (e.shiftKey || e.ctrlKey || e.metaKey || selected.length) &&
                  selectable(t)
                )
                  flip(t, e.shiftKey)
                else if (open) open(t)
                else show(t.id)
              }}
            >
              <div className="ig-cover">
                {t.photo ? (
                  <Picture
                    photo={t.photo}
                    className="object-cover object-top"
                  />
                ) : (
                  t.content || <UserRound size={42} strokeWidth={1} />
                )}
                {t.hoverPhoto && (
                  <span className="im-hover">
                    <Picture
                      photo={t.hoverPhoto}
                      className="object-cover object-top"
                    />
                  </span>
                )}
                {t.badge && <small>{t.badge}</small>}
              </div>
              <div className="ig-caption">
                <strong title={t.title}>{t.title}</strong>
                <span title={t.info}>{t.info || "—"}</span>
              </div>
            </button>
            {selectable(t) && (
              <input
                type="checkbox"
                checked={ids.includes(t.id)}
                aria-label={"选择 " + t.title}
                onChange={() => {}}
                onClick={(e) => flip(t, e.shiftKey)}
              />
            )}
            {t.photo && (
              <button
                className="ig-zoom"
                aria-label={"预览 " + t.title}
                onClick={() => show(t.id)}
              >
                <ZoomIn size={16} />
              </button>
            )}
            {t.footer && <footer>{t.footer}</footer>}
          </article>
        ))}
      </div>
      {box && (
        <div
          className="pointer-events-none fixed z-30 border border-primary bg-primary/15"
          style={{ left: box[0], top: box[1], width: box[2], height: box[3] }}
        />
      )}
      {(compare || current) && (
        <Modal title={compare ? "并排对比" : current.title} close={close}>
          <Tools>
            {!compare && (
              <>
                <Action on={() => move(-1)}>
                  <ChevronLeft />
                  上一张
                </Action>
                {index + 1} / {photos.length}
                <Action on={() => move(1)}>
                  下一张
                  <ChevronRight />
                </Action>
              </>
            )}
            <input
              type="range"
              aria-label="放大"
              min={1}
              max={4}
              step={0.25}
              value={zoom}
              onChange={(e) => scale(+e.target.value)}
            />
            {Math.round(zoom * 100)}%
            {!compare && previewActions?.(current, close)}
            {!compare && current.photo && (
              <MediaLink key={current.photo.src} photo={current.photo} />
            )}
          </Tools>
          <div className="flex gap-3 overflow-auto">
            {(compare ? selected.filter((t) => t.photo) : [current]).map(
              (t) => (
                <div
                  key={t.id}
                  className={
                    compare ? "min-w-[min(44vw,360px)] flex-1" : "w-full"
                  }
                >
                  <div className="h-[54dvh] overflow-auto rounded-lg bg-muted">
                    <div
                      style={{
                        width: zoom * 100 + "%",
                        height: zoom * 100 + "%",
                      }}
                    >
                      <Picture
                        full
                        photo={t.photo!}
                        className="object-contain"
                      />
                    </div>
                  </div>
                  <p className="mt-2 font-medium">{t.title}</p>
                  <p className="text-xs wrap-anywhere text-muted-foreground">
                    {t.item?.kind === "run" ? caption(t.photo!) : t.info}
                  </p>
                  {t.item?.kind === "run" && (
                    <div className="mt-2 grid gap-2 text-xs wrap-anywhere">
                      <p>
                        {[
                          t.item.fields.model,
                          t.item.fields.lora,
                          t.item.fields.weight,
                          "Seed " + (t.item.fields.seed || "—"),
                          "Steps " + t.item.fields.steps,
                          "CFG " + t.item.fields.cfg,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {t.item.photos.map((p, i) => (
                          <div key={i} title={caption(p)} className="size-14">
                            <Picture photo={p} className="object-contain" />
                          </div>
                        ))}
                      </div>
                      {t.item.fields.resolved}
                    </div>
                  )}
                </div>
              )
            )}
          </div>
        </Modal>
      )}
    </div>
  )
}

export function EditFields({
  title,
  fields,
  initial = {},
  submit,
  close,
}: {
  title: string
  fields: Record<string, string | string[]>
  initial?: Record<string, string | undefined>
  submit: (values: Record<string, string>) => void
  close: () => void
}) {
  const [values, set] = useState<Record<string, string>>({})
  return (
    <Modal title={title} close={close}>
      <div className="grid gap-3 sm:grid-cols-2">
        {Object.entries(fields).map(([k, v]) => {
          const name = typeof v === "string" ? v : v[0],
            value = values[k] ?? initial[k] ?? ""
          const change = (s: string) => set({ ...values, [k]: s })
          return (
            <label key={k} className="grid gap-1">
              {name}
              {typeof v === "string" ? (
                <Input
                  placeholder="未修改则保留"
                  value={value}
                  onChange={(e) => change(e.target.value)}
                />
              ) : (
                <Choose
                  label={name}
                  value={value}
                  change={change}
                  options={Array.from(new Set(["", ...v.slice(1), value]))}
                />
              )}
            </label>
          )
        })}
      </div>
      <Tools>
        <Action on={close}>取消</Action>
        <Action
          active
          disabled={!Object.keys(values).length}
          on={() => {
            submit(values)
            close()
          }}
        >
          应用修改
        </Action>
      </Tools>
    </Modal>
  )
}
