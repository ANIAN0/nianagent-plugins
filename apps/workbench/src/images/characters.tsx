import { references } from "./reference-model"
import { byTime, field } from "./creation"
import { MediaPicker } from "./media-picker"
import { useState, useRef } from "react"
import { ArrowLeft, Camera, Plus } from "lucide-react"
import { DropdownMenuItem } from "@/ui/dropdown-menu"
import { Button } from "@/ui/button"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/ui/alert-dialog"
import { Input } from "@/ui/input"
import { Choose, Picture } from "./controls"
import { Action, Tools, Gallery, Modal, EditFields, type Tile } from "./gallery"
import { apply } from "./studio"
import {
  blank,
  caption,
  defaultsFor,
  settingTags,
  photoTags,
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
    i.fields.model || i.fields.presetName || i.fields.provider || "未记录模型",
    i.fields.seed && "Seed " + i.fields.seed,
  ]
    .filter(Boolean)
    .join(" · ")
const promptOf = (i: Item) =>
  (i.fields.resolved || renderPrompt(i.fields)).trim()
function creationKey(i: Item) {
  const inputs = i.photos
    .filter((p) => !p.disabled)
    .map((p) => JSON.stringify([p.src, p.crop || ""]))
    .sort()
  const prompt = promptOf(i)
  const negative = (i.fields.negative || "").trim()
  return JSON.stringify([
    inputs,
    prompt,
    negative,
    !inputs.length && !prompt && !negative ? i.id : "",
  ])
}
function creations(runs: Item[]) {
  const groups = new Map<string, Item[]>()
  for (const run of [...runs].sort((a, b) => byTime(b) - byTime(a))) {
    const key = creationKey(run)
    const group = groups.get(key)
    if (group) group.push(run)
    else groups.set(key, [run])
  }
  return [...groups.values()].map((attempts) => {
    const first = attempts[0]
    const outputs = attempts.flatMap((i) => i.outputs)
    const tags = unique(attempts.flatMap((i) => split(i.meta?.creationTags)))
    return {
      id: first.id,
      attempts,
      tags,
      badge: tags.join(" · "),
      photo: outputs[0] || first.photos.find((p) => !p.disabled),
      title: field(first, "scene") || first.fields.promptName || first.name,
      info: attempts.length + " 次尝试 · " + outputs.length + " 个成片",
      search: [
        promptOf(first),
        first.fields.negative,
        ...attempts.flatMap((i) => [i.name, titleOf(i)]),
      ].join(" "),
    }
  })
}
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
export function addCharacterSettings(c: Item, outputs: Photo[]): Item {
  const ids = new Set(outputs.map((p) => p.src))
  return {
    ...c,
    photos: photoSet([
      ...outputs.map((p) => ({ ...p, role: "设定图" })),
      ...c.photos.map((p) =>
        ids.has(p.src)
          ? { ...p, role: "设定图", removed: "", tags: photoTags(p).join(",") }
          : p
      ),
    ]),
  }
}
function photoSet(list: Photo[]) {
  return Array.from(new Map(list.map((p) => [p.src, p])).values())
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
        names={["全部角色", "有原图", "有设定图", "有模型"]}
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
              <Action on={() => edit(cs)}>编辑标签</Action>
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
            title="编辑角色标签"
            fields={{ tags: "标签（替换，逗号分隔）" }}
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
}: Workspace & { characters: Item[]; close: () => void }) {
  const [ids, set] = useState<string[]>([])
  const [weights, weight] = useState("")
  const [count, num] = useState("1")
  const [preset, model] = useState("")
  const prompts = items.filter(
    (i) =>
      i.kind === "prompt" && !i.fields.fragment && !!i.fields.prompt && !i.shelf
  )
  const models = items.filter((i) => i.kind === "preset" && !i.shelf)
  const ws = weights.trim() ? unique(split(weights)) : [""]
  const total = characters.length * ids.length * ws.length
  const jobs =
    total <= 200
      ? characters.flatMap((c) =>
          ids.flatMap((key) =>
            ws.map((w) => {
              const draft = build(
                c,
                items,
                models.find((v) => v.id === preset),
                prompts.find((v) => v.id === key)
              )
              const f: Fields = {
                ...draft.fields,
                count,
                stage: "批量生成",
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
    <Modal title="批量创作" close={close}>
      <p>{characters.map((c) => c.name).join("、")}</p>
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

type Removal = {
  title: string
  description: string
  action: string
  confirm: () => void
}
function ConfirmRemoval({
  request,
  close,
}: {
  request: Removal
  close: () => void
}) {
  return (
    <AlertDialog
      open
      onOpenChange={(next) => {
        if (!next) close()
      }}
    >
      <AlertDialogContent size="sm" className="w-[calc(100vw-2rem)]">
        <AlertDialogHeader className="min-w-0">
          <AlertDialogTitle className="max-w-full wrap-anywhere">
            {request.title}
          </AlertDialogTitle>
          <AlertDialogDescription>{request.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={request.confirm}>
            {request.action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
const selectionKey = (v: Tile[]) => JSON.stringify(v.map((t) => t.id))
type Creation = ReturnType<typeof creations>[number]
function CreationGallery({
  groups,
  visit,
  persist,
  trash,
}: {
  groups: Creation[]
  visit: (id: string) => void
  persist: Workspace["persist"]
  trash: (runs: Item[], count: number, clear: () => void) => void
}) {
  const [tagging, tag] = useState("")
  const [filter, setFilter] = useState("全部")
  const tags = unique(groups.flatMap((g) => g.tags))
  const active = tags.includes(filter) ? filter : "全部"
  return (
    <Gallery
      key={active}
      tiles={
        active === "全部"
          ? groups
          : groups.filter((g) => g.tags.includes(active))
      }
      open={(g) => visit(g.id)}
      openLabel="查看创作"
      size={222}
      placeholder="搜索创作、标签、提示词或模型"
      empty="还没有创作"
      tools={
        tags.length > 0 && (
          <Choose
            label="按标签筛选"
            options={["全部", ...tags]}
            value={active}
            change={setFilter}
          />
        )
      }
      removal={{
        label: "删除创作",
        request: (v, clear) =>
          trash(
            v.flatMap((g) => g.attempts),
            v.length,
            clear
          ),
      }}
      actions={(v) => (
        <>
          <Action
            active={tagging === selectionKey(v)}
            on={() => tag(tagging === selectionKey(v) ? "" : selectionKey(v))}
          >
            编辑标签
          </Action>
          {v.length === 1 && (
            <Action on={() => visit(v[0].id)}>查看创作</Action>
          )}
        </>
      )}
      photoMenu={(v, _clear, compact) =>
        !compact && (
          <DropdownMenuItem onClick={() => tag(selectionKey(v))}>
            编辑标签
          </DropdownMenuItem>
        )
      }
      selectionPanel={(v) =>
        tagging === selectionKey(v) && (
          <TagEditor
            key={tagging}
            rows={v.map((g) => g.tags)}
            suggestions={tags}
            close={() => tag("")}
            save={(add, del) =>
              persist(
                v.flatMap((g) => {
                  const creationTags = unique([
                    ...g.tags.filter((name) => !del.has(name)),
                    ...add,
                  ]).join(",")
                  return g.attempts.map((i) => ({
                    ...i,
                    meta: { ...i.meta, creationTags },
                  }))
                }),
                () => tag("")
              )
            }
          />
        )
      }
    />
  )
}

type DetailProps = Workspace & { c: Item; back: () => void }
function Detail(w: DetailProps) {
  const { c, items, back, open, start, applyItem } = w
  const [focus, preview] = useState<Photo | null>(null)
  const [tab, set] = useState("设定图")
  const [selected, select] = useState("")
  const [removing, remove] = useState<Removal | null>(null)
  const photos = live(c),
    runs = history(items, c)
  const groups = creations(runs)
  const group = groups.find((g) => g.attempts.some((i) => i.id === selected))
  const first = group?.attempts[0]
  const counts = {
    原图: photos.filter((p) => p.role === "原图").length,
    设定图: photos.filter((p) => p.role !== "原图").length,
    创作: groups.length,
    成片: runs.reduce((n, i) => n + i.outputs.length, 0),
  }
  function visit(name: string, id = "") {
    set(name)
    select(id)
  }
  const viewCreation = (i: Item) => visit("创作", i.id)
  function trash(list: Item[], count: number, clear: () => void) {
    const outputs = list.reduce((n, i) => n + i.outputs.length, 0)
    remove({
      title: count ? "删除 " + count + " 个创作？" : "删除这次尝试？",
      description:
        list.length +
        " 次尝试及其 " +
        outputs +
        " 个成片将移入回收站，可恢复。媒体库原件保留。",
      action: "移入回收站",
      confirm: () =>
        w.persist(
          list.map((i) => ({
            ...i,
            previousShelf: i.shelf,
            shelf: "trash" as const,
          })),
          clear
        ),
    })
  }
  return (
    <main className="ig-page">
      <Tools>
        <Action on={back}>
          <ArrowLeft />
          角色库
        </Action>
      </Tools>
      <div className="flex flex-wrap items-center gap-4">
        <div className="h-28 w-24 overflow-hidden rounded-xl bg-muted">
          {cover(c) && (
            <Picture photo={cover(c)!} className="object-cover object-top" />
          )}
        </div>
        <div className="grid min-w-40 flex-1 gap-1">
          <h2 className="text-xl font-semibold">{c.name}</h2>
          <p className="line-clamp-3 whitespace-pre-wrap">
            {[c.fields.identity, c.note].filter(Boolean).join(" · ")}
          </p>
          <p className="ig-sub">{c.fields.tags}</p>
        </div>
        <Tools>
          <Action on={() => open(c)}>编辑角色</Action>
          <Action active on={() => start(build(c, items))}>
            <Camera />
            开始创作
          </Action>
        </Tools>
      </div>
      <div className="ig-tabs">
        {Object.entries(counts).map(([name, count]) => (
          <button
            key={name}
            aria-pressed={tab === name}
            onClick={() => visit(name)}
          >
            {name} <span className="tabular-nums">{count}</span>
          </button>
        ))}
      </div>
      {tab !== "创作" ? (
        <Assets
          key={tab}
          {...w}
          tab={tab}
          runs={runs}
          viewCreation={viewCreation}
        />
      ) : !group || !first ? (
        <CreationGallery
          groups={groups}
          visit={select}
          persist={w.persist}
          trash={trash}
        />
      ) : (
        <>
          <Tools>
            <Action on={() => select("")}>
              <ArrowLeft />
              全部创作
            </Action>
            <strong className="min-w-0 flex-1">{group.title}</strong>
            <Action active on={() => applyItem(first)}>
              再试一次
            </Action>
          </Tools>
          <section className="ig-card">
            {first.photos.some((p) => !p.disabled) && (
              <Tools>
                {first.photos
                  .filter((p) => !p.disabled)
                  .map((p, n) => (
                    <button
                      key={n}
                      title={caption(p)}
                      onClick={() => preview(p)}
                    >
                      {thumb(p)}
                    </button>
                  ))}
              </Tools>
            )}
            <p className="whitespace-pre-wrap">
              {promptOf(first) || "未记录提示词"}
            </p>
            {first.fields.negative && (
              <details>
                <summary>负面提示词</summary>
                {first.fields.negative}
              </details>
            )}
          </section>
          <Tools>
            <b>{group.info}</b>
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive"
              onClick={() => trash(group.attempts, 1, () => select(""))}
            >
              删除创作
            </Button>
          </Tools>
          <div className="flex gap-2 overflow-x-auto">
            {group.attempts.map((i, n) => (
              <div key={i.id} className="ig-card shrink-0">
                <button
                  className="grid gap-1 text-left"
                  onClick={() => open(i)}
                >
                  <b>
                    尝试 {group.attempts.length - n} · {titleOf(i)}
                  </b>
                  <span className="ig-sub">
                    {new Date(byTime(i)).toLocaleString()} ·{" "}
                    {i.outputs.length ? i.outputs.length + " 个成片" : "待回填"}
                  </span>
                </button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="justify-self-end text-destructive"
                  onClick={() =>
                    trash([i], 0, () =>
                      select(
                        group.attempts.find((a) => a.id !== i.id)?.id || ""
                      )
                    )
                  }
                >
                  删除尝试
                </Button>
              </div>
            ))}
          </div>
          <Assets key={group.id} {...w} tab="成片" runs={group.attempts} />
        </>
      )}
      {removing && (
        <ConfirmRemoval request={removing} close={() => remove(null)} />
      )}
      {focus && (
        <Modal title={focus.detail || focus.role} close={() => preview(null)}>
          <div className="h-[68vh]">
            <Picture full photo={focus} className="object-contain" />
          </div>
        </Modal>
      )}
    </main>
  )
}

type Asset = Tile & { photo: Photo; item?: Item }

function Assets(
  w: DetailProps & {
    tab: string
    runs: Item[]
    viewCreation?: (i: Item) => void
  }
) {
  const { tab, c, items, persist, open, runs, viewCreation } = w
  const result = tab === "成片",
    setting = tab === "设定图"
  const [filter, set] = useState("全部")
  const [tagging, tag] = useState("")
  const [removing, remove] = useState<Removal | null>(null)
  const importRole = setting ? "设定图" : "原图"
  const [library, pick] = useState(false)
  const [status, tell] = useState("")
  const [drag, hover] = useState(false)
  const upload = useRef<HTMLInputElement>(null),
    folder = useRef<HTMLInputElement>(null)
  const selected = live(c).filter((p) =>
    setting ? p.role !== "原图" : p.role === "原图"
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
            search: [
              ...Object.values(item.fields),
              ...item.photos.map(caption),
              item.note,
            ].join(" "),
          }
        })
      )
    : selected.map((photo) => ({
        id: photo.src,
        photo,
        title: photo.detail || (photo.role === "原图" ? "原图" : "设定图"),
        info: photoTags(photo).join(" · "),
      }))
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
    else open(t.item!)
  }
  const inspectLabel = viewCreation ? "查看所属创作" : "查看尝试"
  function photoMenu(v: Asset[], clear: () => void, compact: boolean) {
    return (
      <>
        {result && v.length === 1 && (
          <DropdownMenuItem onClick={() => inspect(v[0])}>
            {inspectLabel}
          </DropdownMenuItem>
        )}
        {!compact && (
          <>
            <DropdownMenuItem onClick={() => tag(selectionKey(v))}>
              编辑标签
            </DropdownMenuItem>
            {result ? (
              <DropdownMenuItem onClick={() => addSettings(v, clear)}>
                加入设定图
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem onClick={() => move(v, clear)}>
                移至{destination}
              </DropdownMenuItem>
            )}
          </>
        )}
        {v.length === 1 && (
          <DropdownMenuItem onClick={() => coverWith(v[0], clear)}>
            设为封面
          </DropdownMenuItem>
        )}
      </>
    )
  }
  function actions(v: Asset[], clear: () => void) {
    return (
      <>
        <Action
          active={tagging === selectionKey(v)}
          on={() => tag(tagging === selectionKey(v) ? "" : selectionKey(v))}
        >
          编辑标签
        </Action>
        {result ? (
          <Action on={() => addSettings(v, clear)}>加入设定图</Action>
        ) : (
          <Action on={() => move(v, clear)}>移至{destination}</Action>
        )}
        {result && v.length === 1 && (
          <Action on={() => inspect(v[0])}>{inspectLabel}</Action>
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
      changes.set(run.id, next)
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
                  <Action
                    on={() => {
                      close()
                      inspect(t)
                    }}
                  >
                    {inspectLabel}
                  </Action>
                  <Action on={() => addSettings([t], close)}>加入设定图</Action>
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
    </div>
  )
}

function TagEditor({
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
