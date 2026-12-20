import { useEditorRecovery } from "./drafts"
import { references, inputPhotos, keyOf } from "./reference-model"
import { useState, useRef } from "react"
import { ArrowLeft, Camera, Star, Copy, Plus, FileText } from "lucide-react"
import { Input } from "@/ui/input"
import { Textarea } from "@/ui/textarea"
import { Button } from "@/ui/button"
import { Field, Choose, Picture, Upload, useLocalPhotos } from "./controls"
import { Action, Tools, Gallery, Modal, EditFields } from "./gallery"
import type { Workspace } from "./characters"
import {
  blank,
  caption,
  renderPrompt,
  promptVersion,
  variableNames,
  readParts,
  matchesPrompt,
  roles,
  relatedTo,
  versionFields,
  type Item,
  type Fields,
  type Photo,
} from "./model"
import {
  unique,
  split,
  setFields,
  makeDraft,
  makeRun,
  actualModel,
  normalize,
  similar,
  versionAt,
  exportPrompts,
  importFiles,
} from "./prompt-tools"
import { apply } from "./studio"

type W = Workspace & {
  visit: (id: string) => void
  id: string
  problem: string
  busy: boolean
}
type Detail = W & { p: Item; runs: Item[] }
const linked = (items: Item[], p: Item) =>
  items.filter((i) => i.kind === "run" && !i.shelf && matchesPrompt(i, p))
const formal = (runs: Item[]) => runs.filter((r) => !r.shelf)
const results = (runs: Item[]) => formal(runs).flatMap((r) => r.outputs)
const sourcePhotos = (p: Item) =>
  p.photos.filter((x) => !x.group && x.role === "示例")
const refs = (p: Item) => p.photos.filter((x) => x.group)
const models = (items: Item[]) =>
  items.filter((i) => i.kind === "preset" && !i.shelf)
const people = (items: Item[]) =>
  items.filter((i) => i.kind === "character" && !i.shelf)
const version = (p: Item) => "v" + promptVersion(p)
const verified = (p: Item, r: Item) =>
  !!p.fields["verified." + version(p) + "." + r.id] &&
  r.fields.promptId === p.id &&
  r.fields.promptRev === String(promptVersion(p))
function state(p: Item, rs: Item[]) {
  if (!p.fields.prompt) return "待整理"
  if (formal(rs).some((r) => verified(p, r))) return "已验证"
  if (
    formal(rs).some(
      (r) =>
        r.outputs.length &&
        r.fields.promptRev === String(promptVersion(p)) &&
        r.fields.promptId === p.id
    )
  )
    return "已测试"
  return "待测试"
}
const cover = (p: Item, r: Item[]) =>
  [...sourcePhotos(p), ...refs(p), ...results(r)].find(
    (x) => x.src === p.fields.cover
  ) ||
  results(r)[0] ||
  sourcePhotos(p)[0]
