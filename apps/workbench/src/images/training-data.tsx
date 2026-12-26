import { useState, useRef, useEffect } from "react"
import { type Photo, type Item, type Fields, available } from "./model"
import { Tools, Action, Gallery, Modal } from "./gallery"
import { Field, Choose, Picture, Text } from "./controls"
import { FieldsGrid } from "./model-fields"
import { MediaPicker } from "./media-picker"
import { Region } from "./reference-inputs"
import { operation } from "./client"
import { quality, split, splits, unique, trainList } from "./training"
import { readDataset } from "./training-files"

export function FileButton({
  title,
  run,
  folder = false,
  accept = "",
}: {
  title: string
  run: (files: File[]) => void
  folder?: boolean
  accept?: string
}) {
  const ref = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={ref}
        hidden
        type="file"
        accept={accept}
        multiple
        {...(folder ? { webkitdirectory: "" } : {})}
        onChange={(e) => {
          const files = Array.from(e.target.files || [])
          e.target.value = ""
          if (files.length) run(files)
        }}
      />
      <Action on={() => ref.current?.click()}>{title}</Action>
    </>
  )
}
export function Dataset({
  item,
  all,
  set,
}: {
  item: Item
  all: Item[]
  set: (i: Item) => void
}) {
  const { photos, fields: f } = item
  const [undo, remember] = useState<Photo[][]>([]),
    [filter, select] = useState("全部"),
    [where, source] = useState(""),
    [note, tell] = useState(""),
    [pos, at] = useState(-1),
    [batch, edit] = useState<number[]>([]),
    [params, patch] = useState<Fields>({}),
    [crop, area] = useState(false)
  const [checks, report] = useState<Record<string, string>>({})
  const urls = useRef(new Set<string>())
  useEffect(() => {
    const current = urls.current
    return () => current.forEach((src) => URL.revokeObjectURL(src))
  }, [])
  const update = (next: Photo[]) => {
    remember([...undo.slice(-19), photos])
    set({ ...item, photos: next })
  }
  const add = (list: Photo[]) => {
    if (list.some((p) => p.mediaType === "video")) return tell("图片训练数据集不能包含视频")
    const seen = new Set(photos.map((p) => p.src + (p.crop || "")))
    const added = list.filter((p) => {
      const key = p.src + (p.crop || "")
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    update([...photos, ...added])
    select("全部")
    source("")
    tell(
      "加入 " +
        added.length +
        " 张，跳过 " +
        (list.length - added.length) +
        " 张重复图"
    )
  }
  async function upload(files: File[]) {
    try {
      const { photos, unmatched } = await readDataset(files)
      photos.forEach((p) => urls.current.add(p.src))
      add(photos)
      if (unmatched)
        tell(
          "加入 " + photos.length + " 张，另有 " + unmatched + " 个 TXT 未匹配"
        )
    } catch (e) {
      tell(String(e))
    }
  }
  async function inspect() {
    tell("正在核对媒体原件…")
    try {
      const keys = unique(photos.map((p) => p.src)).filter(
        (k) => !k.startsWith("blob:")
      )
      const result: Record<string, string> = {}
      for (let i = 0; i < keys.length; i += 100) {
        const rows = await operation<
          { id: string; status: string; width: number; height: number }[]
        >("resolveAssets", { ids: keys.slice(i, i + 100) })
        for (const v of rows)
          result[v.id] = ["available", "moved"].includes(v.status)
            ? v.width
              ? v.width + "×" + v.height
              : "可用"
            : "原件异常"
      }
      report(result)
      tell(
        "已核对 " +
          keys.length +
          " 张，异常 " +
          Object.values(result).filter((x) => x === "原件异常").length +
          " 张。新上传图片请保存后核对"
      )
    } catch (e) {
      tell(String(e))
    }
  }
  const problems = quality(photos, f.trigger),
    p = photos[pos]
  const tags = photos.map((p, k) =>
    unique([
      split(p),
      p.role,
      p.angle || "",
      p.look || "",
      checks[p.src],
      ...problems[k],
      p.caption
        ? p.caption.length < 50
          ? "短标注"
          : p.caption.length <= 160
            ? "中等标注"
            : "长标注"
        : "",
      p.repeat && Number(p.repeat) > 1 ? "重复 × " + p.repeat : "",
      p.pose || "",
      p.crop ? "已裁剪" : "",
      p.mirror ? "已镜像" : "",
      all.find((x) => !x.shelf && x.id === p.origin && x.kind === "character")
        ?.name || "",
    ])
  )
  const groups = unique(tags.flat()).sort(
    (a, b) =>
      tags.filter((t) => t.includes(b)).length -
      tags.filter((t) => t.includes(a)).length
  )
  const availableSources = unique([
    ...all
      .filter(
        (x) => !x.shelf && ["character", "reference", "run"].includes(x.kind)
      )
      .map(
        (i) =>
          ({ character: "角色", reference: "参考图", run: "成片" } as Fields)[
            i.kind
          ]
      ),
    ...trainList(all, "数据集")
      .filter(
        (i) => i.id !== item.id && !i.fields.version && !i.fields.archived
      )
      .map((i) => i.name),
  ])
  const tiles = photos
    .map((photo, k) => ({
      photo,
      id: String(k),
      k,
      title: photo.detail || "素材 " + (k + 1),
      info: [
        photo.caption,
        checks[photo.src],
        photo.mirror && "镜像",
        photo.repeat && "×" + photo.repeat,
      ]
        .filter(Boolean)
        .join(" · "),
      badge: problems[k][0] || split(photo),
      search: tags[k].join(" "),
    }))
    .filter((t) => !groups.includes(filter) || tags[t.k].includes(filter))
  const change = (next: Photo) =>
    update(photos.map((x, k) => (k === pos ? next : x)))
  const choices = all.filter(
    (i) =>
      (!i.shelf &&
        i.kind ===
          ({ 角色: "character", 参考图: "reference", 成片: "run" } as Fields)[
            where
          ]) ||
      (i.kind === "training" &&
        i.fields.type === "数据集" &&
        !i.fields.version &&
        i.name === where &&
        i.id !== item.id)
  )
  const targets = batch.length ? batch : [pos]
  const replace = (p: Photo, k: number) => {
    let caption = p.caption || ""
    if (params.find)
      caption = caption.replaceAll(params.find, params.replace || "")
    if (params.template)
      caption = params.template.replace(
        /{{(.*?)}}/g,
        (_, v) =>
          (
            {
              原标注: caption,
              触发词: f.trigger,
              角度: p.angle,
              服装: p.look,
              类型: p.role,
              序号: String(k + 1),
            } as Fields
          )[v] || ""
      )
    return {
      ...p,
      caption: [params.prefix, caption, params.suffix]
        .filter(Boolean)
        .join(", "),
      split: params.split || split(p),
      repeat: params.repeat || p.repeat || "1",
      mirror: params.flip
        ? params.flip === "镜像"
          ? "1"
          : ""
        : p.mirror || "",
      resize: params.resize === "0" ? "" : params.resize || p.resize || "",
      angle: params.angle || p.angle || "",
      look: params.look || p.look || "",
      role: params.role || p.role,
    }
  }
  const one = (k: string, label: string, options: string[]) => (
    <Field title={label}>
      <Choose
        label={label}
        value={params[k] || ""}
        options={["", ...options]}
        change={(v) => patch({ ...params, [k]: v })}
      />
    </Field>
  )
  return (
    <section
      className="ig-wrap"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        void upload([...e.dataTransfer.files])
      }}
      onPaste={(e) => {
        if (e.clipboardData.files.length)
          void upload([...e.clipboardData.files])
      }}
    >
      <Tools>
        <strong>{photos.length} 张素材</strong>
        <span className="ig-sub">
          每轮{" "}
          {photos
            .filter((p) => split(p) === "训练")
            .reduce((a, p) => a + (Number(p.repeat || 1) || 0), 0)}{" "}
          样本
        </span>
        <MediaPicker role="素材" add={add} />
        <Action on={() => source(availableSources[0] || "角色")}>
          从工作台选取
        </Action>
        <FileButton title="图片 / TXT / ZIP" run={upload} />
        <FileButton title="导入文件夹" folder run={upload} />
        <Action on={inspect}>核对原件</Action>
        <Action
          disabled={!undo.length}
          on={() => {
            set({ ...item, photos: undo.at(-1)! })
            remember(undo.slice(0, -1))
          }}
        >
          撤销
        </Action>
      </Tools>
      {note && <p role="status">{note}</p>}
      <Tools>
        {["全部", ...groups.slice(0, 12)].map((t) => (
          <Action key={t} active={t === filter} on={() => select(t)}>
            {t} ·{" "}
            {t === "全部"
              ? photos.length
              : tags.filter((a) => a.includes(t)).length}
          </Action>
        ))}
        {groups.length > 12 && (
          <Choose
            label="素材分布"
            value={filter}
            options={["全部", ...groups]}
            change={select}
          />
        )}
      </Tools>
      <Gallery
        size={152}
        tiles={tiles}
        key={photos.length}
        open={(t) => at(t.k)}
        actions={(v, clear) => (
          <>
            <Action
              active
              on={() => {
                patch({})
                edit(v.map((t) => t.k))
                clear()
              }}
            >
              批量标注
            </Action>
            {splits.map((s) => (
              <Action
                key={s}
                on={() => {
                  update(
                    photos.map((p, k) =>
                      v.some((t) => t.k === k) ? { ...p, split: s } : p
                    )
                  )
                  clear()
                }}
              >
                {s}
              </Action>
            ))}
            <Action
              on={() => {
                update(photos.filter((_, k) => !v.some((t) => t.k === k)))
                clear()
              }}
            >
              移出数据集
            </Action>
          </>
        )}
      />
      {where && (
        <Modal title="选择训练素材" close={() => source("")}>
          <Tools>
            {availableSources.map((t) => (
              <Action key={t} active={where === t} on={() => source(t)}>
                {t}
              </Action>
            ))}
          </Tools>
          <Gallery
            key={where}
            size={140}
            tiles={choices.flatMap((i) =>
              (i.kind === "run" ? i.outputs : i.photos)
                .filter(available)
                .map((p, k) => ({
                  id: i.id + k,
                  title: i.name,
                  photo: { ...p, origin: i.id },
                  info: p.detail,
                }))
            )}
            actions={(v) => (
              <Action active on={() => add(v.map((t) => t.photo))}>
                加入 {v.length} 张
              </Action>
            )}
          />
        </Modal>
      )}
      {p && (
        <Modal
          title={p.detail + " · " + (pos + 1) + " / " + photos.length}
          close={() => at(-1)}
        >
          <div className="it-split">
            <div className="h-80 overflow-hidden rounded-lg bg-muted">
              <Picture full photo={p} className="object-contain" />
            </div>
            <div className="ig-wrap">
              <Text
                title="独立标注"
                k="caption"
                f={{ caption: p.caption || "" }}
                set={(v) => change({ ...p, ...v })}
                long
              />
              <FieldsGrid
                names={{
                  angle: "角度",
                  look: "服装",
                  repeat: "重复次数",
                  resize: "长边上限 px",
                }}
                f={{
                  angle: p.angle || "",
                  look: p.look || "",
                  repeat: p.repeat || "1",
                  resize: p.resize || "",
                }}
                set={(v) => change({ ...p, ...v })}
              />
              <Tools>
                <Choose
                  label="分组"
                  value={split(p)}
                  change={(split) => change({ ...p, split })}
                  options={splits}
                />
                <Action on={() => area(true)}>裁剪</Action>
                {p.crop && (
                  <Action on={() => change({ ...p, crop: "" })}>还原</Action>
                )}
                <Action
                  active={!!p.mirror}
                  on={() => change({ ...p, mirror: p.mirror ? "" : "1" })}
                >
                  镜像
                </Action>
              </Tools>
              <Tools>
                <Action disabled={!pos} on={() => at(pos - 1)}>
                  上一张
                </Action>
                <Action
                  disabled={!pos}
                  on={() =>
                    change({ ...p, caption: photos[pos - 1]?.caption || "" })
                  }
                >
                  沿用上一张
                </Action>
                <Action
                  disabled={pos >= photos.length - 1}
                  on={() => at(pos + 1)}
                >
                  下一张
                </Action>
                <Action active on={() => at(-1)}>
                  完成
                </Action>
              </Tools>
            </div>
          </div>
        </Modal>
      )}
      {!!batch.length && (
        <Modal
          title={"批量标注 · " + batch.length + " 张"}
          close={() => edit([])}
        >
          <div className="ir-fields">
            {one("split", "分组", splits)}
            {one("flip", "水平翻转", ["镜像", "还原"])}
          </div>
          <FieldsGrid
            names={{
              prefix: "添加前缀",
              suffix: "添加后缀",
              find: "查找",
              replace: "替换为空即移除",
              role: "素材类型",
              angle: "角度",
              look: "服装",
              repeat: "重复次数",
              resize: "长边上限，0 还原",
            }}
            f={params}
            set={patch}
          />
          <Text
            f={params}
            set={patch}
            title="标注模板"
            k="template"
            placeholder="{{触发词}}, {{类型}}, {{角度}}, {{服装}}, {{原标注}}"
          />
          {batch.slice(0, 3).map((k) => (
            <p key={k}>
              {photos[k].detail} · {replace(photos[k], k).caption}
            </p>
          ))}
          <Tools>
            <Action on={() => area(true)}>统一裁剪</Action>
            <Action
              active
              on={() => {
                update(
                  photos.map((p, k) => (batch.includes(k) ? replace(p, k) : p))
                )
                edit([])
              }}
            >
              应用到所选
            </Action>
          </Tools>
        </Modal>
      )}
      {crop && (
        <Region
          p={photos[targets[0]]}
          close={() => area(false)}
          save={(v) => {
            update(
              photos.map((p, k) =>
                targets.includes(k)
                  ? { ...p, crop: v.crop, region: v.region }
                  : p
              )
            )
            area(false)
          }}
        />
      )}
    </section>
  )
}
