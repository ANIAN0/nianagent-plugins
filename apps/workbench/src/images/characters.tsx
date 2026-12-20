import {
  references,
  recommended,
  isIdentity,
  makeSet,
  purpose,
  group,
  words,
  withFields,
} from "./reference-model"
import { MediaPicker } from "./media-picker"
import { Fragment, useState, useRef } from "react"
import { Star, ArrowLeft, Camera, Plus } from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Choose, Picture } from "./controls"
import { Action, Tools, Gallery, Modal, EditFields, type Tile } from "./gallery"
import { apply } from "./studio"
import {
  blank,
  caption,
  defaultsFor,
  matchesPrompt,
  promptVersion,
  subjects,
  available,
  relatedTo,
  renderPrompt,
  type Item,
  type Photo,
  type Fields,
} from "./model"

export type Workspace = {
  train?: (photos: Photo[]) => void
  items: Item[]
  open: (i: Item) => void
  start: (i: Item) => void
  applyItem: (i: Item, p?: Photo) => void
  persist: (items: Item[], done?: () => void) => void
}
const angles = ["正面", "左45°", "右45°", "左侧", "右侧", "背面"]
const frames = ["证件照", "半身照", "全身照"]
const unique = (a: string[]) => Array.from(new Set(a.filter(Boolean)))
const split = (s = "") =>
  s
    .split(/[,，]/)
    .map((v) => v.trim())
    .filter(Boolean)
const live = (c: Item) => c.photos.filter((p) => !p.removed)
const history = (items: Item[], c: Item) =>
  items.filter((i) => i.kind === "run" && !i.shelf && relatedTo(i, c))
const cover = (c: Item) =>
  c.outputs[0] ||
  live(c).find((p) => p.src === c.fields.cover) ||
  defaultsFor(c)[0] ||
  live(c)[0]
const fresh = (item: Item, fields: Fields) => ({
  ...item,
  fields: { ...item.fields, ...fields },
})
const titleOf = (i: Item) =>
  [
    i.fields.presetName || i.fields.model,
    i.fields.seed && "Seed " + i.fields.seed,
  ]
    .filter(Boolean)
    .join(" · ")
const slot = (p: Photo) => [p.role, p.angle].join(" · ")
const slots = frames.flatMap((f) => angles.map((a) => f + " · " + a))
function build(c: Item, items: Item[], preset?: Item, prompt?: Item) {
  const model =
    preset ||
    items.find(
      (i) => i.id === c.fields.recommended && i.kind === "preset" && !i.shelf
    )
  let d = blank("recipe")
  if (model) d = apply(d, model, items)
  d = apply(d, c, items)
  if (prompt) d = apply(d, prompt, items)
  return d
}
function Tabs({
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
function thumb(p?: Photo) {
  return (
    <div className="size-16 shrink-0 overflow-hidden rounded-lg bg-muted">
      {p && <Picture photo={p} className="object-cover object-top" />}
    </div>
  )
}
function photoSet(list: Photo[]) {
  return Array.from(new Map(list.map((p) => [p.src, p])).values())
}
function Favorite({ c, save }: { c: Item; save: (i: Item) => void }) {
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label={c.fields.star ? "取消收藏" : "收藏角色"}
      onClick={() => save(fresh(c, { star: c.fields.star ? "" : "1" }))}
    >
      <Star
        fill={c.fields.star ? "currentColor" : "none"}
        className={c.fields.star ? "text-amber-500" : ""}
      />
    </Button>
  )
}

function ImportCharacters({
  existing,
  persist,
  done,
}: {
  existing: Item[]
  persist: Workspace["persist"]
  done: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [groups, group] = useState<Map<string, File[]> | null>(null)
  const [error, fail] = useState("")
  const [busy, lock] = useState(false)
  const candidates = Array.from(groups || []).filter(
    ([name]) => !existing.some((i) => i.name === name)
  )
  const files = candidates.flatMap(([, list]) => list)
  function prepare(list: FileList | null) {
    const map = new Map<string, File[]>()
    for (const file of Array.from(list || [])) {
      if (!/^image\/(jpeg|png|webp)$/.test(file.type)) continue
      const parts = file.webkitRelativePath.split("/")
      const name = parts.length > 2 ? parts[1] : parts[0]
      if (!map.has(name)) map.set(name, [])
      map.get(name)!.push(file)
    }
    group(map)
    fail("")
  }
  async function submit() {
    lock(true)
    const rows: Item[] = []
    const urls: string[] = []
    try {
      for (const [name, list] of candidates) {
        const item = { ...blank("character"), name }
        const seen = new Set<string>()
        for (const file of list) {
          const hash = await digest(file)
          if (seen.has(hash)) continue
          seen.add(hash)
          const src = URL.createObjectURL(file)
          urls.push(src)
          item.photos.push({ src, detail: file.name, role: "原图", origin: "" })
        }
        rows.push(item)
      }
      group(null)
      persist(rows, () => {
        urls.forEach((url) => URL.revokeObjectURL(url))
        done()
      })
    } catch {
      urls.forEach((url) => URL.revokeObjectURL(url))
      fail("文件读取失败，请重新选择")
    } finally {
      lock(false)
    }
  }
  const issue =
    candidates.length > 200 ||
    candidates.some(([, v]) => v.length > 500) ||
    files.reduce((n, f) => n + f.size, 0) > 63 * 1024 * 1024
      ? "每批最多 200 个角色、每人 500 张，总大小不超过 63 MB，请分批导入。"
      : ""
  return (
    <>
      <input
        hidden
        ref={input}
        type="file"
        multiple
        {...{ webkitdirectory: "" }}
        onChange={(e) => {
          prepare(e.target.files)
          e.target.value = ""
        }}
      />
      <Action on={() => input.current?.click()}>按文件夹导入</Action>
      {groups && (
        <Modal
          title="批量导入角色"
          close={() => {
            if (!busy) group(null)
          }}
        >
          <p>
            按一级子文件夹建档，根目录图片使用根文件夹名。自动跳过同名角色和角色内重复图片。
          </p>
          <div className="grid max-h-72 gap-2 overflow-auto">
            {Array.from(groups).map(([name, list]) => (
              <div key={name}>
                {name} · {list.length} 张{" "}
                {existing.some((i) => i.name === name) ? "（同名，跳过）" : ""}
              </div>
            ))}
          </div>
          <p>
            {error ||
              issue ||
              (!groups.size
                ? "没有找到 JPEG、PNG 或 WebP 图片"
                : "已选 " + files.length + " 张原图")}
          </p>
          <Tools>
            <Action
              active
              disabled={busy || !!issue || !candidates.length}
              on={() => void submit()}
            >
              {busy ? "检查图片中…" : "新建 " + candidates.length + " 个角色"}
            </Action>
          </Tools>
        </Modal>
      )}
    </>
  )
}
async function digest(file: File) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await file.arrayBuffer())
    ),
    (v) => v.toString(16).padStart(2, "0")
  ).join("")
}

