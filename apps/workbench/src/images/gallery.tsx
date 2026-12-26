import { MenuContextTrigger } from "@ui-sdk/react/menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuLabel,
  DropdownMenuGroup,
} from "@/ui/dropdown-menu"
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
  photoMenu,
  removal,
  openLabel,
  selectionPanel,
  flat = false,
  hideSearch = false,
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
  selectionPanel?: (v: T[]) => ReactNode
  removal?: { label: string; request: (v: T[], clear: () => void) => void }
  openLabel?: string
  photoMenu?: (v: T[], clear: () => void, compact: boolean) => ReactNode
  flat?: boolean
  hideSearch?: boolean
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
  const [target, aim] = useState("")
  const [menu, context] = useState<number[] | null>(null)
  const [box, draw] = useState<number[] | null>(null)
  const drag = useRef<number[] | null>(null)
  const blocked = useRef(false)
  const gridRef = useRef<HTMLDivElement>(null)
  const dragBase = useRef<string[]>([])
  const scrollFrame = useRef(0)
  function stopDrag() {
    cancelAnimationFrame(scrollFrame.current)
    drag.current = null
    draw(null)
  }
  function marquee(
    grid: HTMLDivElement,
    clientX: number,
    clientY: number,
    additive: boolean
  ) {
    cancelAnimationFrame(scrollFrame.current)
    if (!drag.current || !grid.isConnected) return
    const bounds = grid.getBoundingClientRect()
    const [x, offset] = drag.current
    const y = offset + bounds.top
    const l = Math.min(x, clientX),
      r = Math.max(x, clientX)
    const t = Math.min(y, clientY),
      b = Math.max(y, clientY)
    draw([l, t, r - l, b - t])
    const hits = Array.from(grid.querySelectorAll<HTMLElement>("[data-tile]"))
      .filter((el) => {
        const rect = el.getBoundingClientRect()
        return (
          rect.left < r && rect.right > l && rect.top < b && rect.bottom > t
        )
      })
      .map((el) => el.dataset.tile!)
    if (photoMenu) setAnchor(hits[0] || "")
    pick(
      photoMenu && additive
        ? [...new Set([...dragBase.current, ...hits])]
        : hits
    )
    if (!photoMenu) return
    const top =
      grid.parentElement?.querySelector(".ig-bar")?.getBoundingClientRect()
        .bottom || 0
    const delta =
      clientY > innerHeight - 42 && bounds.bottom > innerHeight
        ? 16
        : clientY < top + 32 && bounds.top < top
          ? -16
          : 0
    if (delta)
      scrollFrame.current = requestAnimationFrame(() => {
        if (!drag.current || !grid.isConnected) return
        const before = window.scrollY
        window.scrollBy(0, delta)
        if (window.scrollY !== before) marquee(grid, clientX, clientY, additive)
      })
  }
  const visible = tiles.filter((t) =>
    [
      t.title,
      t.info,
      t.badge,
      t.search,
      !photoMenu && t.photo && caption(t.photo),
    ]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase())
  )
  const allowed = visible.filter(selectable)
  const picked = new Set(ids)
  const selected = allowed.filter((t) => picked.has(t.id))
  const pointed = allowed.find((t) => t.id === target)
  const targets = !pointed ? [] : ids.includes(target) ? selected : [pointed]
  const photos = visible.filter((t) => t.photo)
  const index = photos.findIndex((t) => t.id === focus)
  const current = photos[index]
  function clear() {
    pick([])
    context(null)
    setAnchor("")
  }
  function selectPhoto(t: T, shift: boolean, additive: boolean) {
    if (!selectable(t)) return
    if (shift && anchor) {
      const a = allowed.findIndex((v) => v.id === anchor),
        b = allowed.indexOf(t)
      if (a >= 0) {
        const range = allowed
          .slice(Math.min(a, b), Math.max(a, b) + 1)
          .map((v) => v.id)
        pick(additive ? [...new Set([...ids, ...range])] : range)
        return
      }
    }
    if (additive) flip(t, false)
    else {
      pick([t.id])
      setAnchor(t.id)
    }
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
      pick(picked.has(t.id) ? ids.filter((i) => i !== t.id) : [...ids, t.id])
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
  function selectAll() {
    pick(allowed.map((t) => t.id))
    if (photoMenu) setAnchor(allowed[0]?.id || "")
  }
  function activate(t: T) {
    if (open) open(t)
    else if (t.photo) show(t.id)
  }
  function menuItems(v: T[], compact = false) {
    if (!v.length) return null
    return (
      <DropdownMenuGroup>
        <DropdownMenuLabel className="truncate">
          {v.length > 1 ? "已选 " + v.length + " 项" : v[0].title}
        </DropdownMenuLabel>
        {v.length === 1 && (
          <DropdownMenuItem onClick={() => activate(v[0])}>
            {openLabel || "查看大图"}
          </DropdownMenuItem>
        )}
        {v.length > 1 && !compact && v.filter((t) => t.photo).length > 1 && (
          <DropdownMenuItem onClick={() => pair(true)}>
            并排对比
          </DropdownMenuItem>
        )}
        {photoMenu?.(v, v === selected ? clear : () => {}, compact)}
        {removal && !compact && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onClick={() => removal.request(v, clear)}
            >
              {removal.label}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuGroup>
    )
  }
  const buttons = (
    <>
      {selected.filter((t) => t.photo).length > 1 && (
        <Action on={() => pair(true)}>并排对比</Action>
      )}
      {selected.length > 0 && actions?.(selected, clear)}
      {removal && (
        <Button
          size="sm"
          variant="ghost"
          className="text-destructive"
          onClick={() => removal.request(selected, clear)}
        >
          {removal.label}
        </Button>
      )}
      {photoMenu && (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="sm" variant="outline" />}>
            更多操作
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            {menuItems(selected, true)}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={selectAll}>
              全选当前结果
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() =>
                pick(allowed.filter((t) => !picked.has(t.id)).map((t) => t.id))
              }
            >
              反选
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <Action on={clear}>取消选择</Action>
    </>
  )
  const grid = (
    <div
      ref={gridRef}
      tabIndex={photoMenu ? -1 : undefined}
      className={"ig-grid " + (list ? "ig-list" : "")}
      style={{
        columnWidth: list ? undefined : width,
        gridTemplateColumns: list
          ? "1fr"
          : "repeat(auto-fill,minmax(min(100%," + width + "px),1fr))",
      }}
      onPointerDown={(e) => {
        dragBase.current = ids
        blocked.current = false
        if (
          photoMenu &&
          e.target === e.currentTarget &&
          e.button === 0 &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.shiftKey
        ) {
          e.currentTarget.focus({ preventScroll: true })
          clear()
        }
        if (
          e.pointerType === "mouse" &&
          e.button === 0 &&
          !(e.target as HTMLElement).closest(
            "input,footer,button:not(.ig-main)"
          )
        )
          drag.current = [
            e.clientX,
            e.clientY - e.currentTarget.getBoundingClientRect().top,
          ]
      }}
      onPointerMove={(e) => {
        if (!drag.current || e.buttons !== 1) return
        const [x, y] = drag.current
        if (
          !blocked.current &&
          Math.abs(e.clientX - x) +
            Math.abs(
              e.clientY - y - e.currentTarget.getBoundingClientRect().top
            ) <
            8
        )
          return
        if (!blocked.current) {
          if (photoMenu) e.currentTarget.focus({ preventScroll: true })
          e.currentTarget.setPointerCapture(e.pointerId)
          blocked.current = true
        }
        marquee(
          e.currentTarget,
          e.clientX,
          e.clientY,
          e.ctrlKey || e.metaKey || e.shiftKey
        )
      }}
      onPointerUp={stopDrag}
      onPointerCancel={stopDrag}
      onLostPointerCapture={stopDrag}
      onPointerLeave={() => {
        if (!blocked.current) stopDrag()
      }}
    >
      {visible.map((t) => {
        const tile = (
          <article
            key={t.id}
            data-tile={t.id}
            data-picked={picked.has(t.id)}
            onPointerDownCapture={(e) => {
              if (photoMenu && e.button === 2 && !picked.has(t.id))
                selectPhoto(t, false, false)
            }}
            onContextMenu={(e) => {
              if (photoMenu) {
                if (!picked.has(t.id)) selectPhoto(t, false, false)
                return
              }
              if (!selectable(t)) return
              e.preventDefault()
              if (!picked.has(t.id)) pick([t.id])
              context([
                Math.max(0, Math.min(innerWidth - 250, e.clientX)),
                Math.min(innerHeight * 0.4, e.clientY),
              ])
            }}
          >
            <button
              className="ig-main"
              aria-pressed={photoMenu ? picked.has(t.id) : undefined}
              onDoubleClick={
                photoMenu
                  ? (e) => {
                      if (
                        !blocked.current &&
                        !e.ctrlKey &&
                        !e.metaKey &&
                        !e.shiftKey
                      )
                        activate(t)
                    }
                  : undefined
              }
              onDragStart={photoMenu ? (e) => e.preventDefault() : undefined}
              onClick={(e) => {
                if (blocked.current && e.detail) return
                if (photoMenu) {
                  if (e.detail === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey)
                    activate(t)
                  else selectPhoto(t, e.shiftKey, e.ctrlKey || e.metaKey)
                  return
                }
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
                    className={
                      flat ? "object-contain" : "object-cover object-top"
                    }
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
                {(t.badge || t.photo?.mediaType === "video") && (
                  <small>
                    {[t.photo?.mediaType === "video" && "▶ 视频", t.badge]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                )}
              </div>
              <div className="ig-caption">
                <strong title={t.title}>{t.title}</strong>
                <span title={t.info}>{t.info || "—"}</span>
              </div>
            </button>
            {!photoMenu && selectable(t) && (
              <input
                type="checkbox"
                checked={picked.has(t.id)}
                aria-label={"选择 " + t.title}
                onChange={() => {}}
                onClick={(e) => flip(t, e.shiftKey)}
              />
            )}
            {t.photo && (selectable(t) || !open) && (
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
        )
        return photoMenu && selectable(t) ? (
          <MenuContextTrigger key={t.id} render={tile} payload={t.id} />
        ) : (
          tile
        )
      })}
    </div>
  )
  return (
    <div
      className={
        photoMenu
          ? flat
            ? "ig-wrap ig-photos ig-settings"
            : "ig-wrap ig-photos"
          : "ig-wrap"
      }
      onKeyDown={(e) => {
        if (
          !photoMenu ||
          !e.currentTarget.contains(e.target as Node) ||
          (e.target as HTMLElement).closest(
            "input:not([type=checkbox]),textarea,select,[contenteditable=true]"
          )
        )
          return
        if (
          e.key === "Delete" &&
          !e.repeat &&
          removal &&
          selected.length &&
          !current &&
          !compare
        ) {
          e.preventDefault()
          removal.request(selected, clear)
        }
        if (e.key === "Escape") {
          stopDrag()
          clear()
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
          e.preventDefault()
          selectAll()
        }
      }}
    >
      {(!photoMenu || !selected.length) && (
        <Tools>
          {!hideSearch && (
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
          )}
          {tools}
          {photoMenu && (
            <span className="hidden text-xs text-muted-foreground xl:inline">
              拖动框选 · Shift 连选 · 双击{openLabel ? "打开" : "预览"}
            </span>
          )}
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
          {!flat && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="切换视图"
              onClick={() => toggle(!list)}
            >
              {list ? <Grid2x2 /> : <List />}
            </Button>
          )}
          {!!allowed.length && (
            <Action
              on={
                photoMenu
                  ? () => {
                      gridRef.current?.focus({ preventScroll: true })
                      selectAll()
                    }
                  : selectAll
              }
            >
              全选
            </Action>
          )}
        </Tools>
      )}
      {children}
      {!!selected.length && (
        <div className="ig-bar">
          <Tools>
            <b>已选 {selected.length}</b>
            {!photoMenu && (
              <Action
                on={() =>
                  pick(
                    allowed.filter((t) => !picked.has(t.id)).map((t) => t.id)
                  )
                }
              >
                反选
              </Action>
            )}
            {buttons}
          </Tools>
          {selectionPanel?.(selected)}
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
      {photoMenu ? (
        <DropdownMenu
          onPayloadChange={(id) => {
            if (typeof id === "string") {
              aim(id)
              const target = allowed.find((t) => t.id === id)
              if (target && !picked.has(id)) selectPhoto(target, false, false)
            }
          }}
        >
          {grid}
          <DropdownMenuContent className="w-52">
            {menuItems(targets)}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        grid
      )}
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
