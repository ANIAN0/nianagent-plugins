import { useRef, useState } from "react"
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  LayoutGrid,
  Plus,
  Star,
  X,
} from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { DropdownMenuItem } from "@/ui/dropdown-menu"
import { Choose, Field, isVideo, Picture } from "./controls"
import { Action, Gallery, Modal, Tools, type Tile } from "./gallery"
import { field, pickOf } from "./creation"
import { references } from "./reference-model"
import { MediaPicker } from "./media-picker"
import { SheetComposer } from "./sheet-composer"
import {
  caption,
  defaultsFor,
  photoTags,
  settingTags,
  type Item,
  type Photo,
} from "./model"
import {
  addCharacterSettings,
  digest,
  fresh,
  isDefaultRef,
  isImageFile,
  live,
  moveDefaultRef,
  photoSet,
  selectionKey,
  setBaselineRef,
  setDefaultRefs,
  split,
  thumb,
  titleOf,
  unique,
  type DetailProps,
} from "./character-model"
import { ConfirmRemoval, type Removal } from "./character-tools"

type Asset = Tile & { photo: Photo; item?: Item }

export function Assets(
  w: DetailProps & {
    tab: string
    runs: Item[]
    viewCreation?: (i: Item) => void
  }
) {
  const { tab, c, items, persist, open, openInStudio, runs, viewCreation } = w
  const result = tab === "成片",
    setting = tab === "设定图"
  const [filter, set] = useState("全部")
  const [tagging, tag] = useState("")
  const [removing, remove] = useState<Removal | null>(null)
  const importRole = setting ? "设定图" : "原图"
  const [library, pick] = useState(false)
  const [composer, setComposer] = useState<{
    photos: Photo[]
    clear: () => void
  } | null>(null)
  const [status, tell] = useState("")
  const [drag, hover] = useState(false)
  const upload = useRef<HTMLInputElement>(null),
    folder = useRef<HTMLInputElement>(null)
  const selected = live(c).filter((p) =>
    setting ? p.role !== "原图" : p.role === "原图"
  )
  const defaultOrder = new Map(
    defaultsFor(c).map((p, idx) => [p.src, idx + 1])
  )
  const tiles: Asset[] = result
    ? runs.flatMap((item, n) =>
        item.outputs.map((output) => {
          const photo = {
            ...output,
            tags: item.meta?.["tags." + output.src] ?? output.tags ?? "",
          }
          return {
            item,
            photo,
            id: item.id + "-" + output.src,
            title: viewCreation
              ? field(item, "scene") || item.name
              : "尝试 " + (runs.length - n) + " · " + titleOf(item),
            info: [viewCreation && titleOf(item), ...photoTags(photo)]
              .filter(Boolean)
              .join(" · "),
            badge: pickOf(item, output) !== "待筛选" ? pickOf(item, output) : undefined,
            search: [
              ...Object.values(item.fields),
              ...item.photos.map(caption),
              item.note,
            ].join(" "),
          }
        })
      )
    : selected.map((photo) => {
        const order = defaultOrder.get(photo.src)
        return {
          id: photo.src,
          photo,
          title: photo.detail || (photo.role === "原图" ? "原图" : "设定图"),
          info: photoTags(photo).join(" · "),
          badge: order ? (order === 1 ? "基准 #1" : "默认 #" + order) : undefined,
        }
      })
  const tags = (t: Asset) => photoTags(t.photo)
  const filters = unique(["全部", ...tiles.flatMap(tags)])
  const shown =
    filter === "全部" || !filters.includes(filter)
      ? tiles
      : tiles.filter((t) => tags(t).includes(filter))
  function update(list: Asset[], fn: (p: Photo) => Photo, done?: () => void) {
    persist(
      [
        {
          ...c,
          photos: c.photos.map((p) =>
            list.some((t) => p.src === t.photo.src) ? fn(p) : p
          ),
        },
      ],
      done
    )
  }
  function add(photos: Photo[], done?: () => void) {
    const role = importRole
    const existing = new Set(live(c).map((p) => p.src))
    const fresh = photoSet(photos)
      .filter((p) => !existing.has(p.src))
      .map((p) => ({ ...p, role, angle: "", removed: "", use: "" }))
    if (!fresh.length) {
      tell("图片都已在角色库中，已跳过重复项")
      done?.()
      return
    }
    persist([{ ...c, photos: photoSet([...c.photos, ...fresh]) }], () => {
      tell(
        "已加入 " +
          fresh.length +
          " 张，跳过重复 " +
          (photos.length - fresh.length) +
          " 张"
      )
      set("全部")
      done?.()
    })
  }
  async function files(input: FileList | null) {
    const list = Array.from(input || []).filter(isImageFile)
    if (!list.length) return tell("请选择 JPEG、PNG 或 WebP 图片")
    if (list.reduce((n, f) => n + f.size, 0) > 63 * 1024 * 1024)
      return tell("本批超过 63 MB，请分批导入")
    try {
      const photos: Photo[] = []
      const seen = new Set(live(c).map((p) => p.src))
      for (const [i, file] of list.entries()) {
        tell("正在检查 " + (i + 1) + " / " + list.length)
        const hash = await digest(file)
        if (!seen.has(hash))
          photos.push({
            src: URL.createObjectURL(file),
            detail: file.name,
            origin: "",
            role: "原图",
          })
        seen.add(hash)
      }
      if (!photos.length) return tell("已跳过 " + list.length + " 张重复图片")
      tell("正在保存 " + photos.length + " 张图片")
      add(photos, () => {
        photos.forEach((p) => URL.revokeObjectURL(p.src))
        tell(
          "已加入 " +
            photos.length +
            " 张，跳过重复 " +
            (list.length - photos.length) +
            " 张"
        )
      })
    } catch {
      tell("无法读取文件，请重新选择")
    }
  }
  const source = references(items).flatMap((i) =>
    i.photos.map((p) => ({ ...p, origin: i.id }))
  )
  function coverWith(t: Asset, clear: () => void) {
    const photo = t.photo
    persist(
      [
        {
          ...fresh(c, { cover: photo.src }),
          outputs: t.item
            ? [{ ...photo, role: "封面", origin: t.item.id }]
            : [],
        },
      ],
      clear
    )
  }
  const destination = setting ? "原图" : "设定图"
  function move(v: Asset[], clear: () => void) {
    update(
      v,
      (p) => ({ ...p, role: destination, tags: photoTags(p).join(",") }),
      clear
    )
  }
  function inspect(t: Asset) {
    if (viewCreation) viewCreation(t.item!)
    else if (openInStudio) openInStudio(t.item!.id)
    else open(t.item!)
  }
  const inspectLabel = viewCreation ? "查看所属创作" : "在创作页打开"
  function photoMenu(v: Asset[], clear: () => void, compact: boolean) {
    const allDefault = !result && v.every((t) => defaultOrder.has(t.photo.src))
    const imageItems = v.filter((t) => !isVideo(t.photo))
    return (
      <>
        {result && v.length === 1 && (
          <>
            {openInStudio && (
              <DropdownMenuItem onClick={() => openInStudio(v[0].item!.id)}>
                在创作页打开
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={() => inspect(v[0])}>
              {inspectLabel}
            </DropdownMenuItem>
          </>
        )}
        {!compact && (
          <>
            <DropdownMenuItem onClick={() => tag(selectionKey(v))}>
              编辑标签
            </DropdownMenuItem>
            {result ? (
              imageItems.length > 0 && (
                <DropdownMenuItem onClick={() => addSettings(imageItems, clear)}>
                  加入设定图
                </DropdownMenuItem>
              )
            ) : (
              <>
                <DropdownMenuItem
                  onClick={() =>
                    persist(
                      [
                        setDefaultRefs(
                          c,
                          v.map((t) => t.photo.src),
                          !allDefault
                        ),
                      ],
                      clear
                    )
                  }
                >
                  {allDefault ? "取消默认参考" : "设为默认参考"}
                </DropdownMenuItem>
                {v.length === 1 && (
                  <DropdownMenuItem
                    onClick={() =>
                      persist([setBaselineRef(c, v[0].photo.src)], clear)
                    }
                  >
                    设为第 1 基准图
                  </DropdownMenuItem>
                )}
                {imageItems.length >= 2 && imageItems.length <= 4 && (
                  <DropdownMenuItem
                    onClick={() =>
                      setComposer({
                        photos: imageItems.map((t) => t.photo),
                        clear,
                      })
                    }
                  >
                    拼为设定母版
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => move(v, clear)}>
                  移至{destination}
                </DropdownMenuItem>
              </>
            )}
          </>
        )}
        {v.length === 1 && !isVideo(v[0].photo) && (
          <DropdownMenuItem onClick={() => coverWith(v[0], clear)}>
            设为封面
          </DropdownMenuItem>
        )}
      </>
    )
  }
  function actions(v: Asset[], clear: () => void) {
    const allDefault = !result && v.every((t) => defaultOrder.has(t.photo.src))
    const imageItems = v.filter((t) => !isVideo(t.photo))
    return (
      <>
        <Action
          active={tagging === selectionKey(v)}
          on={() => tag(tagging === selectionKey(v) ? "" : selectionKey(v))}
        >
          编辑标签
        </Action>
        {result ? (
          <>
            {imageItems.length > 0 && (
              <Action on={() => addSettings(imageItems, clear)}>加入设定图</Action>
            )}
            {v.length === 1 && openInStudio && (
              <Action active on={() => openInStudio(v[0].item!.id)}>
                <ExternalLink className="size-3.5" />
                创作页
              </Action>
            )}
            {v.length === 1 && (
              <Action on={() => inspect(v[0])}>{inspectLabel}</Action>
            )}
          </>
        ) : (
          <>
            <Action
              active={!allDefault}
              on={() =>
                persist(
                  [
                    setDefaultRefs(
                      c,
                      v.map((t) => t.photo.src),
                      !allDefault
                    ),
                  ],
                  clear
                )
              }
            >
              <Star className="size-3.5" />
              {allDefault ? "取消默认参考" : "设为默认参考"}
            </Action>
            {v.length === 1 && defaultOrder.get(v[0].photo.src) !== 1 && (
              <Action
                on={() => persist([setBaselineRef(c, v[0].photo.src)], clear)}
              >
                设为第 1 基准图
              </Action>
            )}
            {imageItems.length >= 2 && imageItems.length <= 4 && (
              <Action
                on={() =>
                  setComposer({
                    photos: imageItems.map((t) => t.photo),
                    clear,
                  })
                }
              >
                <LayoutGrid className="size-3.5" />
                拼为设定母版
              </Action>
            )}
            <Action on={() => move(v, clear)}>移至{destination}</Action>
          </>
        )}
      </>
    )
  }
  function requestRemoval(v: Asset[], clear: () => void) {
    if (!result) {
      remove({
        title: "从「" + c.name + "」移除 " + v.length + " 项素材？",
        description: "媒体库原件和历史创作都会保留。",
        action: "移除",
        confirm: () => update(v, (p) => ({ ...p, removed: "1" }), clear),
      })
      return
    }
    const changes = new Map<string, Item>()
    for (const t of v) {
      const run = t.item!
      const next = changes.get(run.id) ?? { ...run, meta: { ...run.meta } }
      next.outputs = next.outputs.filter((p) => p.src !== t.photo.src)
      delete next.meta?.["tags." + t.photo.src]
      delete next.meta?.["pick." + t.photo.src]
      changes.set(run.id, next)
    }
    for (const next of changes.values()) {
      const hasApproved = next.outputs.some(
        (p) => pickOf(next, p) === "正式成片"
      )
      if (!next.outputs.length) {
        next.meta!.state = "待执行"
      } else if (hasApproved) {
        next.meta!.state = "已完成"
      } else if (next.meta?.state === "已完成") {
        next.meta!.state =
          next.outputs.length < +next.fields.count ? "部分完成" : "待选片"
      }
    }
    remove({
      title: "删除 " + v.length + " 个成片？",
      description: "只从对应尝试中移除。创作、尝试和媒体库原件都会保留。",
      action: "删除成片",
      confirm: () => persist([...changes.values()], clear),
    })
  }
  function changeTags(v: Asset[], add: string[], del: Set<string>) {
    const labels = (p: Photo) =>
      unique([...photoTags(p).filter((name) => !del.has(name)), ...add]).join(
        ","
      )
    if (!result)
      return update(
        v,
        (p) => ({ ...p, role: importRole, tags: labels(p) }),
        () => tag("")
      )
    const changes = new Map<string, Item>()
    for (const t of v) {
      const run = t.item!
      let next = changes.get(run.id)
      if (!next) {
        next = { ...run, meta: { ...run.meta } }
        changes.set(run.id, next)
      }
      next.meta!["tags." + t.photo.src] = labels(t.photo)
    }
    persist([...changes.values()], () => tag(""))
  }
  function addSettings(v: Asset[], clear: () => void) {
    persist(
      [
        addCharacterSettings(
          c,
          v.map((t) => ({ ...t.photo, origin: t.item!.id }))
        ),
      ],
      () => {
        clear()
        tell("已加入设定图")
      }
    )
  }
  return (
    <div
      className="ig-wrap"
      style={{ outline: drag ? "2px dashed var(--primary)" : "" }}
      onDragOver={(e) => {
        if (!result) {
          e.preventDefault()
          hover(true)
        }
      }}
      onDragLeave={() => hover(false)}
      onDrop={(e) => {
        e.preventDefault()
        hover(false)
        if (!result) void files(e.dataTransfer.files)
      }}
    >
      {!result && (
        <Tools>
          <input
            hidden
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp"
            ref={upload}
            onChange={(e) => {
              void files(e.target.files)
              e.target.value = ""
            }}
          />
          <input
            hidden
            type="file"
            multiple
            ref={folder}
            {...{ webkitdirectory: "" }}
            onChange={(e) => {
              void files(e.target.files)
              e.target.value = ""
            }}
          />
          <Action active on={() => upload.current?.click()}>
            <Plus />
            上传图片
          </Action>
          <Action on={() => folder.current?.click()}>导入文件夹</Action>
          <MediaPicker role={importRole} add={add} />
          <Action on={() => pick(true)}>从参考库选择</Action>
          <span role="status" className="ig-sub">
            {status || "支持拖放和自动去重"}
          </span>
        </Tools>
      )}
      {result && status && <span role="status">{status}</span>}
      <Gallery
        key={filter}
        placeholder={result ? "搜索成片" : "搜索图片或标签"}
        selectionPanel={
          tagging
            ? (v) =>
                tagging === selectionKey(v) && (
                  <TagEditor
                    key={tagging}
                    rows={v.map(tags)}
                    suggestions={unique([
                      ...settingTags,
                      ...live(c).flatMap(photoTags),
                      ...tiles.flatMap(tags),
                    ])}
                    close={() => tag("")}
                    save={(add, del) => changeTags(v, add, del)}
                  />
                )
            : undefined
        }
        tiles={shown}
        flat={setting}
        size={setting ? 272 : 188}
        photoMenu={photoMenu}
        removal={{
          label: result ? "删除成片" : "从角色移除",
          request: requestRemoval,
        }}
        actions={actions}
        tools={
          filters.length > 1 && (
            <Choose
              label="按标签筛选"
              options={filters}
              value={filters.includes(filter) ? filter : "全部"}
              change={set}
            />
          )
        }
        empty={result ? "尚未回填成片" : "暂无素材，可拖放图片到这里"}
        previewActions={
          result
            ? (t, close) => (
                <>
                  {openInStudio && (
                    <Action
                      active
                      on={() => {
                        close()
                        openInStudio(t.item!.id)
                      }}
                    >
                      在创作页打开
                    </Action>
                  )}
                  <Action
                    on={() => {
                      close()
                      inspect(t)
                    }}
                  >
                    {inspectLabel}
                  </Action>
                  {!isVideo(t.photo) && (
                    <Action on={() => addSettings([t], close)}>加入设定图</Action>
                  )}
                </>
              )
            : undefined
        }
      />
      {removing && (
        <ConfirmRemoval request={removing} close={() => remove(null)} />
      )}
      {library && (
        <Modal title="从参考素材导入" close={() => pick(false)}>
          <Gallery
            tiles={photoSet(source).map((photo) => ({
              id: photo.src,
              photo,
              title: caption(photo),
            }))}
            actions={(v) => (
              <Action
                active
                on={() =>
                  add(
                    v.map((t) => t.photo),
                    () => pick(false)
                  )
                }
              >
                加入角色
              </Action>
            )}
          />
        </Modal>
      )}
      {composer && (
        <SheetComposer
          open={true}
          characterName={c.name}
          initialPhotos={composer.photos}
          onClose={() => setComposer(null)}
          onSave={(photo, asBaseline) => {
            const withSheet: Item = {
              ...c,
              photos: [...c.photos, photo],
            }
            const finalItem = asBaseline
              ? setBaselineRef(withSheet, photo.src)
              : withSheet
            persist([finalItem], () => {
              composer.clear()
              setComposer(null)
              tell("已保存无损实拍拼版到设定图")
            })
          }}
        />
      )}
    </div>
  )
}

export function TagEditor({
  rows,
  suggestions,
  close,
  save,
}: {
  rows: string[][]
  suggestions: string[]
  close: () => void
  save: (add: string[], del: Set<string>) => void
}) {
  const [input, setInput] = useState("")
  const [changes, setChanges] = useState(new Map<string, boolean>())
  const counts = new Map<string, number>()
  for (const row of rows)
    for (const name of row) counts.set(name, (counts.get(name) || 0) + 1)
  function toggle(name: string, include: boolean) {
    const next = new Map(changes)
    if (include ? counts.get(name) === rows.length : !counts.has(name))
      next.delete(name)
    else next.set(name, include)
    setChanges(next)
  }
  const pending = split(input)
  const names = unique([...counts.keys(), ...suggestions])
  return (
    <form
      className="mt-2 grid gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        const add = [...pending],
          del = new Set<string>()
        changes.forEach((include, name) =>
          include ? add.push(name) : del.add(name)
        )
        if (add.length || del.size) save(add, del)
      }}
    >
      <Tools>
        <Input
          autoFocus
          className="min-w-32 flex-1"
          aria-label="新标签"
          placeholder="输入标签，用逗号分隔，回车应用"
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <Button
          type="submit"
          size="sm"
          disabled={!pending.length && !changes.size}
        >
          应用到 {rows.length} 项
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={close}>
          取消
        </Button>
      </Tools>
      <div className="flex max-h-32 flex-wrap gap-1 overflow-auto">
        {names.map((name) => {
          const count = counts.get(name) || 0
          const mixed = !changes.has(name) && count > 0 && count < rows.length
          const active = changes.get(name) ?? count === rows.length
          return (
            <span key={name} className="inline-flex max-w-full">
              <Button
                type="button"
                size="sm"
                aria-pressed={mixed ? "mixed" : active}
                variant={active || mixed ? "secondary" : "outline"}
                title={(active ? "移除" : "添加") + "标签 " + name}
                onClick={() => toggle(name, !active)}
              >
                {active ? "✓" : mixed ? count + "/" + rows.length : "+"}{" "}
                <span className="truncate">{name}</span>
              </Button>
              {mixed && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={"全部移除标签 " + name}
                  onClick={() => toggle(name, false)}
                >
                  ×
                </Button>
              )}
            </span>
          )
        })}
      </div>
    </form>
  )
}