export function Characters(
  w: Workspace & { id: string; visit: (id: string) => void }
) {
  const { items, start, persist, id, visit } = w
  const [filter, set] = useState("全部角色")
  const [tag, choose] = useState("所有分组和标签")
  const [sort, order] = useState("最近使用")
  const [editing, edit] = useState<Item[]>([])
  const [batch, plan] = useState<Item[]>([])
  const [target, targetId] = useState("")
  const all = items.filter((i) => i.kind === "character" && !i.shelf)
  const c = all.find((i) => i.id === id)
  if (c) return <Detail key={id} {...w} c={c} back={() => visit("")} />
  const tags = (v: Item) => [v.fields.group, ...split(v.fields.tags)]
  const tiles = all
    .map((item) => {
      const runs = history(items, item),
        num = runs.flatMap((r) => r.outputs).length
      const used = Math.max(0, ...runs.map((r) => r.updated))
      const model =
        items.find((i) => i.id === item.fields.recommended)?.name ||
        runs[0]?.fields.model
      return {
        id: item.id,
        item,
        photo: cover(item),
        title: item.name,
        info: live(item).length + " 张素材 · " + num + " 张成片",
        badge: model || item.fields.group,
        search: [
          item.fields.alias,
          item.fields.tags,
          item.fields.group,
          item.note,
        ].join(" "),
        num,
        used,
        footer: (
          <>
            <Favorite c={item} save={(v) => persist([v])} />
            <Action on={() => start(build(item, items))}>
              <Camera />
              创作
            </Action>
          </>
        ),
      }
    })
    .filter(
      ({ item: i }) =>
        (tag === "所有分组和标签" || tags(i).includes(tag)) &&
        !i.shelf &&
        (filter === "全部角色" ||
          (filter === "收藏" && i.fields.star) ||
          (filter === "有模型" &&
            (i.fields.recommended ||
              history(items, i).some((r) => r.fields.model))) ||
          (filter === "有原图" && live(i).some((p) => p.role === "原图")) ||
          (filter === "有设定图" && live(i).some((p) => p.role !== "原图")))
    )
    .sort((a, b) =>
      sort === "成片数量"
        ? b.num - a.num
        : sort === "名称"
          ? a.title.localeCompare(b.title)
          : sort === "最近使用"
            ? b.used - a.used
            : b.item.updated - a.item.updated
    )
  return (
    <main className="ig-page">
      <Tabs
        names={["全部角色", "收藏", "有原图", "有设定图", "有模型"]}
        value={filter}
        set={set}
      />
      <Gallery
        key={filter + tag}
        tiles={tiles}
        size={224}
        placeholder="搜索名称、别名、分组或标签"
        empty={
          all.length
            ? "暂无符合条件的角色"
            : "还没有角色，可新建角色或按文件夹导入"
        }
        open={(v) => visit(v.id)}
        tools={
          <>
            <ImportCharacters
              existing={all}
              persist={persist}
              done={() => {
                set("全部角色")
                choose("所有分组和标签")
              }}
            />
            <Choose
              label="分组或标签"
              options={unique(["所有分组和标签", ...all.flatMap(tags)])}
              value={tag}
              change={choose}
            />
            <Choose
              label="排序"
              value={sort}
              change={order}
              options={["最近使用", "最近更新", "成片数量", "名称"]}
            />
          </>
        }
        previewActions={(v, close) => (
          <Action
            on={() => {
              close()
              visit(v.id)
            }}
          >
            角色详情
          </Action>
        )}
        actions={(v, clear) => {
          const cs = v.map((t) => t.item)
          return (
            <>
              <Action on={() => edit(cs)}>分组与标签</Action>
              <Action
                on={() =>
                  persist(
                    cs.map((i) =>
                      fresh(i, {
                        star: cs.every((c) => c.fields.star) ? "" : "1",
                      })
                    ),
                    clear
                  )
                }
              >
                {cs.every((c) => c.fields.star) ? "取消收藏" : "收藏"}
              </Action>
              <Action on={() => plan(cs)}>批量创作</Action>
              <Action
                on={() =>
                  persist(
                    cs.map((i) => ({ ...i, shelf: "archive" })),
                    clear
                  )
                }
              >
                归档
              </Action>
              {cs.length > 1 && (
                <Action
                  on={() => {
                    edit(cs)
                    targetId(cs[0].id)
                  }}
                >
                  合并角色
                </Action>
              )}
              <Action
                on={() =>
                  persist(
                    cs.map((i) => ({
                      ...i,
                      previousShelf: i.shelf,
                      shelf: "trash",
                    })),
                    clear
                  )
                }
              >
                移入回收站
              </Action>
            </>
          )
        }}
      />
      {editing.length > 0 &&
        (target ? (
          <Modal
            title="选择保留的角色"
            close={() => {
              edit([])
              targetId("")
            }}
          >
            <select
              aria-label="保留角色"
              value={target}
              onChange={(e) => targetId(e.target.value)}
            >
              {editing.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </select>
            <p>
              保留主角色配置，汇集素材、标签和历史。其他角色归档，原始任务快照不变。
            </p>
            <Action
              on={() => {
                const main = editing.find((i) => i.id === target)!,
                  rest = editing.filter((i) => i !== main)
                persist(
                  [
                    {
                      ...fresh(main, {
                        merged: unique([
                          ...split(main.fields.merged),
                          ...rest.flatMap((i) => [
                            i.id,
                            ...split(i.fields.merged),
                          ]),
                        ]).join(","),
                        alias: unique([
                          ...split(main.fields.alias),
                          ...rest.map((i) => i.name),
                        ]).join(","),
                        tags: unique(
                          editing.flatMap((i) => split(i.fields.tags))
                        ).join(","),
                      }),
                      photos: photoSet([...main.photos, ...rest.flatMap(live)]),
                    },
                    ...rest.map((i) => ({ ...i, shelf: "archive" as const })),
                  ],
                  () => {
                    edit([])
                    targetId("")
                    visit(main.id)
                  }
                )
              }}
            >
              确认合并
            </Action>
          </Modal>
        ) : (
          <EditFields
            title="批量编辑角色"
            fields={{ group: "分组", tags: "标签（替换，逗号分隔）" }}
            initial={editing.length === 1 ? editing[0].fields : {}}
            close={() => edit([])}
            submit={(f) => persist(editing.map((i) => fresh(i, f)))}
          />
        ))}
      {!!batch.length && (
        <Batch {...w} characters={batch} close={() => plan([])} />
      )}
    </main>
  )
}

function Batch({
  items,
  persist,
  characters,
  close,
  missing = [],
}: Workspace & { characters: Item[]; close: () => void; missing?: string[] }) {
  const [ids, set] = useState<string[]>([])
  const [weights, weight] = useState("")
  const [count, num] = useState("1")
  const [preset, model] = useState("")
  const prompts = items.filter(
    (i) =>
      i.kind === "prompt" && !i.fields.fragment && !!i.fields.prompt && !i.shelf
  )
  const models = items.filter((i) => i.kind === "preset" && !i.shelf)
  const list = missing.length ? missing : ids
  const ws = weights.trim() ? unique(split(weights)) : [""]
  const total = characters.length * list.length * ws.length
  const jobs =
    total <= 200
      ? characters.flatMap((c) =>
          list.flatMap((key) =>
            ws.map((w) => {
              let draft = build(
                c,
                items,
                models.find((v) => v.id === preset),
                prompts.find((v) => v.id === key)
              )
              if (missing.length)
                draft = fresh(draft, {
                  prompt:
                    "保持人物身份一致，生成单人" +
                    key +
                    "，纯色背景，均匀光照。",
                  setting: key,
                })
              const f: Fields = {
                ...draft.fields,
                count,
                stage: missing.length ? "设定补图" : "批量生成",
              }
              if (w) f.weight = w
              f.resolved = renderPrompt(f)
              return {
                ...draft,
                kind: "run" as const,
                name: [c.name, f.promptName || key, w]
                  .filter(Boolean)
                  .join(" · "),
                fields: f,
              }
            })
          )
        )
      : []
  const invalid = jobs.some((i) => /{{[^{}]+}}/.test(i.fields.resolved))
    ? "含未填变量，请到创作页填写"
    : jobs.some((i) => weights.trim() && !i.fields.lora)
      ? "当前模型未配置 LoRA"
      : ""
  return (
    <Modal title={missing.length ? "批量补图" : "批量创作"} close={close}>
      <p>{characters.map((c) => c.name).join("、")}</p>
      {missing.length ? (
        <p>{missing.join("、")}</p>
      ) : (
        <div className="grid max-h-64 gap-2 overflow-auto sm:grid-cols-2">
          {prompts.map((p) => (
            <label key={p.id}>
              <input
                type="checkbox"
                checked={ids.includes(p.id)}
                onChange={() =>
                  set(
                    ids.includes(p.id)
                      ? ids.filter((k) => k !== p.id)
                      : [...ids, p.id]
                  )
                }
              />{" "}
              {p.name}
            </label>
          ))}
        </div>
      )}
      <select
        className="rounded-lg border bg-card p-2"
        value={preset}
        onChange={(e) => model(e.target.value)}
        aria-label="生成预设"
      >
        <option value="">使用角色推荐或默认模型</option>
        {models.map((i) => (
          <option key={i.id} value={i.id}>
            {i.name}
          </option>
        ))}
      </select>
      <label>
        LoRA 权重
        <Input
          placeholder="留空沿用预设，多个权重用逗号分隔"
          value={weights}
          onChange={(e) => weight(e.target.value)}
        />
      </label>
      <label>
        每组张数
        <Input
          type="number"
          min="1"
          max="99"
          value={count}
          onChange={(e) => num(e.target.value)}
        />
      </label>
      <Tools>
        {total} 个待回填任务 · 预计 {total * Number(count)} 张{" "}
        {invalid || (total > 200 ? "每批最多 200 个任务" : "")}
        <Action
          active
          disabled={
            !!invalid ||
            !jobs.length ||
            !/^([1-9]\d?)$/.test(count) ||
            !ws.length ||
            ws.some((w) => !Number.isFinite(+w))
          }
          on={() => persist(jobs, close)}
        >
          创建任务
        </Action>
      </Tools>
    </Modal>
  )
}

type DetailProps = Workspace & { c: Item; back: () => void }
function Detail(w: DetailProps) {
  const { c, items, start, open, persist, back, applyItem } = w
  const recommend = (list: Item[], enable: boolean, done?: () => void) =>
    persist(
      list.map((r) =>
        withFields(r, {
          characters: [
            ...words(r.fields.characters).filter((id) => id !== c.id),
            ...(enable ? [c.id] : []),
          ].join(","),
        })
      ),
      done
    )
  const [tab, set] = useState("概览")
  const [batch, plan] = useState<string[] | null>(null)
  const runs = history(items, c),
    outputs = runs.flatMap((i) => i.outputs)
  const photos = live(c),
    refs = defaultsFor(c)
  const presets = items.filter((i) => i.kind === "preset" && !i.shelf)
  const preferred = presets.find((i) => i.id === c.fields.recommended)
  const gaps = slots.filter((k) => !photos.some((p) => slot(p) === k))
  const [all, expand] = useState(false)
  const prompts = items.filter(
    (i) =>
      i.kind === "prompt" &&
      !i.fields.fragment &&
      !i.shelf &&
      (all ||
        runs.some((r) => matchesPrompt(r, i)) ||
        c.fields["prompt." + i.id])
  )
  const save = (i: Item) => persist([i])
  const link = (i: Item) =>
    save(
      fresh(c, { ["prompt." + i.id]: c.fields["prompt." + i.id] ? "" : "1" })
    )
  const [binding, bind] = useState<Item | null>(null)
  const [profile, setProfile] = useState<Item | null>(null)
  const nav = [
    "概览",
    "原图",
    "设定图",
    "成片",
    "模型与训练",
    "提示词",
    "推荐参考",
    "创作记录",
    "已移除",
  ]
  const cards = (list: Item[]) =>
    list.map((i) => (
      <button
        key={i.id}
        className="flex min-w-0 items-center gap-3 text-left"
        onClick={() => open(i)}
      >
        {thumb(i.outputs[0] || i.photos[0])}
        <span className="grid min-w-0">
          <b className="truncate">{i.name}</b>
          <span className="ig-sub truncate">
            {i.outputs.length ? titleOf(i) : "待回填"}
          </span>
        </span>
      </button>
    ))
  const featured = runs.filter((i) =>
    i.outputs.some(
      (p) =>
        i.meta?.["star." + p.src] || Number(i.meta?.["score." + p.src]) >= 4
    )
  )
  return (
    <main className="ig-page">
      <Tools>
        <Action on={back}>
          <ArrowLeft />
          角色库
        </Action>
        <span className="ig-sub">{c.fields.group}</span>
      </Tools>
      <div className="flex flex-wrap items-center gap-4">
        <div className="h-28 w-24 overflow-hidden rounded-xl bg-muted">
          {cover(c) && (
            <Picture photo={cover(c)!} className="object-cover object-top" />
          )}
        </div>
        <div className="grid min-w-0 flex-1 gap-1">
          <Tools>
            <h2 className="text-xl font-semibold">{c.name}</h2>
            <Favorite c={c} save={save} />
          </Tools>
          <p className="ig-sub">
            {[c.fields.alias, c.fields.tags].filter(Boolean).join(" · ")}
          </p>
          <p>
            {photos.length} 张素材　{outputs.length} 张成片　{runs.length}{" "}
            次创作
          </p>
        </div>
        <Tools>
          <Action on={() => open(c)}>编辑角色</Action>
          <Action on={() => plan([])}>批量创作</Action>
          <Action active on={() => start(build(c, items))}>
            <Camera />
            开始创作
          </Action>
        </Tools>
      </div>
      <Tabs names={nav} value={tab} set={set} />
      {tab === "概览" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="ig-card">
            <b>人物档案</b>
            <p className="whitespace-pre-wrap">
              {[c.fields.age, c.fields.identity, c.note]
                .filter(Boolean)
                .join("\n") || "暂无人物描述"}
            </p>
            <b>默认参考 · {refs.length}</b>
            <Tools>
              {refs.map((p) => (
                <button
                  key={p.src}
                  title={caption(p)}
                  onClick={() => set("原图")}
                >
                  {thumb(p)}
                </button>
              ))}
              <Action on={() => set("原图")}>管理参考</Action>
            </Tools>
          </section>
          <section className="ig-card">
            <b>
              设定完整度　{slots.length - gaps.length} / {slots.length}
            </b>
            <progress
              className="w-full accent-primary"
              max={slots.length}
              value={slots.length - gaps.length}
            />
            <p className="ig-sub">
              {frames
                .map(
                  (f) =>
                    f +
                    " 缺 " +
                    gaps.filter((s) => s.startsWith(f)).length +
                    " 个角度"
                )
                .join("　")}
            </p>
            <Tools>
              <Action on={() => set("设定图")}>查看矩阵</Action>
              <Action on={() => set("模型与训练")}>
                {preferred?.name || "设置推荐模型"}
              </Action>
            </Tools>
          </section>
          <section className="ig-card">
            <b>最近创作</b>
            {runs.length ? cards(runs.slice(0, 3)) : "还没有创作记录"}
          </section>
          <section className="ig-card">
            <b>精选成片</b>
            {featured.length
              ? cards(featured.slice(0, 3))
              : "收藏或评为四星以上的成片将在这里展示"}
          </section>
        </div>
      )}
      {["原图", "设定图", "成片", "已移除"].includes(tab) && (
        <Assets key={tab} {...w} tab={tab} runs={runs} plan={plan} />
      )}
      {tab === "创作记录" && (
        <Gallery
          tiles={runs.map((item) => ({
            item,
            id: item.id,
            title: item.name,
            photo: item.outputs[0] || item.photos[0],
            info: titleOf(item),
            badge: item.outputs.length
              ? item.outputs.length + " 张成片"
              : "待回填",
            search: Object.values(item.fields).join(" "),
            footer: <Action on={() => applyItem(item)}>复用输入</Action>,
          }))}
          open={(v) => open(v.item)}
          empty="还没有创作记录"
          actions={(v, clear) => (
            <Action
              on={() =>
                persist(
                  v.map((t) => ({ ...t.item, shelf: "archive" })),
                  clear
                )
              }
            >
              归档
            </Action>
          )}
        />
      )}
      {tab === "推荐参考" && (
        <Gallery
          open={(t) => open(t.item)}
          actions={(selected, clear) => {
            const list = selected.map((t) => t.item)
            return (
              <>
                <Action on={() => recommend(list, true, clear)}>
                  批量推荐
                </Action>
                <Action on={() => recommend(list, false, clear)}>
                  取消所选推荐
                </Action>
                <Action
                  active
                  on={() =>
                    start(
                      apply(
                        build(c, items),
                        list.length === 1 ? list[0] : makeSet(list),
                        items
                      )
                    )
                  }
                >
                  组合创作
                </Action>
              </>
            )
          }}
          tiles={references(items)
            .filter((r) => !isIdentity(r))
            .sort(
              (a, b) => Number(recommended(b, c)) - Number(recommended(a, c))
            )
            .map((r) => ({
              id: r.id,
              title: r.name,
              photo: r.photos[0],
              badge: recommended(r, c)
                ? "已推荐"
                : group(r)
                  ? "参考组合"
                  : purpose(r.photos[0]),
              info: r.fields.tags,
              item: r,
              footer: (
                <>
                  <Action on={() => recommend([r], !recommended(r, c))}>
                    {recommended(r, c) ? "取消推荐" : "推荐"}
                  </Action>
                  <Action on={() => start(apply(build(c, items), r, items))}>
                    创作
                  </Action>
                  <Action on={() => open(r)}>详情</Action>
                </>
              ),
            }))}
        />
      )}
      {tab === "提示词" && (
        <>
          <Tools>
            <Action active={!all} on={() => expand(false)}>
              关联与使用过的提示词
            </Action>
            <Action active={all} on={() => expand(true)}>
              全部提示词
            </Action>
          </Tools>
          <Gallery
            tiles={prompts.map((item) => {
              const matches = runs.filter((i) => matchesPrompt(i, item))
              return {
                id: item.id,
                item,
                title: item.name,
                info: matches.length + " 次创作 · v" + promptVersion(item),
                search: item.fields.prompt,
                photo: matches.find((i) => i.outputs.length)?.outputs[0],
                content: (
                  <p className="line-clamp-6 p-4 text-xs">
                    {item.fields.prompt}
                  </p>
                ),
                footer: (
                  <>
                    <Action on={() => link(item)}>
                      {c.fields["prompt." + item.id] ? "取消固定" : "固定"}
                    </Action>
                    <Action on={() => start(build(c, items, undefined, item))}>
                      创作
                    </Action>
                  </>
                ),
              }
            })}
            placeholder="搜索提示词"
            open={(v) => open(v.item)}
            empty="暂无关联，切换到全部提示词即可固定"
            actions={(v, clear) => (
              <Action
                on={() =>
                  persist(
                    [
                      fresh(
                        c,
                        Object.fromEntries(
                          v.map((t) => ["prompt." + t.id, "1"])
                        )
                      ),
                    ],
                    clear
                  )
                }
              >
                批量固定
              </Action>
            )}
          />
        </>
      )}
      {tab === "模型与训练" && (
        <>
          <Tools>
            <b>模型配置</b>
            <Action on={() => open(blank("preset"))}>新建预设</Action>
          </Tools>
          <div className="iw-grid">
            {presets.map((p) => {
              const f = p.fields
              return (
                <section key={p.id} className="ig-card">
                  <strong>{p.name}</strong>
                  <span className="ig-sub">
                    {f.model} ·{" "}
                    {runs.filter((i) => i.fields.preset === p.id).length} 次创作
                  </span>
                  <span className="line-clamp-2 text-xs" title={f.lora}>
                    {[f.lora, f.weight, f.steps && f.steps + " 步", f.size]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  <Tools>
                    {p.fields.characters?.split(",").includes(c.id) && (
                      <span className="text-primary">推荐搭配</span>
                    )}
                    <Action on={() => open(p)}>预设详情</Action>
                    <Action on={() => setProfile(p)}>角色参数</Action>
                    <Action on={() => bind(p)}>
                      参考 {defaultsFor(c, p.id).length}
                    </Action>
                  </Tools>
                  <Tools>
                    <Action
                      active={p === preferred}
                      on={() =>
                        save(
                          fresh(c, {
                            recommended: p === preferred ? "" : p.id,
                          })
                        )
                      }
                    >
                      {p === preferred ? "已推荐" : "设为推荐"}
                    </Action>
                    <Action on={() => start(build(c, items, p))}>创作</Action>
                  </Tools>
                </section>
              )
            })}
          </div>
          <Tools>
            <b>
              训练集 ·{" "}
              {
                photos.filter((p) => p.use?.includes("训练") && available(p))
                  .length
              }{" "}
              张
            </b>
            <Action on={() => set("原图")}>管理素材</Action>
          </Tools>
          <Tools>
            {photos
              .filter((p) => p.use?.includes("训练") && available(p))
              .map((p) => (
                <div key={p.src}>
                  {thumb(p)}
                  <small>{p.dataSet || "默认"}</small>
                </div>
              ))}
          </Tools>
          <Tools>
            <Action
              on={() => {
                location.hash = "training/" + c.id
              }}
            >
              查看模型训练
            </Action>
            <Action
              on={() =>
                w.train?.(
                  photos.filter(available).map((p) => ({ ...p, origin: c.id }))
                )
              }
            >
              从角色素材建集
            </Action>
          </Tools>
        </>
      )}
      {profile && (
        <EditFields
          title={profile.name + " · 角色专属配置"}
          initial={c.fields}
          fields={{
            ["params." + profile.id]: "专属参数或补充要求",
            ["identity." + profile.id]: "专属人物描述",
            ["negative." + profile.id]: "专属负面提示词",
          }}
          close={() => setProfile(null)}
          submit={(f) => save(fresh(c, f))}
        />
      )}
      {binding && (
        <Modal title={binding.name + " · 专属参考"} close={() => bind(null)}>
          <Tools>
            <Action
              on={() =>
                persist([fresh(c, { ["refs." + binding.id]: "" })], () =>
                  bind(null)
                )
              }
            >
              恢复通用参考
            </Action>
            <Action
              on={() =>
                persist([fresh(c, { ["refs." + binding.id]: "none" })], () =>
                  bind(null)
                )
              }
            >
              不使用参考
            </Action>
          </Tools>
          <Gallery
            tiles={photos.filter(available).map((photo) => ({
              id: photo.src,
              photo,
              title: caption(photo),
              badge: defaultsFor(c, binding.id).some((p) => p.src === photo.src)
                ? "当前使用"
                : "",
            }))}
            actions={(v) => (
              <Action
                on={() =>
                  persist(
                    [
                      fresh(c, {
                        ["refs." + binding.id]: v.map((t) => t.id).join(","),
                      }),
                    ],
                    () => bind(null)
                  )
                }
              >
                替换专属参考
              </Action>
            )}
          />
        </Modal>
      )}
      {batch && (
        <Batch
          {...w}
          characters={[c]}
          missing={batch}
          close={() => plan(null)}
        />
      )}
    </main>
  )
}

const attrs = {
  role: ["分类", ...subjects],
  angle: ["角度", ...angles],
  age: "年龄",
  look: "服装与造型",
  expression: "表情",
  hair: "发型",
  makeup: "妆容",
  pose: "姿态",
  rank: "参考顺序（数字越小越靠前）",
  dataSet: "训练集与版本",
  memo: "标注与备注",
  rating: ["评分", "1", "2", "3", "4", "5"],
}
type Asset = Tile & {
  photo: Photo
  rating: string
  favorite: string
  item?: Item
}
function Assets(
  w: DetailProps & { tab: string; runs: Item[]; plan: (s: string[]) => void }
) {
  const { tab, c, items, persist, open, start, applyItem, runs, plan } = w
  const result = tab === "成片",
    setting = tab === "设定图",
    removed = tab === "已移除"
  const [filter, set] = useState("全部")
  const [mode, change] = useState(setting ? "设定矩阵" : "图库")
  const [cells, mark] = useState<string[]>([])

  const [editing, edit] = useState<Asset[]>([])
  const [library, pick] = useState(false)
  const [status, tell] = useState("")
  const [drag, hover] = useState(false)
  const upload = useRef<HTMLInputElement>(null),
    folder = useRef<HTMLInputElement>(null)
  const selected = live(c).filter((p) =>
    setting ? p.role !== "原图" : p.role === "原图"
  )
  const tiles: Asset[] = result
    ? runs.flatMap((item) =>
        item.outputs.map((photo, index) => {
          const rating = item.meta?.["score." + photo.src] || "",
            favorite = item.meta?.["star." + photo.src] || ""
          return {
            item,
            photo,
            id: item.id + "-" + index,
            title: item.name,
            info: titleOf(item),
            search: [
              ...Object.values(item.fields),
              ...item.photos.map(caption),
              item.note,
            ].join(" "),
            rating,
            favorite,
            badge: [favorite && "收藏", rating && rating + " 星"]
              .filter(Boolean)
              .join(" · "),
          }
        })
      )
    : (removed ? c.photos.filter((p) => p.removed) : selected).map((photo) => ({
        id: photo.src,
        photo,
        title: photo.detail || photo.role,
        info: caption({ ...photo, detail: "" }),
        rating: photo.rating || "",
        favorite: photo.favorite || "",
        badge: [
          photo.preferred && "首选",
          photo.favorite && "收藏",
          photo.rating && photo.rating + " 星",
          photo.use,
        ]
          .filter(Boolean)
          .join(" · "),
      }))
  const tags = (t: Asset) =>
    [
      t.photo.angle ? slot(t.photo) : "",
      t.favorite && "收藏",
      t.rating && t.rating + " 星",
      ...split(t.photo.use),
      t.photo.age,
      t.photo.angle,
      t.photo.role,
      t.photo.look,
      t.photo.dataSet,
      t.item?.fields.presetName,
      t.item?.fields.model,
      t.item?.fields.promptName,
      t.item?.fields.weight,
    ].filter(Boolean) as string[]
  const filters = unique(["全部", ...tiles.flatMap(tags)])
  const shown = tiles.filter(
    (t) =>
      !filters.includes(filter) || filter === "全部" || tags(t).includes(filter)
  )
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
  function rate(list: Asset[], field: "star" | "score", value: string) {
    if (!result)
      return update(list, (p) => ({
        ...p,
        [field === "star" ? "favorite" : "rating"]: value,
      }))
    persist(
      [...new Set(list.map((t) => t.item!))].map((i) => ({
        ...i,
        meta: {
          ...i.meta,
          ...Object.fromEntries(
            list
              .filter((t) => t.item === i)
              .map((t) => [field + "." + t.photo.src, value])
          ),
        },
      }))
    )
  }
  function add(photos: Photo[], done?: () => void) {
    const [role, angle] =
      cells.length === 1
        ? cells[0].split(" · ")
        : [setting ? "造型" : "原图", ""]
    const existing = new Set(live(c).map((p) => p.src))
    const fresh = photoSet(photos)
      .filter((p) => !existing.has(p.src))
      .map((p) => ({ ...p, role, angle, removed: "", use: "" }))
    if (!fresh.length) {
      tell("图片都已在角色库中，已跳过重复项")
      done?.()
      return
    }
    persist([{ ...c, photos: photoSet([...fresh, ...c.photos]) }], () => {
      tell(
        "已加入 " +
          fresh.length +
          " 张，跳过重复 " +
          (photos.length - fresh.length) +
          " 张"
      )
      mark([])
      change("图库")
      done?.()
    })
  }
  async function files(input: FileList | null) {
    const list = Array.from(input || []).filter((f) =>
      /image\/(jpeg|png|webp)/.test(f.type)
    )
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
  function actions(v: Asset[], clear: () => void) {
    if (removed)
      return (
        <Action on={() => update(v, (p) => ({ ...p, removed: "" }), clear)}>
          恢复
        </Action>
      )
    const first = v[0],
      fav = v.every((t) => t.favorite)
    return (
      <>
        {v.length === 1 && (
          <Action
            on={() => {
              const photo = first.photo
              persist(
                [
                  {
                    ...fresh(c, { cover: photo.src }),
                    outputs: first.item
                      ? [{ ...photo, role: "封面", origin: first.item.id }]
                      : [],
                  },
                ],
                clear
              )
            }}
          >
            设为封面
          </Action>
        )}
        <Action on={() => rate(v, "star", fav ? "" : "1")}>
          {fav ? "取消收藏" : "收藏"}
        </Action>
        <Action
          on={() =>
            w.train?.(
              v.map((t) => ({ ...t.photo, origin: t.item?.id || c.id }))
            )
          }
        >
          加入训练集
        </Action>
        <Action on={() => edit(v)}>{result ? "评分" : "编辑标注"}</Action>
        {result ? (
          <>
            <Action on={() => addSettings(v, clear)}>转为设定图</Action>
            {v.length === 1 && (
              <>
                <Action on={() => open(first.item!)}>查看记录</Action>
                <Action on={() => applyItem(first.item!, first.photo)}>
                  继续创作
                </Action>
              </>
            )}
          </>
        ) : (
          <>
            {["身份", "体型", "训练", "排除"].map((k) => {
              const has = v.every((t) => t.photo.use?.includes(k))
              return (
                <Action
                  key={k}
                  on={() =>
                    update(v, (p) => ({
                      ...p,
                      use: unique([
                        ...split(p.use).filter(
                          (u) =>
                            u !== k && (has || (k !== "排除" && u !== "排除"))
                        ),
                        has ? "" : k,
                      ]).join(","),
                    }))
                  }
                >
                  {has ? "取消" : ""}
                  {k}
                  {k === "训练" ? "素材" : k === "排除" ? "使用" : "参考"}
                </Action>
              )
            })}
            {setting && v.length === 1 && (
              <Action
                on={() =>
                  persist(
                    [
                      {
                        ...c,
                        photos: c.photos.map((p) =>
                          slot(p) === slot(first.photo)
                            ? { ...p, preferred: p === first.photo ? "1" : "" }
                            : p
                        ),
                      },
                    ],
                    clear
                  )
                }
              >
                设为首选
              </Action>
            )}
            <Action
              on={() => update(v, (p) => ({ ...p, removed: "1" }), clear)}
            >
              移除
            </Action>
          </>
        )}
        <Action
          active
          disabled={v.some((t) => !available(t.photo))}
          on={() =>
            start({
              ...build(c, items),
              photos: v.map((t) => ({
                ...t.photo,
                role: result ? "上一步成片" : t.photo.role,
                origin: t.item?.id || t.photo.origin || c.id,
              })),
            })
          }
        >
          选图创作
        </Action>
      </>
    )
  }
  function addSettings(v: Asset[], clear: () => void) {
    const ps = v.map((t) => {
      const [role, angle] = (t.item?.fields.setting || "造型").split(" · ")
      return { ...t.photo, role, angle, origin: t.item!.id }
    })
    persist(
      [{ ...c, photos: photoSet([...live(c), ...ps, ...c.photos]) }],
      clear
    )
  }
  return (
    <div
      className="ig-wrap"
      style={{ outline: drag ? "2px dashed var(--primary)" : "" }}
      onDragOver={(e) => {
        if (!result && !removed) {
          e.preventDefault()
          hover(true)
        }
      }}
      onDragLeave={() => hover(false)}
      onDrop={(e) => {
        e.preventDefault()
        hover(false)
        if (!result && !removed) void files(e.dataTransfer.files)
      }}
    >
      {!result && !removed && (
        <Tools>
          {setting && (
            <Choose
              label="设定视图"
              value={mode}
              change={(v) => {
                change(v)
                set("全部")
                mark([])
              }}
              options={["设定矩阵", "图库"]}
            />
          )}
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
          <Action
            active
            disabled={cells.length > 1}
            on={() => upload.current?.click()}
          >
            <Plus />
            上传图片
          </Action>
          <Action
            disabled={cells.length > 1}
            on={() => folder.current?.click()}
          >
            导入文件夹
          </Action>
          <MediaPicker
            disabled={cells.length > 1}
            role={setting ? "造型" : "原图"}
            add={add}
          />
          <Action disabled={cells.length > 1} on={() => pick(true)}>
            从参考库选择
          </Action>
          <span className="ig-sub">{status || "支持拖放和自动去重"}</span>
        </Tools>
      )}
      {mode === "设定矩阵" ? (
        <>
          <Tools>
            {cells.length ? cells.join("、") : "选择空位上传或创建补图任务"}
            <Action disabled={!cells.length} on={() => plan(cells)}>
              批量补图
            </Action>
            <Action
              on={() =>
                mark(slots.filter((s) => !selected.some((p) => slot(p) === s)))
              }
            >
              选择全部缺失
            </Action>
            <Action on={() => mark([])}>清空</Action>
          </Tools>
          <div className="overflow-auto">
            <div className="ig-matrix">
              <span />
              {angles.map((a) => (
                <span key={a}>{a}</span>
              ))}
              {frames.map((f) => (
                <Fragment key={f}>
                  <b>{f}</b>
                  {angles.map((a) => {
                    const key = f + " · " + a,
                      ps = selected.filter((p) => slot(p) === key),
                      p = ps.find((p) => p.preferred) || ps[0]
                    return (
                      <button
                        key={a}
                        aria-label={key}
                        aria-pressed={cells.includes(key)}
                        onClick={() => {
                          if (p) {
                            set(key)
                            change("图库")
                            mark([])
                          } else
                            mark(
                              cells.includes(key)
                                ? cells.filter((k) => k !== key)
                                : [...cells, key]
                            )
                        }}
                      >
                        {p ? (
                          <>
                            <Picture photo={p} className="object-cover" />
                            <small className="absolute right-1 bottom-1 rounded bg-black/60 px-2 text-white">
                              {ps.length}
                            </small>
                          </>
                        ) : cells.includes(key) ? (
                          "已选"
                        ) : (
                          "＋"
                        )}
                      </button>
                    )
                  })}
                </Fragment>
              ))}
            </div>
          </div>
          <p className="ig-sub">
            其余设定 {selected.filter((p) => !slots.includes(slot(p))).length}{" "}
            张，可切换图库查看
          </p>
        </>
      ) : (
        <Gallery
          key={filter}
          tiles={shown}
          actions={actions}
          tools={
            <Choose
              label="筛选"
              options={filters}
              value={filters.includes(filter) ? filter : "全部"}
              change={set}
            />
          }
          empty={
            removed
              ? "没有已移除的素材"
              : result
                ? "尚未回填成片"
                : "暂无素材，可拖放图片到这里"
          }
          previewActions={(t, close) => (
            <>
              {result ? (
                <>
                  <Action
                    on={() => {
                      close()
                      open(t.item!)
                    }}
                  >
                    查看记录
                  </Action>
                  <Action on={() => applyItem(t.item!, t.photo)}>
                    继续创作
                  </Action>
                </>
              ) : (
                !removed && (
                  <Action
                    on={() => {
                      close()
                      edit([t])
                    }}
                  >
                    编辑标注
                  </Action>
                )
              )}
            </>
          )}
        />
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
      {!!editing.length && (
        <EditFields
          title={"编辑 " + editing.length + " 张图片"}
          close={() => edit([])}
          fields={result ? { rating: attrs.rating } : attrs}
          initial={
            editing.length === 1
              ? { ...editing[0].photo, rating: editing[0].rating }
              : {}
          }
          submit={(values) =>
            result
              ? rate(editing, "score", values.rating)
              : update(editing, (p) => ({
                  ...p,
                  ...values,
                  role: values.role || p.role,
                }))
          }
        />
      )}
    </div>
  )
}
