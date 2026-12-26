import { useRef, useState } from "react"
import { Input } from "@/ui/input"
import { Textarea } from "@/ui/textarea"
import { Choose, Field } from "./controls"
import { Action, Modal, Tools } from "./gallery"
import { inputPhotos, keyOf, references } from "./reference-model"
import { blank, type Fields, type Item, type Photo } from "./model"
import { importFiles, normalize, setFields, similar, split, unique } from "./prompt-tools"
import { Diff, PromptPicture, Select, linked, people, version, type W } from "./prompts-shared"

type Panel = W & { list: Item[]; close: () => void }
export function Duplicates({
  list,
  close,
  merge,
}: {
  list: Item[]
  close: () => void
  merge: (v: Item[]) => void
}) {
  const pairs = list.flatMap((a, i) =>
    list.slice(i + 1).flatMap((b) => {
      const x = a.fields.prompt,
        y = b.fields.prompt
      const score = similar(x, y)
      return score >= 0.72
        ? [
            {
              a,
              b,
              label:
                x === y
                  ? "正向词相同"
                  : normalize(x) === normalize(y)
                    ? "格式差异"
                    : "词汇相似 " + Math.round(score * 100) + "%",
            },
          ]
        : []
    })
  )
  return (
    <Modal title="重复与相似内容" close={close}>
      {!pairs.length && "未找到相似内容"}
      {pairs.map(({ a, b, label }) => (
        <section className="ig-card" key={a.id + b.id}>
          <Tools>
            <b>
              {a.name} / {b.name}
            </b>
            {label}
            <Action on={() => merge([a, b])}>对比合并</Action>
          </Tools>
          <Diff a={a.fields.prompt} b={b.fields.prompt} />
          {a.fields.negative !== b.fields.negative && <p>负面词不同</p>}
        </section>
      ))}
    </Modal>
  )
}
export function Merge({ list, close, items, persist, visit }: Panel) {
  const [id, set] = useState(list[0].id)
  const p = list.find((i) => i.id === id)!,
    others = list.filter((i) => i !== p)
  return (
    <Modal title="合并提示词" close={close}>
      <Field title="保留为主记录">
        <Select
          label="主记录"
          items={list}
          value={id}
          set={(v) => v && set(v)}
          empty="选择主记录"
        />
      </Field>
      <p>
        其他条目归档，保留其原始版本和来源。汇集标签、图片、角色固定关系及历史，主记录的模板与参数保持不变。
      </p>
      {others.map((i) => (
        <section key={i.id} className="ig-card">
          <b>{i.name}</b>
          <Diff a={p.fields.prompt} b={i.fields.prompt} />
          <Diff a={p.fields.negative || ""} b={i.fields.negative || ""} />
        </section>
      ))}
      <Action
        active
        on={() => {
          const main = setFields(p, {
            tags: unique(list.flatMap((i) => split(i.fields.tags))).join("，"),
            merged: unique([
              ...others.map((i) => i.id),
              ...list.flatMap((i) => split(i.fields.merged)),
            ])
              .filter((v) => v !== id)
              .join(","),
          })
          main.photos = [
            ...p.photos,
            ...others.flatMap((i) =>
              i.photos.map((v) =>
                v.group ? { ...v, group: i.name + " · " + v.group } : v
              )
            ),
          ]
          const chars = people(items)
            .filter((c) => others.some((i) => c.fields["prompt." + i.id]))
            .map((c) => setFields(c, { ["prompt." + id]: "1" }))
          persist(
            [
              main,
              ...others.map((i) => ({ ...i, shelf: "archive" as const })),
              ...chars,
            ],
            () => {
              close()
              visit(id)
            }
          )
        }}
      >
        确认合并并归档
      </Action>
    </Modal>
  )
}
export function Bulk({ list, items, persist, close }: Panel) {
  const [f, set] = useState<Fields>({})
  const changes = list.map((i) => {
    const patch: Fields = {}
    if (f.folder) patch.folder = f.folder
    if (f.model) patch.model = f.model
    if (f.tags || f.remove)
      patch.tags = unique([...split(i.fields.tags), ...split(f.tags)])
        .filter((k) => !split(f.remove).includes(k))
        .join("，")
    if (f.find)
      patch.prompt = (i.fields.prompt || "").split(f.find).join(f.replace || "")
    const next = setFields(i, patch)
    const ref = items.find((v) => v.id === f.ref)
    if (ref) {
      next.fields.refGroup = i.fields.refGroup || "通用"
      next.photos = [
        ...i.photos,
        ...inputPhotos(ref)
          .filter(
            (v) =>
              !i.photos.some(
                (x) => x.group === next.fields.refGroup && keyOf(x) === keyOf(v)
              )
          )
          .map((v) => ({ ...v, group: next.fields.refGroup })),
      ]
    }
    return next
  })
  const c = people(items).find((i) => i.id === f.character)
  return (
    <Modal title={"批量编辑 · " + list.length + " 条"} close={close}>
      <div className="grid gap-3 sm:grid-cols-2">
        {Object.entries({
          folder: "移入收藏夹",
          tags: "添加标签",
          remove: "移除标签",
          model: "适用模型",
          find: "查找原文",
          replace: "替换为",
        }).map(([k, v]) => (
          <Field key={k} title={v}>
            <Input
              value={f[k] || ""}
              onChange={(e) => set({ ...f, [k]: e.target.value })}
            />
          </Field>
        ))}
        <Select
          label="固定到角色"
          items={people(items)}
          value={f.character || ""}
          set={(v) => set({ ...f, character: v })}
          empty="固定到角色"
        />
        <Select
          label="追加到默认参考组合"
          items={references(items)}
          value={f.ref || ""}
          set={(v) => set({ ...f, ref: v })}
          empty="追加到默认参考组合"
        />
      </div>
      {f.find &&
        changes.map((i, n) => (
          <div key={i.id}>
            <b>{i.name}</b>
            <Diff a={list[n].fields.prompt} b={i.fields.prompt} />
          </div>
        ))}
      <Action
        active
        disabled={!Object.values(f).some(Boolean)}
        on={() =>
          persist(
            [
              ...changes,
              ...(c
                ? [
                    setFields(
                      c,
                      Object.fromEntries(
                        list.map((i) => ["prompt." + i.id, "1"])
                      )
                    ),
                  ]
                : []),
            ],
            close
          )
        }
      >
        应用修改
      </Action>
    </Modal>
  )
}
export function ImportPanel({
  items,
  persist,
  close,
  problem,
  busy,
}: W & { close: () => void }) {
  const [list, set] = useState<Item[]>([]),
    [message, tell] = useState(""),
    [skip, exclude] = useState<number[]>([])
  const input = useRef<HTMLInputElement>(null),
    folder = useRef<HTMLInputElement>(null)
  const urls = useRef<string[]>([])
  function release() {
    urls.current.forEach((url) => URL.revokeObjectURL(url))
    urls.current = []
  }
  async function load(files: FileList | null) {
    if (!files?.length) return
    const data = Array.from(files)
    if (data.reduce((n, f) => n + f.size, 0) > 63 * 1024 * 1024)
      return tell("文件超过 63 MB，请分批导入")
    tell("正在读取文件…")
    release()
    set([])
    try {
      const rows = await importFiles(data, (f) => {
        const url = URL.createObjectURL(f)
        urls.current.push(url)
        return url
      })
      const seen = new Set(
        items.filter((i) => i.kind === "prompt" && !i.shelf).map(key)
      )
      const dropped: number[] = []
      rows.forEach((p, n) => {
        if (p.fields.prompt && seen.has(key(p))) dropped.push(n)
        seen.add(key(p))
      })
      exclude(dropped)
      set(rows)
      tell(
        rows.length
          ? "已默认跳过 " + dropped.length + " 条正负词重复项，可手动勾选"
          : "没有可导入的内容"
      )
    } catch (e) {
      tell(e instanceof Error ? e.message : "导入失败")
    }
  }
  function key(p: Item) {
    return normalize(p.fields.prompt) + "|" + normalize(p.fields.negative)
  }
  const selected = list.filter((_, i) => !skip.includes(i))
  return (
    <Modal
      title="批量导入与去重"
      close={() => {
        if (!busy) {
          release()
          close()
        }
      }}
    >
      <p>
        支持 TXT、Markdown、CSV、JSON、XLSX 首张表、同名图片及 PNG parameters
        文本。表格使用「名称、提示词、负面提示词、标签、来源、模型」。
      </p>
      <input
        hidden
        type="file"
        multiple
        ref={input}
        onChange={(e) => {
          void load(e.target.files)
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
          void load(e.target.files)
          e.target.value = ""
        }}
      />
      <Tools>
        <Action on={() => input.current?.click()}>选择文件</Action>
        <Action on={() => folder.current?.click()}>选择文件夹</Action>
        {message}
        {selected.some((x) => x.photos.length > 500) &&
          "单条超过 500 张图片，请拆分后导入"}
      </Tools>
      {list.map((p, i) => (
        <section className="ig-card" key={i}>
          <Tools>
            <input
              type="checkbox"
              checked={!skip.includes(i)}
              onChange={() =>
                exclude(
                  skip.includes(i) ? skip.filter((n) => n !== i) : [...skip, i]
                )
              }
            />
            <Input
              className="flex-1"
              value={p.name}
              onChange={(e) =>
                set(
                  list.map((x, n) =>
                    i === n ? { ...x, name: e.target.value } : x
                  )
                )
              }
            />
            {p.photos.length} 张示例
          </Tools>
          <Textarea
            value={p.fields.prompt}
            onChange={(e) =>
              set(
                list.map((x, n) =>
                  i === n ? setFields(x, { prompt: e.target.value }) : x
                )
              )
            }
          />
        </section>
      ))}
      {problem}
      <Action
        disabled={
          busy ||
          !selected.length ||
          selected.some((x) => x.photos.length > 500)
        }
        active
        on={() =>
          persist(selected, () => {
            release()
            close()
          })
        }
      >
        导入 {selected.length} 条{" "}
        {selected.length > 200 ? "（每批 200 条）" : ""}
      </Action>
    </Modal>
  )
}
