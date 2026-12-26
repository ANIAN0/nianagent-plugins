import { useEditorRecovery } from "./drafts"
import { useState, useRef, useEffect } from "react"
import { Input } from "@/ui/input"
import { Textarea } from "@/ui/textarea"
import { Field, Choose, Upload, useLocalPhotos, Preview } from "./controls"
import { Action, Modal, Gallery, Tools } from "./gallery"
import { caption, type Item, type Photo } from "./model"
import { Inputs, Region } from "./reference-inputs"
import {
  group,
  kinds,
  mergePhotos,
  references,
  inputPhotos,
  isIdentity,
  keyOf,
} from "./reference-model"
import type { Workspace } from "./workspace-types"

export function ReferenceEditor({
  initial,
  items,
  persist,
  close,
  problem,
  busy,
  after,
}: {
  initial: Item
  close: () => void
  problem: string
  busy: boolean
  after: (item: Item) => void
} & Pick<Workspace, "items" | "persist">) {
  const [item, set] = useState(() =>
    initial.rev && !group(initial) && !isIdentity(initial)
      ? {
          ...initial,
          photos: initial.photos.map((p) =>
            p.role === "原图" ? { ...p, role: "待整理" } : p
          ),
        }
      : initial
  )
  useEditorRecovery(initial, item, set)
  const [region, crop] = useState(false)
  const [existing, locate] = useState<Item | null>(null)
  const [mode, pick] = useState("")
  const [msg, tell] = useState("")
  const [role, select] = useState("待整理")
  const folder = useRef<HTMLInputElement>(null)
  const combo = group(item)
  const batch =
    !combo && !item.rev && new Set(item.photos.map((p) => p.src)).size > 1
  const patch = (k: string, v: string) =>
    set({ ...item, fields: { ...item.fields, [k]: v } })
  const change = (photos: Photo[]) => set({ ...item, photos })
  useLocalPhotos(item.photos, [])
  const add = (ps: Photo[]) => {
    const fresh = mergePhotos(
      item.photos,
      ps.map((p) => ({ ...p, role: role === "待整理" ? p.role : role }))
    )
    tell(fresh.length < ps.length + item.photos.length ? "已跳过重复用途" : "")
    set({
      ...item,
      name:
        item.name ||
        (!combo ? ps[0]?.detail.replace(/\.[^.]+$/, "") || "" : ""),
      photos: fresh,
    })
  }
  const addFiles = (files: File[]) => {
    const ok = files.filter((f) => /^image\/(jpeg|png|webp)$/.test(f.type))
    if (!ok.length || ok.reduce((n, f) => n + f.size, 0) > 63 * 1024 * 1024)
      return tell("请选择总计 63 MB 以内的 JPEG、PNG 或 WebP 图片")
    add(
      ok.map((f) => ({
        src: URL.createObjectURL(f),
        role,
        detail: f.name,
        origin: "",
      }))
    )
  }
  const paste = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = document
    const listen = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files || [])
      if (files.length) {
        e.preventDefault()
        addFiles(files)
      }
    }
    el.addEventListener("paste", listen)
    return () => el.removeEventListener("paste", listen)
  })
  const [preview, show] = useState<Photo | null>(null)
  const [checking, lock] = useState(false)
  async function submit() {
    tell("")
    locate(null)
    lock(true)
    try {
      if (!item.photos.length) throw Error("请添加图片")
      if (!batch && !item.name.trim()) throw Error("请填写名称")
      if (combo && !item.photos.some((p) => !p.disabled))
        throw Error("至少启用一张图片")
      if (!combo && item.rev && new Set(item.photos.map((p) => p.src)).size > 1)
        throw Error("单张参考图仅保留一张原件，多图请创建参考组合")
      const incoming = new Map<string, Photo[]>()
      const checksums = new Map<string, string>()
      for (const p of item.photos) {
        let id = p.src
        if (!combo && id.startsWith("blob:")) {
          if (!checksums.has(id)) {
            const bytes = await (await fetch(id)).arrayBuffer()
            checksums.set(
              id,
              Array.from(
                new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
                (b) => b.toString(16).padStart(2, "0")
              ).join("")
            )
          }
          id = checksums.get(id)!
        }
        const key = combo ? "set" : id
        const list = incoming.get(key) || []
        if (
          !list.some(
            (v) => keyOf({ ...v, src: id }) === keyOf({ ...p, src: id })
          )
        )
          list.push(p)
        else if (!batch) throw Error("重复用途，请调整用途或裁剪区域")
        incoming.set(key, list)
      }
      const next: Item[] = []
      for (const [src, photos] of incoming) {
        if (!combo && !item.rev) {
          const found = items.find(
            (r) =>
              r.kind === "reference" &&
              !group(r) &&
              r.photos.some((p) => p.src === src)
          )
          if (found) {
            if (incoming.size === 1 && references(items).includes(found))
              locate(found)
            continue
          }
        }
        const fields = {
          ...item.fields,
          referenceType: combo
            ? "set"
            : isIdentity(initial) && photos.every((p) => p.role === "原图")
              ? ""
              : "single",
        }
        next.push({
          ...item,
          id: item.id || crypto.randomUUID(),
          fields,
          name: batch
            ? photos[0].detail.replace(/\.[^.]+$/, "")
            : item.name.trim(),
          photos,
        })
      }
      if (!next.length) throw Error("所选图片都已存在，请在原参考图中添加用途")
      if (next.length > 200) throw Error("每批最多 200 张图片，请分批导入")
      persist(next, () => {
        close()
        if (next.length === 1) after(next[0])
      })
    } catch (e) {
      tell(e instanceof Error ? e.message : "导入失败")
    } finally {
      lock(false)
    }
  }
  const sources =
    mode === "参考库"
      ? references(items).filter((r) => !group(r) && r.id !== item.id)
      : items.filter(
          (i) =>
            i.kind === (mode === "角色原图" ? "character" : "run") && !i.shelf
        )
  const tiles = sources.flatMap((i) =>
    (i.kind === "run"
      ? i.outputs
      : i.kind === "reference"
        ? inputPhotos(i)
        : i.photos.filter((p) => !p.removed)
    ).map((p, j) => ({
      id: i.id + j,
      photo: {
        ...p,
        origin: i.id,
        role: i.kind === "reference" ? p.role : role,
      },
      title: i.name,
      info: caption(p),
      search: i.fields.tags,
    }))
  )
  return (
    <Modal
      title={(item.rev ? "编辑" : "新建") + (combo ? "参考组合" : "参考素材")}
      close={() => {
        if (!busy) close()
      }}
    >
      <div
        className="ir-editor"
        ref={paste}
        tabIndex={-1}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          if (e.dataTransfer.files.length)
            addFiles(Array.from(e.dataTransfer.files))
        }}
      >
        <div className="ir-fields">
          <Field title={batch ? "按文件名分别建档" : "名称"}>
            <Input
              aria-label="参考名称"
              disabled={batch}
              value={
                batch
                  ? new Set(item.photos.map((p) => p.src)).size + " 张图片"
                  : item.name
              }
              placeholder="为参考素材命名"
              onChange={(e) => set({ ...item, name: e.target.value })}
            />
          </Field>
          <Field title="收藏夹">
            <Input
              placeholder="例如 穿搭/夏日，多个用逗号分隔"
              value={item.fields.folders || ""}
              onChange={(e) => patch("folders", e.target.value)}
            />
          </Field>
          <Field title="标签">
            <Input
              placeholder="多个标签用逗号分隔"
              value={item.fields.tags || ""}
              onChange={(e) => patch("tags", e.target.value)}
            />
          </Field>
          <Field title="来源链接或作者">
            <Input
              value={item.fields.source || ""}
              onChange={(e) => patch("source", e.target.value)}
            />
          </Field>
        </div>
        <Field title="创作描述">
          <Textarea
            value={item.note}
            rows={2}
            onChange={(e) => set({ ...item, note: e.target.value })}
          />
        </Field>
        {(combo || !item.rev) && (
          <Tools>
            <Choose
              label="导入用途"
              options={kinds}
              value={role}
              change={(v) => {
                select(v)
                if (!combo) change(item.photos.map((p) => ({ ...p, role: v })))
              }}
            />
            <Upload role={role} add={add}>
              上传图片
            </Upload>
            <input
              hidden
              type="file"
              multiple
              {...{ webkitdirectory: "" }}
              ref={folder}
              onChange={(e) => {
                addFiles(Array.from(e.target.files || []))
                e.target.value = ""
              }}
            />
            <Action on={() => folder.current?.click()}>文件夹</Action>
            {(combo
              ? ["参考库", "角色原图", "历史成片"]
              : ["角色原图", "历史成片"]
            ).map((n) => (
              <Action key={n} on={() => pick(n)}>
                {n}
              </Action>
            ))}
          </Tools>
        )}
        {!item.photos.length && (
          <div className="ir-drop">拖入或粘贴图片，亦可从统一媒体库选择</div>
        )}
        {item.photos.length > 0 && !combo && !batch && (
          <Tools>
            <Action
              on={() =>
                change([
                  ...item.photos,
                  {
                    ...item.photos[0],
                    crop: "",
                    region: "",
                    role:
                      kinds.find(
                        (k) =>
                          k !== "待整理" &&
                          !item.photos.some((p) => p.role === k)
                      ) || "其他",
                    memo: "",
                    variable: "",
                  },
                ])
              }
            >
              ＋ 添加用途
            </Action>
            <Action on={() => crop(true)}>＋ 新建局部</Action>
            {region && (
              <Region
                p={{ ...item.photos[0], region: "", crop: "" }}
                save={(v) => {
                  change([...item.photos, v])
                  crop(false)
                }}
                close={() => crop(false)}
              />
            )}
          </Tools>
        )}
        <Inputs photos={item.photos} change={change} view={show} />
        <div className="ir-save">
          <span role="alert" className="mr-auto text-destructive">
            {msg || problem}
          </span>
          {existing && (
            <Action
              on={() => {
                close()
                after(existing)
              }}
            >
              打开已有参考
            </Action>
          )}
          <Action on={close} disabled={busy}>
            取消
          </Action>
          <Action active disabled={busy || checking} on={() => void submit()}>
            {busy || checking ? "正在保存…" : batch ? "批量保存" : "保存"}
          </Action>
        </div>
      </div>
      {mode && (
        <Modal title={"从" + mode + "选择"} close={() => pick("")}>
          <Gallery
            tiles={tiles}
            actions={(v) => (
              <Action
                active
                on={() => {
                  add(v.map((t) => t.photo))
                  pick("")
                }}
              >
                添加所选
              </Action>
            )}
          />
        </Modal>
      )}
      {preview && <Preview photo={preview} close={() => show(null)} />}
    </Modal>
  )
}