const modelName = (i: Item) => actualModel(i.fields)
function Nav({
  names,
  value,
  set,
}: {
  names: string[]
  value: string
  set: (v: string) => void
}) {
  return (
    <div className="ig-tabs">
      {names.map((n) => (
        <button key={n} aria-pressed={value === n} onClick={() => set(n)}>
          {n}
        </button>
      ))}
    </div>
  )
}
function Select({
  label,
  value,
  items,
  set,
  empty,
}: {
  label: string
  value: string
  items: Item[]
  set: (s: string) => void
  empty: string
}) {
  return (
    <select
      className="h-8 max-w-full truncate rounded-lg border bg-card px-2"
      aria-label={label}
      value={value}
      onChange={(e) => set(e.target.value)}
    >
      <option value="">{empty}</option>
      {items.map((i) => (
        <option key={i.id} value={i.id}>
          {i.name}
        </option>
      ))}
    </select>
  )
}
function Favorite({ p, persist }: { p: Item; persist: Workspace["persist"] }) {
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label={p.fields.star ? "取消收藏" : "收藏提示词"}
      onClick={() =>
        persist([setFields(p, { star: p.fields.star ? "" : "1" })])
      }
    >
      <Star
        className={p.fields.star ? "text-amber-500" : ""}
        fill={p.fields.star ? "currentColor" : "none"}
      />
    </Button>
  )
}
function Clipboard({ text }: { text: string }) {
  const [label, set] = useState("复制")
  return (
    <Action
      on={async () => {
        try {
          await navigator.clipboard.writeText(text)
          set("已复制")
        } catch {
          set("请手动复制")
        }
        setTimeout(() => set("复制"), 1800)
      }}
    >
      <Copy />
      {label}
    </Action>
  )
}
function PromptPicture({ photo }: { photo?: Photo }) {
  return photo ? (
    <Picture photo={photo} className="object-cover object-top" />
  ) : (
    <FileText size={34} strokeWidth={1.4} />
  )
}
function Diff({ a, b }: { a: string; b: string }) {
  let i = 0,
    j = 0
  while (i < a.length && a[i] === b[i]) i++
  while (
    j < Math.min(a.length, b.length) - i &&
    a[a.length - j - 1] === b[b.length - j - 1]
  )
    j++
  return (
    <p className="text-xs leading-5 wrap-anywhere whitespace-pre-wrap">
      {a.slice(0, i)}
      <del className="bg-red-400/20">{a.slice(i, a.length - j)}</del>
      <ins className="bg-green-500/20">{b.slice(i, b.length - j)}</ins>
      {j ? a.slice(-j) : ""}
    </p>
  )
}
function Starters({
  p,
  items,
  start,
}: {
  p: Item
  items: Item[]
  start: W["start"]
}) {
  return (
    <Action
      disabled={!p.fields.prompt || !!p.fields.fragment}
      on={() => start(makeDraft(p, items))}
    >
      <Camera />
      创作
    </Action>
  )
}
export function Prompts(w: W) {
  const { items, persist, visit, id, open } = w
  const [tab, set] = useState("全部")
  const [folder, choose] = useState("所有收藏夹")
  const [model, select] = useState("所有模型")
  const [tags, tag] = useState<string[]>([])
  const [sort, order] = useState("成片优先")
  const [text, mode] = useState(false)
  const [batch, plan] = useState<Item[]>([])
  const [editing, edit] = useState<Item[]>([])
  const [importing, load] = useState(false)
  const [dedup, duplicates] = useState(false)
  const [merging, merge] = useState<Item[]>([])
  const all = items.filter((i) => i.kind === "prompt" && !i.shelf)
  const p = all.find((i) => i.id === id)
  if (p) return <Details key={p.id} {...w} p={p} runs={linked(items, p)} />
  const rows = all.map((item) => {
    const r = linked(items, item),
      out = results(r),
      photo = cover(item, r),
      f = item.fields,
      kind = state(item, r)
    const used = Math.max(0, ...formal(r).map((i) => i.updated))
    const ms = unique([
      f.model,
      ...r.map((i) => i.fields.model),
      ...Object.keys(f)
        .filter(
          (k) => k.startsWith("adapt.") && !k.endsWith(".negative") && f[k]
        )
        .map((k) => k.slice(6)),
    ])
    const badge = f.fragment ? "片段" : kind
    const origin = photo
      ? out.some((x) => x.src === photo.src)
        ? "成片"
        : sourcePhotos(item).some((x) => x.src === photo.src)
          ? "来源示例"
          : "参考图"
      : ""
    return {
      id: item.id,
      item,
      photo: text ? undefined : photo,
      title: item.name,
      info: [
        version(item),
        out.length ? out.length + " 张成片" : f.folder,
        ms[0],
      ]
        .filter(Boolean)
        .join(" · "),
      badge: [badge, origin].filter(Boolean).join(" · "),
      used,
      ms,
      kind,
      num: out.length,
      search: [
        ...Object.values(f),
        ...ms,
        ...r.map((i) => i.fields.characterName),
        item.note,
      ].join(" "),
      content: <p className="ip-excerpt">{f.prompt || "待补充原文"}</p>,
      footer: (
        <>
          <Favorite p={item} persist={persist} />
          {f.prompt && <Clipboard text={f.prompt} />}
          {!f.fragment && <Starters {...w} p={item} />}
        </>
      ),
    }
  })
  const shown = rows
    .filter((t) => {
      const f = t.item.fields
      return (
        !t.item.shelf &&
        (tab === "片段库"
          ? !!f.fragment
          : !f.fragment &&
            (tab === "全部" ||
              tab === t.kind ||
              (tab === "收藏" && f.star) ||
              (tab === "最近使用" && t.used))) &&
        (folder === "所有收藏夹" || folder === f.folder) &&
        (model === "所有模型" || t.ms.includes(model)) &&
        tags.every((k) => split(f.tags).includes(k))
      )
    })
    .sort((a, b) =>
      tab === "最近使用"
        ? b.used - a.used
        : sort === "成片优先"
          ? b.num - a.num || b.item.updated - a.item.updated
          : sort === "名称"
            ? a.title.localeCompare(b.title)
            : b.item.updated - a.item.updated
    )
  return (
    <main className={"ig-page ip-library " + (text ? "ip-text" : "")}>
      <Tools>
        <h2 className="text-xl font-semibold">提示词库</h2>
        <span className="ig-sub">
          {all.filter((i) => !i.shelf && !i.fields.fragment).length} 条提示词
        </span>
        <div className="ml-auto" />
        <Action on={() => duplicates(true)}>查找重复</Action>
        <Action on={() => load(true)}>批量导入</Action>
        <Action on={() => open(setFields(blank("prompt"), { fragment: "1" }))}>
          <Plus />
          新建片段
        </Action>
      </Tools>
      <Nav
        names={[
          "全部",
          "收藏",
          "最近使用",
          "待整理",
          "待测试",
          "已测试",
          "已验证",
          "片段库",
        ]}
        value={tab}
        set={(v) => {
          set(v)
          choose("所有收藏夹")
          select("所有模型")
          tag([])
        }}
      />
      <Gallery
        key={JSON.stringify([tab, tags, folder, model])}
        tiles={shown}
        size={224}
        open={(v) => visit(v.id)}
        placeholder="搜索原文、名称、角色或来源"
        empty={
          tab === "片段库"
            ? all.some((i) => i.fields.fragment)
              ? "暂无匹配片段"
              : "还没有片段，可新建常用提示词片段"
            : all.some((i) => !i.fields.fragment)
              ? "暂无匹配提示词"
              : "还没有提示词，可新建或批量导入"
        }
        tools={
          <>
            <Choose
              label="收藏夹"
              options={unique([
                "所有收藏夹",
                ...all.map((i) => i.fields.folder),
              ])}
              value={folder}
              change={choose}
            />
            <Choose
              label="模型"
              options={unique(["所有模型", ...rows.flatMap((t) => t.ms)])}
              value={model}
              change={select}
            />
            <Choose
              label="添加筛选标签"
              options={unique([
                "筛选标签",
                ...all.flatMap((i) => split(i.fields.tags)),
              ])}
              value="筛选标签"
              change={(v) => tag(unique([...tags, v]))}
            />
            <Choose
              label="提示词排序"
              options={["成片优先", "最近更新", "名称"]}
              value={sort}
              change={order}
            />
            <Action active={text} on={() => mode(!text)}>
              {text ? "图片视图" : "文本视图"}
            </Action>
          </>
        }
        actions={(v, clear) => {
          const list = v.map((t) => t.item)
          return (
            <>
              <Action on={() => edit(list)}>批量编辑</Action>
              <Action
                on={() =>
                  persist(
                    list.map((i) =>
                      setFields(i, {
                        star: list.every((p) => p.fields.star) ? "" : "1",
                      })
                    ),
                    clear
                  )
                }
              >
                {list.every((p) => p.fields.star) ? "取消收藏" : "收藏"}
              </Action>
              <Action on={() => exportPrompts(list)}>导出 JSON</Action>
              {list.length > 1 && <Action on={() => merge(list)}>合并</Action>}
              <Action
                on={() =>
                  persist(
                    list.map((i) => ({
                      ...i,
                      shelf: "archive",
                    })),
                    clear
                  )
                }
              >
                归档
              </Action>
              <Action
                on={() =>
                  persist(
                    list.map((i) => ({
                      ...i,
                      shelf: "trash",
                      previousShelf: i.shelf,
                    })),
                    clear
                  )
                }
              >
                移入回收站
              </Action>
              {tab !== "片段库" && (
                <Action
                  active
                  disabled={list.some((i) => !i.fields.prompt)}
                  on={() => plan(list)}
                >
                  批量创作
                </Action>
              )}
            </>
          )
        }}
      >
        {!!tags.length && (
          <Tools>
            {tags.map((k) => (
              <Action key={k} on={() => tag(tags.filter((v) => v !== k))}>
                {k} ×
              </Action>
            ))}
          </Tools>
        )}
      </Gallery>
      {importing && <ImportPanel {...w} close={() => load(false)} />}
      {!!editing.length && (
        <Bulk {...w} list={editing} close={() => edit([])} />
      )}
      {!!batch.length && (
        <Experiment {...w} list={batch} close={() => plan([])} />
      )}
      {dedup && (
        <Duplicates
          list={all.filter((i) => !i.shelf && i.fields.prompt)}
          close={() => duplicates(false)}
          merge={(list) => {
            duplicates(false)
            merge(list)
          }}
        />
      )}
      {!!merging.length && (
        <Merge {...w} list={merging} close={() => merge([])} />
      )}
    </main>
  )
}
type Panel = W & { list: Item[]; close: () => void }
function Duplicates({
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
function Merge({ list, close, items, persist, visit }: Panel) {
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
function Bulk({ list, items, persist, close }: Panel) {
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
function ImportPanel({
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
export function PromptEditor({
  initial,
  items,
  close,
  persist,
  problem,
  busy,
  after,
}: {
  initial: Item
  items: Item[]
  close: () => void
  persist: Workspace["persist"]
  problem: string
  busy: boolean
  after: (p: Item) => void
}) {
  const [p, set] = useState(initial),
    [more, advanced] = useState(!!initial.id),
    [model, choose] = useState(initial.fields.model || "")
  useEditorRecovery(initial, p, set)
  const [page, tab] = useState("内容")
  const [message, tell] = useState("")
  const f = p.fields,
    parts = readParts(f),
    fragment = !!f.fragment
  useLocalPhotos(p.photos, [])
  const update = (fields: Fields) => set(setFields(p, fields))
  const variables = variableNames(
    [
      f.prompt,
      ...parts.map((i) => i.text),
      ...Object.entries(f)
        .filter(([k]) => k.startsWith("adapt."))
        .map(([, v]) => v),
    ].join(" ")
  )
  const edit = (k: string, label: string, long = false, placeholder = "") => {
    const props = {
      value: f[k] || "",
      placeholder,
      onChange: (e: { target: { value: string } }) =>
        update({ [k]: e.target.value }),
    }
    return (
      <Field title={label}>
        {long ? (
          <Textarea
            className={k === "prompt" ? "min-h-44" : "min-h-20"}
            {...props}
          />
        ) : (
          <Input {...props} />
        )}
      </Field>
    )
  }
  function add(photos: Photo[]) {
    set({ ...p, photos: [...p.photos, ...photos] })
  }
  function save(again = false) {
    const item = {
      ...p,
      id: p.id || crypto.randomUUID(),
      name:
        p.name.trim() ||
        f.prompt?.trim().slice(0, 36) ||
        p.photos[0]?.detail ||
        "",
    }
    const duplicate = items.find(
      (i) =>
        i.kind === "prompt" &&
        i.id !== p.id &&
        !i.shelf &&
        f.prompt &&
        normalize(i.fields.prompt) === normalize(f.prompt) &&
        normalize(i.fields.negative) === normalize(f.negative)
    )
    if (
      duplicate &&
      !window.confirm(
        "与「" + duplicate.name + "」正负词相同，仍要单独保存吗？"
      )
    )
      return
    if (!item.name || (!f.prompt?.trim() && (!p.photos.length || fragment)))
      return tell("请填写提示词或添加来源示例")
    persist([item], () => {
      if (again) {
        set(blank("prompt"))
        tell("已保存，可继续收集")
        tab("内容")
      } else {
        close()
        after(item)
      }
    })
  }
  const fragments = items.filter(
    (i) => i.kind === "prompt" && i.fields.fragment && !i.shelf && i.id !== p.id
  )
  const swap = (i: number, d: number) => {
    const next = [...parts]
    next[i] = parts[i + d]
    next[i + d] = parts[i]
    update({ parts: JSON.stringify(next) })
  }
  const preview = apply(setFields(blank("recipe"), { model }), p, items)
  return (
    <Modal
      title={(p.rev ? "编辑" : "新建") + (fragment ? "片段" : "提示词")}
      close={() => {
        if (!busy && (p === initial || window.confirm("放弃未保存的修改？")))
          close()
      }}
    >
      <div
        className="grid gap-3"
        onPaste={(e) => {
          const files = Array.from(e.clipboardData.files).filter((f) =>
            f.type.startsWith("image/")
          )
          if (files.length) {
            e.preventDefault()
            add(
              files.map((file) => ({
                src: URL.createObjectURL(file),
                role: "示例",
                detail: file.name,
                origin: "",
              }))
            )
          }
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          add(
            Array.from(e.dataTransfer.files)
              .filter((f) => f.type.startsWith("image/"))
              .map((file) => ({
                src: URL.createObjectURL(file),
                role: "示例",
                detail: file.name,
                origin: "",
              }))
          )
        }}
      >
        <Input
          aria-label="提示词名称"
          placeholder="名称，留空取原文开头"
          value={p.name}
          onChange={(e) => set({ ...p, name: e.target.value })}
        />
        {!fragment && (
          <Nav
            names={["内容", "变量", "组合片段", "模型适配", "实际预览"]}
            value={page}
            set={tab}
          />
        )}
        {page === "内容" && (
          <>
            {edit(
              "prompt",
              "提示词原文",
              true,
              "粘贴原文，支持 {{服装}}、{{场景}} 等变量"
            )}
            {edit("negative", "负面提示词", true)}
            <div className="grid gap-3 sm:grid-cols-2">
              {edit("folder", "收藏夹")}
              {edit("tags", "标签", false, "用逗号分隔")}
              {edit("source", "来源链接或路径")}
              {edit("model", "适用模型")}
            </div>
            <Tools>
              <Upload role="示例" add={add}>
                来源示例
              </Upload>
              <span className="ig-sub">可拖放或粘贴图片</span>
              <Action on={() => advanced(!more)}>
                {more ? "收起附加信息" : "更多信息"}
              </Action>
            </Tools>
            <Tools>
              {sourcePhotos(p).map((v, i) => (
                <button
                  title="移除示例"
                  className="relative size-20 overflow-hidden rounded-lg"
                  key={i}
                  onClick={() =>
                    set({ ...p, photos: p.photos.filter((x) => x !== v) })
                  }
                >
                  <PromptPicture photo={v} />
                  <span className="absolute top-1 right-1 rounded bg-black/60 px-1 text-white">
                    ×
                  </span>
                </button>
              ))}
            </Tools>
            {more && (
              <>
                {edit("author", "原作者")}
                {edit("translation", "中文翻译", true)}
                <Field title="备注">
                  <Textarea
                    value={p.note}
                    onChange={(e) => set({ ...p, note: e.target.value })}
                  />
                </Field>
              </>
            )}
          </>
        )}
        {page === "变量" && (
          <>
            <p>
              在原文插入双花括号标记。角色由创作页选择，其他变量可填写默认值或在参考组合中绑定。
            </p>
            <Tools>
              {["角色", "服装", "场景", "光线", "景别"].map((k) => (
                <Action
                  key={k}
                  on={() =>
                    update({ prompt: (f.prompt || "") + " {{" + k + "}}" })
                  }
                >
                  + {k}
                </Action>
              ))}
            </Tools>
            {variables
              .filter((k) => k !== "角色")
              .map((k) => (
                <section key={k} className="ig-card">
                  <Tools>
                    <b>{k}</b>
                    <label>
                      <input
                        type="checkbox"
                        checked={!!f["optional." + k]}
                        onChange={(e) =>
                          update({
                            ["optional." + k]: e.target.checked ? "1" : "",
                          })
                        }
                      />{" "}
                      可选
                    </label>
                  </Tools>
                  {edit("var." + k, "默认值")}
                  {edit("options." + k, "候选项（逗号分隔，可在批量实验展开）")}
                </section>
              ))}
          </>
        )}
        {page === "组合片段" && (
          <>
            <Select
              label="添加片段"
              empty="选择片段固定当前版本"
              items={fragments}
              value=""
              set={(id) => {
                const part = fragments.find((i) => i.id === id)
                if (part)
                  update({
                    parts: JSON.stringify([
                      ...parts,
                      {
                        id,
                        name: part.name,
                        rev: version(part),
                        text: part.fields.prompt,
                      },
                    ]),
                  })
              }}
            />
            {!fragments.length && "可先在提示词库新建片段。"}
            {parts.map((v, i) => {
              const patch = (changes: Fields) =>
                update({
                  parts: JSON.stringify(
                    parts.map((x, n) => (n === i ? { ...x, ...changes } : x))
                  ),
                })
              const latest = fragments.find((x) => x.id === v.id)
              return (
                <section className="ig-card" key={i}>
                  <Tools>
                    <b>
                      {v.name} · {v.rev}
                    </b>
                    <Action on={() => patch({ off: v.off ? "" : "1" })}>
                      {v.off ? "启用" : "停用"}
                    </Action>
                    <Action
                      on={() => patch({ negative: v.negative ? "" : "1" })}
                    >
                      {v.negative ? "负向" : "正向"}
                    </Action>
                    <Action disabled={!i} on={() => swap(i, -1)}>
                      上移
                    </Action>
                    <Action
                      disabled={i === parts.length - 1}
                      on={() => swap(i, 1)}
                    >
                      下移
                    </Action>
                    <Action
                      on={() =>
                        update({
                          parts: JSON.stringify(
                            parts.filter((_, n) => n !== i)
                          ),
                        })
                      }
                    >
                      移除
                    </Action>
                    {latest && version(latest) !== v.rev && (
                      <Action
                        on={() =>
                          patch({
                            text: latest.fields.prompt,
                            rev: version(latest),
                          })
                        }
                      >
                        升级到 {version(latest)}
                      </Action>
                    )}
                  </Tools>
                  {v.text}
                </section>
              )
            })}
          </>
        )}
        {(page === "模型适配" || page === "实际预览") && (
          <>
            <Choose
              label="目标模型"
              options={unique([
                "通用原版",
                ...models(items).map((i) => i.fields.model),
                f.model,
              ])}
              value={model || "通用原版"}
              change={(v) => choose(v === "通用原版" ? "" : v)}
            />
            {page === "模型适配" ? (
              model ? (
                <>
                  {edit("adapt." + model, "专属原文（留空使用通用原版）", true)}
                  {edit("adapt." + model + ".negative", "专属负面提示词", true)}
                </>
              ) : (
                "选择模型配置专属版本"
              )
            ) : (
              <>
                <p className="ip-copy">{renderPrompt(preview.fields)}</p>
                <p className="ip-copy">{preview.fields.negative}</p>
              </>
            )}
          </>
        )}
        {p.rev > 0 && edit("reason", "本次修改说明")}
      </div>
      <div className="sticky bottom-0 grid gap-2 border-t bg-popover py-3">
        {(message || problem) && <p role="status">{problem || message}</p>}
        <Tools>
          <span className="ig-sub">
            {p.rev ? "修改模板时自动保存新版本" : "支持先存图，再补充提示词"}
          </span>
          <div className="ml-auto" />
          {!p.rev && !fragment && (
            <Action disabled={busy} on={() => save(true)}>
              保存并继续收集
            </Action>
          )}
          <Action active disabled={busy} on={() => save()}>
            保存
          </Action>
        </Tools>
      </div>
    </Modal>
  )
}
function Details(w: Detail) {
  const { p, runs, items, open, visit, persist, start, applyItem } = w
  const f = p.fields,
    photo = cover(p, runs),
    outputs = results(runs)
  const active = formal(runs),
    cs = people(items),
    presets = models(items)
  const [tab, set] = useState("概览"),
    [batch, plan] = useState(false),
    [chosen, select] = useState(""),
    [preset, choose] = useState("")
  const [large, view] = useState(false)
  const used = cs.filter(
    (c) => active.some((i) => relatedTo(i, c)) || c.fields["prompt." + p.id]
  )
  const c = cs.find(
    (i) =>
      i.id ===
      (chosen === "none" ? "" : chosen || (used.length === 1 ? used[0].id : ""))
  )
  const last = active.find(
    (i) =>
      i.outputs.length &&
      i.fields.preset &&
      i.fields.promptId === p.id &&
      (!c || relatedTo(i, c))
  )
  const m = presets.find(
    (i) =>
      i.id ===
      (preset === "default"
        ? ""
        : preset ||
          f.recommended ||
          c?.fields.recommended ||
          last?.fields.preset)
  )
  const [useVersion, versionChoice] = useState("")
  const chosenVersion = Math.min(
    promptVersion(p),
    Number(useVersion || p.fields.preferredVersion) || promptVersion(p)
  )
  const template = versionAt(p, chosenVersion)
  const draft = makeDraft(template, items, c, m)
  const save = (fields: Fields) => persist([setFields(p, fields)])
  const featured =
    active.find((i) => verified(p, i)) ||
    active.find((i) => i.outputs.some((v) => i.meta?.["star." + v.src])) ||
    active.find((i) => i.outputs.length)
  const imported = items.filter((i) => split(f.merged).includes(i.id))
  const schemes = items.filter(
    (i) => !i.shelf && i.kind === "recipe" && matchesPrompt(i, p)
  )
  const show = (i: Item) => (
    <button key={i.id} className="ip-row" onClick={() => open(i)}>
      <div className="size-14 shrink-0 overflow-hidden rounded-lg bg-muted">
        <PromptPicture photo={i.outputs[0] || i.photos[0]} />
      </div>
      <span className="min-w-0 text-left">
        <b className="block truncate">{i.name}</b>
        <span className="ig-sub">
          {[
            i.fields.characterName,
            modelName(i),
            i.fields.seed && "Seed " + i.fields.seed,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
    </button>
  )
  return (
    <main className="ig-page">
      <Tools>
        <Action on={() => visit("")}>
          <ArrowLeft />
          提示词库
        </Action>
        <span className="ig-sub">{f.folder}</span>
        <div className="ml-auto" />
        <Favorite p={p} persist={persist} />
        <Action on={() => open(p)}>编辑{f.fragment ? "片段" : "提示词"}</Action>
        {!f.fragment && (
          <>
            <Action disabled={!f.prompt} on={() => plan(true)}>
              批量创作
            </Action>
            <Action active disabled={!f.prompt} on={() => start(draft)}>
              <Camera />
              用于创作
            </Action>
          </>
        )}
      </Tools>
      <div className="flex items-center gap-4">
        <button
          className="ip-mini"
          disabled={!photo}
          onClick={() => view(true)}
        >
          <PromptPicture photo={photo} />
        </button>
        <div className="grid min-w-0 gap-1">
          <h2 className="text-xl font-semibold">{p.name}</h2>
          <Tools>
            {split(f.tags).map((t) => (
              <span className="ip-tag" key={t}>
                {t}
              </span>
            ))}
          </Tools>
          <p className="ig-sub">
            {version(p)}　{f.fragment ? "片段" : state(p, runs)}　
            {active.length} 次创作　{outputs.length} 张成片　{used.length}{" "}
            个角色
          </p>
        </div>
      </div>
      <Nav
        names={
          f.fragment
            ? ["概览", "版本"]
            : [
                "概览",
                "版本",
                "来源示例",
                "角色",
                "参考图",
                "模型适配",
                "成片",
                "实验记录",
              ]
        }
        value={tab}
        set={set}
      />
      {tab === "概览" && (
        <>
          {!f.fragment && (
            <Tools>
              {promptVersion(p) > 1 && (
                <Choose
                  label="创作版本"
                  options={p.versions!.map((_, i) => "v" + (i + 1))}
                  value={"v" + chosenVersion}
                  change={(v) => versionChoice(v.slice(1))}
                />
              )}
              <Select
                label="创作角色"
                items={cs}
                value={c?.id || ""}
                empty="不指定角色"
                set={(v) => select(v || "none")}
              />
              <Select
                label="创作预设"
                items={presets}
                value={m?.id || ""}
                empty="角色推荐或默认模型"
                set={(v) => choose(v || "default")}
              />
              <span className="ig-sub">
                {!preset &&
                  !f.recommended &&
                  !c?.fields.recommended &&
                  last &&
                  "沿用最近成片预设 · "}
                {draft.photos.length} 张输入 · {draft.fields.model} ·{" "}
                {draft.fields.adaptation}
              </span>
            </Tools>
          )}
          <div className="ip-overview">
            <button
              disabled={!photo}
              className="ip-hero"
              onClick={() => view(true)}
            >
              <PromptPicture photo={photo} />
              {photo && (
                <span>
                  {outputs.some((o) => o.src === photo.src)
                    ? "实际成片"
                    : photo.role}
                </span>
              )}
            </button>
            <section className="ig-card">
              <Tools>
                <b>提示词原文 · v{chosenVersion}</b>
                <div className="ml-auto" />
                <Clipboard text={template.fields.prompt || ""} />
              </Tools>
              <p className="ip-copy">
                {template.fields.prompt || "待补充提示词"}
              </p>
              {template.fields.negative && (
                <>
                  <b>负面提示词</b>
                  <p className="ip-copy">{template.fields.negative}</p>
                </>
              )}
              {template.fields.translation && (
                <p className="ip-copy">{template.fields.translation}</p>
              )}
              {readParts(template.fields).length > 0 && (
                <p>
                  {readParts(template.fields)
                    .map((a) => a.name + " " + a.rev)
                    .join(" · ")}
                </p>
              )}
              {f.source && (
                <p className="ig-sub">
                  {f.author}　{f.source}
                </p>
              )}
              {p.note && <p>{p.note}</p>}
              {imported.map((i) => (
                <Action key={i.id} on={() => visit(i.id)}>
                  合并来源 · {i.name}
                </Action>
              ))}
            </section>
          </div>
          {!f.fragment && (
            <div className="grid gap-4 lg:grid-cols-2">
              <section className="ig-card">
                <Tools>
                  <b>本次参考 · {draft.photos.length}</b>
                  <Action on={() => set("参考图")}>管理组合</Action>
                </Tools>
                <Tools>
                  {draft.photos.map((v, i) => (
                    <div className="grid gap-1 text-xs" key={i}>
                      <button
                        className="ip-mini"
                        title={caption(v)}
                        onClick={() =>
                          open(items.find((x) => x.id === v.origin) || c || p)
                        }
                      >
                        <PromptPicture photo={v} />
                      </button>
                      {i + 1} · {v.role}
                    </div>
                  ))}
                </Tools>
                <details>
                  <summary>查看实际提示词</summary>
                  <p className="ip-copy">{renderPrompt(draft.fields)}</p>
                </details>
              </section>
              <section className="ig-card">
                <Tools>
                  <b>成功方案 · {schemes.length}</b>
                  <Action on={() => set("成片")}>从成片保存</Action>
                </Tools>
                {schemes.map(show)}
                {!schemes.length && featured && (
                  <>
                    <span className="ig-sub">历史案例</span>
                    {show(featured)}
                    <Tools>
                      <Action on={() => applyItem(featured)}>复用输入</Action>
                    </Tools>
                  </>
                )}
              </section>
            </div>
          )}
          {!!outputs.length && (
            <section className="ig-card">
              <Tools>
                <b>实际成片</b>
                <Action on={() => set("成片")}>查看与对比</Action>
              </Tools>
              <div className="ip-strip">
                {active.flatMap((i) =>
                  i.outputs.map((o, n) => (
                    <button key={i.id + n} onClick={() => open(i)}>
                      <div className="aspect-[4/5] overflow-hidden rounded-lg">
                        <PromptPicture photo={o} />
                      </div>
                      <p className="ig-sub truncate">{modelName(i)}</p>
                    </button>
                  ))
                )}
              </div>
            </section>
          )}
        </>
      )}
      {tab === "版本" && <Versions {...w} />}
      {tab === "来源示例" && <Sources {...w} />}
      {tab === "角色" && (
        <Gallery
          tiles={cs.map((item) => ({
            item,
            id: item.id,
            title: item.name,
            photo:
              item.outputs[0] ||
              item.photos.find(
                (v) =>
                  !v.removed &&
                  (item.fields.cover ? v.src === item.fields.cover : true)
              ),
            info: active.filter((i) => relatedTo(i, item)).length + " 次使用",
            badge: item.fields["prompt." + p.id] ? "已固定" : "",
            footer: (
              <>
                <Action
                  on={() =>
                    persist([
                      setFields(item, {
                        ["prompt." + p.id]: item.fields["prompt." + p.id]
                          ? ""
                          : "1",
                      }),
                    ])
                  }
                >
                  {item.fields["prompt." + p.id] ? "取消固定" : "固定"}
                </Action>
                <Action on={() => start(makeDraft(p, items, item, m))}>
                  创作
                </Action>
              </>
            ),
          }))}
          placeholder="搜索角色"
          open={(v) => {
            location.hash = "character/" + v.id
          }}
          actions={(v, clear) => (
            <Action
              on={() =>
                persist(
                  v.map((t) => setFields(t.item, { ["prompt." + p.id]: "1" })),
                  clear
                )
              }
            >
              固定到角色
            </Action>
          )}
        />
      )}
      {tab === "参考图" && <References {...w} />}
      {tab === "模型适配" && (
        <>
          <Tools>
            <b>实际使用的模型与预设</b>
            <Action on={() => open(p)}>编辑模型适配</Action>
          </Tools>
          <div className="grid gap-3 md:grid-cols-2">
            {presets
              .slice()
              .sort(
                (a, b) =>
                  Number(active.some((r) => r.fields.preset === b.id)) -
                  Number(active.some((r) => r.fields.preset === a.id))
              )
              .map((i) => {
                const matches = active.filter((r) => r.fields.preset === i.id),
                  v = i.fields
                return (
                  <section key={i.id} className="ig-card">
                    <Tools>
                      <b>{i.name}</b>
                      {i.fields.prompts?.split(",").includes(p.id) && (
                        <span className="text-primary">推荐</span>
                      )}
                      <Action on={() => open(i)}>预设详情</Action>
                      <span className="ig-sub">{matches.length} 次创作</span>
                    </Tools>
                    <p className="ig-sub">
                      {[
                        v.model,
                        v.lora,
                        v.weight,
                        v.steps && v.steps + " 步",
                        v.size,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    <p className="line-clamp-3 text-sm">
                      {f["adapt." + v.model] || "使用通用原版"}
                    </p>
                    <Tools>
                      {matches.flatMap((r) =>
                        r.outputs.map((o, n) => (
                          <button
                            key={r.id + n}
                            className="ip-mini"
                            onClick={() => open(r)}
                          >
                            <PromptPicture photo={o} />
                          </button>
                        ))
                      )}
                    </Tools>
                    <Tools>
                      <Action on={() => open(i)}>参数</Action>
                      <Action
                        active={f.recommended === i.id}
                        on={() =>
                          save({
                            recommended: f.recommended === i.id ? "" : i.id,
                          })
                        }
                      >
                        {f.recommended === i.id ? "已推荐" : "设为推荐"}
                      </Action>
                      <Action on={() => start(makeDraft(p, items, c, i))}>
                        用于创作
                      </Action>
                    </Tools>
                  </section>
                )
              })}
          </div>
        </>
      )}
      {(tab === "成片" || tab === "实验记录") && (
        <Outcomes key={tab} {...w} history={tab === "实验记录"} />
      )}
      {batch && (
        <Experiment
          {...w}
          list={[template]}
          initialC={c}
          initialM={m}
          close={() => plan(false)}
        />
      )}
      {large && photo && (
        <Modal title={p.name} close={() => view(false)}>
          <div className="h-[70dvh]">
            <Picture photo={photo} className="object-contain" />
          </div>
        </Modal>
      )}
    </main>
  )
}
function Versions({ p, persist, open, runs }: Detail) {
  const versions = p.versions || [
    { ...versionFields(p.fields), reason: "原始版本", date: String(p.updated) },
  ]
  const [from, select] = useState(Math.max(1, versions.length - 1))
  const a = versions[from - 1]
  return (
    <>
      <Tools>
        对比基准
        <Choose
          label="对比基准"
          options={versions.map((_, n) => "v" + (n + 1))}
          value={"v" + from}
          change={(v) => select(+v.slice(1))}
        />
      </Tools>
      {versions
        .map((v, index) => {
          const n = index + 1,
            item = versionAt(p, n)
          const images = runs.filter(
            (i) =>
              i.fields.promptId === p.id && i.fields.promptRev === String(n)
          )
          return (
            <section key={n} className="ig-card">
              <Tools>
                <b>
                  v{n} · {v.reason}
                </b>
                <span className="ig-sub">
                  {new Date(+v.date).toLocaleString()}
                </span>
                {n === versions.length ? (
                  "当前版本"
                ) : (
                  <Action
                    on={() =>
                      persist([setFields(item, { reason: "恢复 v" + n })])
                    }
                  >
                    恢复为新版本
                  </Action>
                )}
                <Action
                  on={() =>
                    open({
                      ...item,
                      id: "",
                      rev: 0,
                      versions: undefined,
                      name: p.name + " · 分支",
                      photos: item.photos.filter(
                        (x) => x.group || x.role === "示例"
                      ),
                      fields: {
                        ...item.fields,
                        merged: "",
                        preferredVersion: "",
                        cover: "",
                        branch: p.id + "@" + n,
                      },
                    })
                  }
                >
                  创建分支
                </Action>
                <Action
                  active={p.fields.preferredVersion === String(n)}
                  on={() =>
                    persist([
                      setFields(p, {
                        preferredVersion:
                          p.fields.preferredVersion === String(n)
                            ? ""
                            : String(n),
                      }),
                    ])
                  }
                >
                  {p.fields.preferredVersion === String(n)
                    ? "已推荐"
                    : "推荐此版本"}
                </Action>
                <Clipboard text={v.prompt || ""} />
              </Tools>
              <Diff a={a.prompt || ""} b={v.prompt || ""} />
              {(a.negative || v.negative) && (
                <Diff a={a.negative || ""} b={v.negative || ""} />
              )}
              {unique([...Object.keys(v), ...Object.keys(a)])
                .filter(
                  (k) =>
                    !["prompt", "negative", "date", "reason"].includes(k) &&
                    a[k] !== v[k]
                )
                .map((k) => (
                  <div key={k}>
                    <b>{k}</b>
                    <Diff a={a[k] || ""} b={v[k] || ""} />
                  </div>
                ))}
              <Tools>
                {images.flatMap((i) =>
                  i.outputs.map((o, j) => (
                    <button
                      key={i.id + j}
                      className="ip-mini"
                      onClick={() => open(i)}
                    >
                      <PromptPicture photo={o} />
                    </button>
                  ))
                )}
              </Tools>
            </section>
          )
        })
        .reverse()}
    </>
  )
}
function Picker({
  items,
  close,
  add,
}: Pick<W, "items"> & { close: () => void; add: (p: Photo[]) => void }) {
  const tiles = references(items).flatMap((i) =>
    inputPhotos(i).map((p, j) => ({
      id: i.id + j,
      photo: p,
      title: i.name,
      info: caption(p),
      search: i.fields.tags,
    }))
  )
  return (
    <Modal title="从参考库选择" close={close}>
      <Gallery
        tiles={tiles}
        actions={(v) => (
          <Action
            active
            on={() => {
              add(v.map((t) => t.photo))
              close()
            }}
          >
            加入所选图片
          </Action>
        )}
      />
    </Modal>
  )
}
function Sources({ p, items, persist }: Detail) {
  const [picker, pick] = useState(false)
  const add = (ps: Photo[]) =>
    persist(
      [
        {
          ...p,
          photos: [...p.photos, ...ps.map((v) => ({ ...v, role: "示例" }))],
        },
      ],
      () =>
        ps.forEach((v) => {
          if (v.src.startsWith("blob:")) URL.revokeObjectURL(v.src)
        })
    )
  return (
    <>
      <Tools>
        <Upload role="示例" add={add} />
        <Action on={() => pick(true)}>从参考库选择</Action>
        <span className="ig-sub">来源示例不参与生成</span>
      </Tools>
      <Gallery
        tiles={sourcePhotos(p).map((photo, i) => ({
          photo,
          id: String(i),
          title: photo.detail || "来源示例",
          badge: photo.src === p.fields.cover ? "封面" : "",
        }))}
        empty="暂无来源示例，实际生成结果请查看成片"
        actions={(v, clear) => (
          <>
            {v.length === 1 && (
              <Action
                on={() =>
                  persist([setFields(p, { cover: v[0].photo.src })], clear)
                }
              >
                设为封面
              </Action>
            )}
            <Action
              on={() =>
                persist(
                  [
                    {
                      ...p,
                      photos: p.photos.filter(
                        (x) => !v.some((t) => t.photo === x)
                      ),
                    },
                  ],
                  clear
                )
              }
            >
              移除示例
            </Action>
          </>
        )}
      />
      {picker && <Picker items={items} add={add} close={() => pick(false)} />}
    </>
  )
}
function References({ p, runs, items, persist, open }: Detail) {
  const [group, name] = useState(
    p.fields.refGroup || refs(p)[0]?.group || "通用"
  )
  const [picker, pick] = useState(false)
  const groups = unique([...refs(p).map((x) => x.group!), p.fields.refGroup])
  const source = refs(p).filter((x) => x.group === group)
  const used = Array.from(
    new Map(
      runs.flatMap((i) => i.photos.map((v) => [keyOf(v), v] as const))
    ).values()
  )
  const [editing, edit] = useState<Photo | null>(null)
  const save = (ps: Photo[]) =>
    persist([
      { ...p, photos: [...p.photos.filter((x) => x.group !== group), ...ps] },
    ])
  const add = (photos: Photo[]) =>
    save([
      ...source,
      ...photos
        .filter((v) => !source.some((x) => keyOf(x) === keyOf(v)))
        .map((v) => ({
          ...v,
          group,
          role: roles.includes(v.role) ? v.role : "姿势",
        })),
    ])
  function move(n: number, d: number) {
    const next = [...source]
    next[n] = source[n + d]
    next[n + d] = source[n]
    save(next)
  }
  return (
    <>
      <section className="ig-card">
        <b>历史输入 · {used.length}</b>
        <Tools>
          {used.map((v) => (
            <button
              className="grid gap-1 text-left"
              key={keyOf(v)}
              onClick={() =>
                open(
                  items.find((i) => i.id === v.origin) ||
                    runs.find((r) => r.photos.includes(v))!
                )
              }
            >
              <div className="ip-mini">
                <PromptPicture photo={v} />
              </div>
              <span className="ig-sub">
                {v.role} · {v.detail}
              </span>
            </button>
          ))}
        </Tools>
        <p className="ig-sub">身份参考随角色切换。历史输入只用于追溯。</p>
      </section>
      <Tools>
        {groups.map((k) => (
          <Action key={k} active={k === group} on={() => name(k)}>
            {k}
            {p.fields.refGroup === k ? " · 默认" : ""}
          </Action>
        ))}
      </Tools>
      <Tools>
        <Input
          className="max-w-52"
          value={group}
          aria-label="组合名称"
          placeholder="填写新组合名称"
          onChange={(e) => name(e.target.value)}
        />
        <Action disabled={!group.trim()} on={() => pick(true)}>
          从参考库添加
        </Action>
        <Action
          disabled={!source.length && p.fields.refGroup !== group}
          on={() =>
            persist([
              setFields(p, {
                refGroup: p.fields.refGroup === group ? "" : group,
              }),
            ])
          }
        >
          {p.fields.refGroup === group ? "取消默认" : "设为默认组合"}
        </Action>
      </Tools>
      <Gallery
        tiles={source.map((photo, i) => ({
          id: photo.src + i,
          photo,
          title: i + 1 + " · " + caption(photo),
          info: [photo.variable, photo.strength, photo.memo]
            .filter(Boolean)
            .join(" · "),
          badge: photo.disabled ? "已停用" : photo.required ? "必需" : "启用",
          footer: (
            <>
              <Action on={() => edit(photo)}>配置</Action>
              <Action disabled={!i} on={() => move(i, -1)}>
                上移
              </Action>
              <Action disabled={i === source.length - 1} on={() => move(i, 1)}>
                下移
              </Action>
            </>
          ),
        }))}
        empty="填写组合名称，从参考库添加图片"
        actions={(v, clear) => (
          <>
            <Action
              on={() => {
                save(
                  source.map((x) =>
                    v.some((t) => t.photo === x)
                      ? { ...x, disabled: x.disabled ? "" : "1" }
                      : x
                  )
                )
                clear()
              }}
            >
              切换启用
            </Action>
            <Action
              on={() => {
                save(source.filter((x) => !v.some((t) => t.photo === x)))
                clear()
              }}
            >
              从组合移除
            </Action>
          </>
        )}
      />
      {picker && <Picker items={items} close={() => pick(false)} add={add} />}
      {editing && (
        <EditFields
          title="参考配置"
          initial={editing}
          fields={{
            role: ["用途", ...roles],
            variable: "绑定变量名",
            memo: "说明或变量值",
            strength: "参考强度（执行端支持时使用）",
            required: ["必需", "是"],
          }}
          close={() => edit(null)}
          submit={(v) =>
            save(
              source.map((x) =>
                x === editing ? { ...x, ...v, role: v.role || x.role } : x
              )
            )
          }
        />
      )}
    </>
  )
}
function Outcomes({
  p,
  runs,
  open,
  persist,
  applyItem,
  history,
  items,
}: Detail & { history: boolean }) {
  const [axis, change] = useState("图库"),
    [filter, set] = useState("全部")
  const [rating, rate] = useState<{ item: Item; photo: Photo } | null>(null)
  const [context, preview] = useState<Item[]>([])
  const tag = (i: Item) => (i.outputs.length ? "正式成片" : "待回填")
  const tags = (i: Item) => [
    tag(i),
    i.fields.characterName,
    i.fields.batch,
    i.fields.model,
    modelName(i),
    "v" + i.fields.promptRev,
  ]
  const all = history ? runs : formal(runs).filter((i) => i.outputs.length)
  const list = all.filter((i) => filter === "全部" || tags(i).includes(filter))
  const cells = list.flatMap((item) =>
    (item.outputs.length ? item.outputs : [undefined]).map((photo, n) => {
      const f = item.fields,
        score = item.meta?.["score." + photo?.src]
      return {
        item,
        photo,
        id: item.id + n,
        title: item.name,
        info: [f.characterName, modelName(item), f.seed && "Seed " + f.seed]
          .filter(Boolean)
          .join(" · "),
        badge: [
          tag(item),
          "v" + f.promptRev,
          score && score + " 星",
          verified(p, item) && "已验证",
        ]
          .filter(Boolean)
          .join(" · "),
        search: Object.values(f).join(" "),
        footer: (
          <>
            <Action on={() => open(item)}>详情</Action>
            <Action on={() => applyItem(item)}>复用输入</Action>
            {photo && !history && (
              <Action on={() => rate({ photo, item })}>评价</Action>
            )}
          </>
        ),
      }
    })
  )
  const coord = (i: Item) => {
    const f = i.fields
    return axis === "参数矩阵"
      ? [
          f.checkpoint || "未记录",
          f.weight ? Number(f.weight).toFixed(2) : "默认",
        ]
      : axis === "版本矩阵"
        ? ["v" + f.promptRev, modelName(i)]
        : [f.characterName || "未关联角色", f.model]
  }
  const rows = unique(list.map((i) => coord(i)[0])),
    cols = unique(list.map((i) => coord(i)[1]))
  if (axis === "参数矩阵") {
    rows.sort((a, b) => +a - +b)
    cols.sort((a, b) => +a - +b)
  }
  const paramLabels: Fields = {
    seed: "Seed",
    steps: "采样步数",
    cfg: "CFG",
    size: "尺寸",
    model: "模型",
    characterName: "角色",
    promptRev: "提示词版本",
    weight: "LoRA 权重",
    checkpoint: "训练步数",
    negative: "负面词",
    resolved: "实际提示词",
    lora: "LoRA 文件",
    precision: "精度",
  }
  const chart = axis !== "图库"
  const conflicts = (v: Item[]) =>
    [
      "seed",
      "steps",
      "cfg",
      "size",
      "model",
      "characterName",
      "promptRev",
      "weight",
      "checkpoint",
      "negative",
      "resolved",
      "lora",
      "precision",
    ]
      .filter((k) => new Set(v.map((i) => i.fields[k])).size > 1)
      .map((k) => paramLabels[k])
  const recipe = (i: Item) => {
    const d = apply(blank("recipe"), i, items)
    persist([
      {
        ...d,
        name: "成功方案 · " + i.name,
        fields: { ...d.fields, caseId: i.id },
      },
    ])
  }
  return (
    <>
      <Tools>
        <Choose
          label="对比方式"
          value={axis}
          change={change}
          options={["图库", "参数矩阵", "模型矩阵", "版本矩阵"]}
        />
        <Choose
          label="筛选实验"
          options={unique(["全部", ...all.flatMap(tags)])}
          value={filter}
          change={set}
        />
        <span className="ig-sub">
          {list.length} 次记录 · {list.flatMap((i) => i.outputs).length} 张图片
        </span>
      </Tools>
      {chart && !!list.length ? (
        <div className="overflow-auto">
          <p className="ig-sub">
            变化项　{conflicts(list).join("、") || "无"}　
            {list.some((i) => !i.fields.seed) && "部分 Seed 未记录"}
          </p>
          <table className="ip-matrix">
            <thead>
              <tr>
                <th>
                  {axis === "参数矩阵"
                    ? "训练步数 / 权重"
                    : axis === "版本矩阵"
                      ? "版本 / 预设"
                      : "角色 / 模型"}
                </th>
                {cols.map((col) => (
                  <th key={col}>{col}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row}>
                  <th>{row}</th>
                  {cols.map((col) => {
                    const data = cells.filter(
                      (t) =>
                        coord(t.item)[0] === row && coord(t.item)[1] === col
                    )
                    return (
                      <td key={col}>
                        {!data.length
                          ? "—"
                          : data.map((t) => (
                              <button key={t.id} onClick={() => open(t.item)}>
                                <div className="ip-frame">
                                  <PromptPicture photo={t.photo} />
                                </div>
                                {t.item.fields.seed
                                  ? "Seed " + t.item.fields.seed
                                  : t.badge}
                              </button>
                            ))}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Gallery
          key={filter}
          tiles={cells}
          open={history ? (t) => open(t.item) : undefined}
          empty="没有符合条件的生成记录"
          actions={(v, clear) => {
            const t = v[0],
              i = t.item
            return (
              <>
                {v.length > 1 && (
                  <Action on={() => preview(v.map((t) => t.item))}>
                    核对差异
                  </Action>
                )}
                {!history && v.length === 1 && t.photo && (
                  <>
                    <Action
                      on={() =>
                        persist([setFields(p, { cover: t.photo!.src })], clear)
                      }
                    >
                      设为封面
                    </Action>
                    <Action on={() => recipe(i)}>保存成功方案</Action>
                    {i.fields.promptRev === String(promptVersion(p)) &&
                      i.fields.promptId === p.id && (
                        <Action
                          on={() =>
                            persist(
                              [
                                setFields(p, {
                                  ["verified." + version(p) + "." + i.id]:
                                    verified(p, i) ? "" : "1",
                                }),
                              ],
                              clear
                            )
                          }
                        >
                          {verified(p, i) ? "取消验证" : "标为已验证"}
                        </Action>
                      )}
                    <Action on={() => applyItem(i, t.photo)}>继续创作</Action>
                  </>
                )}
              </>
            )
          }}
          previewActions={(v, close) => (
            <>
              <Action
                on={() => {
                  close()
                  open(v.item)
                }}
              >
                完整记录
              </Action>
              {!history && (
                <>
                  <Action
                    on={() => {
                      recipe(v.item)
                      close()
                    }}
                  >
                    保存成功方案
                  </Action>
                  <Action on={() => applyItem(v.item, v.photo)}>
                    继续创作
                  </Action>
                </>
              )}
            </>
          )}
        />
      )}
      {!!context.length && (
        <Modal title="对比差异" close={() => preview([])}>
          <p>不同参数　{conflicts(context).join("、") || "参数相同"}</p>
          <p>
            {new Set(context.map((i) => i.photos.map(keyOf).join())).size > 1
              ? "输入图片或顺序不同"
              : "输入图片与顺序一致"}
            　{context.some((i) => !i.fields.seed) && "部分 Seed 未记录"}
          </p>
          {context.map((i, n) => (
            <div className="ig-card" key={n}>
              <b>{i.name}</b>
              {["model", "checkpoint", "weight", "steps", "cfg", "seed", "size"]
                .map((k) => k + " " + (i.fields[k] || "—"))
                .join(" · ")}
            </div>
          ))}
        </Modal>
      )}
      {rating && (
        <Evaluation {...rating} persist={persist} close={() => rate(null)} />
      )}
    </>
  )
}
export function Evaluation({
  item,
  photo,
  persist,
  close,
}: {
  item: Item
  photo: Photo
  persist: Workspace["persist"]
  close: () => void
}) {
  const fields: Record<string, string | string[]> = {}
  for (const [k, name] of Object.entries({
    score: "综合评分",
    identity: "人物一致性",
    follow: "提示词遵循",
    composition: "构图",
    light: "光影",
    look: "服装还原",
    realism: "真实感",
    face: "五官自然度",
    body: "身体与手部",
    reference: "参考图遵循",
    style: "风格表现",
    quality: "画面质量",
  }))
    fields[k + "." + photo.src] = [name, "1", "2", "3", "4", "5"]
  fields["star." + photo.src] = ["收藏", "是"]
  fields["issues." + photo.src] = "问题标签"
  fields["feedback." + photo.src] = "改进备注"
  return (
    <EditFields
      title="成片评价"
      fields={fields}
      initial={item.meta}
      close={close}
      submit={(values) =>
        persist([{ ...item, meta: { ...item.meta, ...values } }], close)
      }
    />
  )
}
function Experiment({
  list,
  items,
  initialC,
  initialM,
  persist,
  close,
  problem,
  busy,
}: Panel & { initialC?: Item; initialM?: Item }) {
  const [cs, characters] = useState<string[]>(initialC ? [initialC.id] : [])
  const [ms, modelsSet] = useState<string[]>(initialM ? [initialM.id] : [])
  const [mode, set] = useState("全组合")
  const [weights, weight] = useState(""),
    [seeds, seed] = useState(""),
    [count, num] = useState("1")
  const [batch, title] = useState(
    () => list[0].name + " · " + new Date().toLocaleString()
  )
  const [values, vars] = useState<Fields>({})
  const [groups, group] = useState<Fields>({})
  const [pairs, pair] = useState<Fields>({})
  const presets = models(items),
    chars = people(items)
  const choose = (ids: string[], id: string) =>
    ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]
  const each = (s: string) => (split(s).length ? unique(split(s)) : [""])
  const all = mode === "全组合"
  const jobs: Item[] = []
  const variables = unique(
    list.flatMap((i) =>
      variableNames(
        [
          i.fields.prompt,
          ...readParts(i.fields).map((v) => v.text),
          ...Object.entries(i.fields)
            .filter(([k]) => k.startsWith("adapt.") && !k.endsWith(".negative"))
            .map(([, v]) => v),
        ].join(" ")
      )
    )
  ).filter((k) => k !== "角色")
  const ws = each(weights),
    ss = each(seeds)
  let error = ""
  function expand(d: Item, keys: string[], idx = 0) {
    if (jobs.length > 200) return
    if (idx < keys.length) {
      const k = keys[idx]
      for (const v of each(values[k])) {
        if (jobs.length > 200) break
        expand(v ? setFields(d, { ["var." + k]: v }) : d, keys, idx + 1)
      }
      return
    }
    for (const s of ss)
      for (const w of ws) {
        if (jobs.length > 200) return
        if (w && !d.fields.lora) error = "指定权重需要选用 LoRA 预设"
        if ((w && !Number.isFinite(+w)) || (s && !/^\d+$/.test(s)))
          error = "请检查权重与 Seed"
        const run = makeRun(d, batch, count, s, w)
        if (/{{[^{}]+}}/.test(run.fields.resolved))
          error = "请填写必填变量或指定角色"
        jobs.push(run)
      }
  }
  for (const p of list) {
    const ids = all && cs.length ? cs : [all ? "" : pairs["c." + p.id]]
    const mids = all && ms.length ? ms : [all ? "" : pairs["m." + p.id]]
    for (const id of ids)
      for (const mid of mids) {
        if (jobs.length > 200) break
        const d = makeDraft(
          setFields(p, { refGroup: groups[p.id] ?? p.fields.refGroup ?? "" }),
          items,
          chars.find((i) => i.id === id),
          presets.find((i) => i.id === mid)
        )
        expand(
          d,
          variableNames(d.fields.prompt).filter(
            (k) => k !== "角色" && values[k]
          )
        )
      }
  }
  if (jobs.length > 200) error = "每批最多 200 个任务，请减少组合"
  if (!/^[1-9]\d?$/.test(count) || !batch.trim())
    error = "请填写批次名称和 1 至 99 张的数量"
  return (
    <Modal title="批量创作与实验" close={close}>
      <Tools>
        <Choose
          label="组合方式"
          options={["全组合", "逐项配对"]}
          value={mode}
          change={set}
        />
        <Input
          className="min-w-36 flex-1"
          aria-label="实验批次"
          value={batch}
          onChange={(e) => title(e.target.value)}
        />
      </Tools>
      {all && (
        <>
          <b>角色 · 留空不指定</b>
          <Tools>
            {chars.map((c) => (
              <Action
                key={c.id}
                active={cs.includes(c.id)}
                on={() => characters(choose(cs, c.id))}
              >
                {c.name}
              </Action>
            ))}
          </Tools>
          <b>模型 · 留空使用推荐或默认预设</b>
          <Tools>
            {presets.map((i) => (
              <Action
                key={i.id}
                active={ms.includes(i.id)}
                on={() => modelsSet(choose(ms, i.id))}
              >
                {i.name}
              </Action>
            ))}
          </Tools>
        </>
      )}
      {list.map((p) => (
        <Tools key={p.id}>
          <b>{p.name}</b>
          {!all && (
            <>
              <Select
                label="配对角色"
                empty="不指定角色"
                value={pairs["c." + p.id] || ""}
                items={chars}
                set={(v) => pair({ ...pairs, ["c." + p.id]: v })}
              />
              <Select
                label="配对模型"
                empty="推荐或默认模型"
                value={pairs["m." + p.id] || ""}
                items={presets}
                set={(v) => pair({ ...pairs, ["m." + p.id]: v })}
              />
            </>
          )}
          {!!refs(p).length && (
            <Choose
              label="参考组合"
              options={unique(["无组合", ...refs(p).map((v) => v.group!)])}
              value={(groups[p.id] ?? p.fields.refGroup) || "无组合"}
              change={(v) =>
                group({ ...groups, [p.id]: v === "无组合" ? "" : v })
              }
            />
          )}
        </Tools>
      ))}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field title="LoRA 权重">
          <Input
            placeholder="沿用预设，或 0.5,0.65"
            value={weights}
            onChange={(e) => weight(e.target.value)}
          />
        </Field>
        <Field title="Seed">
          <Input
            placeholder="随机或逗号分隔序列"
            value={seeds}
            onChange={(e) => seed(e.target.value)}
          />
        </Field>
        <Field title="每组张数">
          <Input
            type="number"
            value={count}
            onChange={(e) => num(e.target.value)}
          />
        </Field>
        {variables.map((k) => (
          <Field title={k + "（逗号分隔）"} key={k}>
            <Input
              value={values[k] || ""}
              placeholder={list[0].fields["options." + k] || "默认值"}
              onChange={(e) => vars({ ...values, [k]: e.target.value })}
            />
          </Field>
        ))}
      </div>
      <details open>
        <summary>
          任务预览 · {jobs.length} 个任务，预计 {jobs.length * Number(count)} 张
        </summary>
        <div className="max-h-52 overflow-auto">
          {jobs.map((i, n) => (
            <details key={n} className="border-b py-2 text-xs">
              <summary>
                {i.name} · {i.photos.length} 张输入 · Seed{" "}
                {i.fields.seed || "随机"}
              </summary>
              {i.fields.resolved}
            </details>
          ))}
        </div>
      </details>
      <Tools>
        {error || problem}
        <Action
          active
          disabled={busy || !!error || !jobs.length}
          on={() => persist(jobs, close)}
        >
          创建实验任务
        </Action>
      </Tools>
    </Modal>
  )
}
