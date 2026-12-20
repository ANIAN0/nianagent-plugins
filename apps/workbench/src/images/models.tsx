import { checkWeights } from "./client"
import { useState, useRef } from "react"
import {
  Boxes,
  Server,
  Layers as LayersIcon,
  Star,
  ArrowLeft,
  Camera,
} from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Tools, Gallery, Modal, Action } from "./gallery"
import { Choose, Picture, Field } from "./controls"
import { Tabs, FieldsGrid, Select, Checks, Layers } from "./model-fields"
import { Compare, Lab, Diff } from "./model-lab"
import { Evaluation } from "./prompts"
import { blank, providers, type Item, type Photo, type Fields } from "./model"
import {
  assets,
  types,
  unique,
  decode,
  ids,
  issues,
  keys,
  layer,
  layers,
  stack,
  matches,
  presetFor,
} from "./generation"
import { references, group } from "./reference-model"
import { operation } from "./client"
import { apply } from "./studio"
import type { Workspace } from "./characters"
type Props = Workspace & {
  id: string
  visit: (id: string) => void
  problem: string
  busy: boolean
  pack: (list: Item[], results: boolean) => void
}
type W = Props & {
  act: (mode: string, list: Item[], clear?: () => void) => void
  status: Fields
  check: (list: Item[]) => void
}
const views = ["生成预设", "基础模型", "LoRA 与扩展", "运行环境", "效果对比"]
const runs = (items: Item[]) =>
  items.filter((i) => i.kind === "run" && !i.shelf)
const history = (items: Item[], r: Item) =>
  runs(items).filter((i) => matches(i.fields, r))
const results = (list: Item[]) =>
  list.flatMap((item) => item.outputs.map((photo) => ({ item, photo })))
const score = (i: Item, p: Photo) => Number(i.meta?.["score." + p.src] || 0)
function stats(list: Item[]) {
  const photos = results(list),
    scores = photos.map((t) => score(t.item, t.photo)).filter(Boolean)
  return {
    photos,
    avg: scores.length
      ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1)
      : "",
    n: scores.length,
  }
}
const changed = (i: Item, patch: Fields) => ({
  ...i,
  fields: { ...i.fields, ...patch },
})
const summary = (f: Fields) =>
  [
    f.model,
    f.checkpoint && f.checkpoint + " 步",
    f.weight && "权重 " + f.weight,
    f.seed && "Seed " + f.seed,
  ]
    .filter(Boolean)
    .join(" · ")
const clone = (r: Item) => ({
  ...r,
  id: "",
  rev: 0,
  versions: undefined,
  name: r.name + " · 副本",
  fields: { ...r.fields, star: "" },
})
const link = (r: Item) => {
  location.hash = r.kind + "/" + r.id
}
const owned = (r: Item) => !r.id.startsWith("default-")
const frames = (r: Item, items: Item[]) => {
  const list = results(history(items, r))
  return list.sort(
    (a, b) =>
      Number(b.photo.src === r.fields.cover) -
      Number(a.photo.src === r.fields.cover)
  )
}
function download(list: Item[]) {
  const blob = new Blob(
    [
      JSON.stringify(
        {
          version: 1,
          presets: list.map((i) => ({
            name: i.name,
            fields: i.fields,
            note: i.note,
          })),
        },
        null,
        2
      ),
    ],
    { type: "application/json" }
  )
  const a = document.createElement("a")
  a.href = URL.createObjectURL(blob)
  a.download = "生成预设.json"
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 3000)
}
function Batch({
  mode,
  list,
  w,
  close,
}: {
  mode: string
  list: Item[]
  w: W
  close: () => void
}) {
  const [f, set] = useState<Fields>({}),
    [preview, show] = useState(false)
  const { items, persist, busy, problem } = w
  const options = assets(items, "LoRA")
  const patch = (k: string, v: string) => set({ ...f, [k]: v })
  const [error, tell] = useState("")
  const next: Item[] = []
  const variant = mode === "生成变体"
  const editing = mode === "修改参数" || variant
  const weights = variant && ids(f.weight).length ? ids(f.weight) : [f.weight]
  for (const r of list)
    for (const weight of weights.slice(0, 201)) {
      const x = variant
        ? {
            ...clone(r),
            name: r.name + " · " + (weight ? "权重 " + weight : "变体"),
          }
        : r
      if (mode === "归档" || mode === "移入回收站")
        next.push({
          ...x,
          previousShelf: x.shelf,
          shelf: mode === "归档" ? "archive" : "trash",
        })
      else {
        const vals: Fields = { ...x.fields }
        for (const [k, v] of Object.entries({ ...f, weight }))
          if (v && k !== "replacement")
            vals[k] = [
              "tags",
              "folders",
              "characters",
              "prompts",
              "refs",
            ].includes(k)
              ? unique([...ids(vals[k]), ...ids(v)]).join(",")
              : v
        const target = options.find((i) => i.id === f.replacement)
        if (target)
          Object.assign(
            vals,
            stack(vals, [
              layer(target, weight || vals.weight),
              ...layers(vals).slice(1),
            ])
          )
        else if (vals.stack && weight)
          Object.assign(vals, stack(vals, layers(vals)))
        next.push({ ...x, fields: vals })
      }
    }
  const submit = () => {
    if (next.length > 200) return tell("一次最多 200 条")
    if (!preview) {
      show(true)
      return
    }
    for (const i of next) {
      const issue =
        i.kind === "preset" && issues(i.fields, undefined, items).errors[0]
      if (issue) return tell(i.name + " · " + issue)
    }
    persist(next, close)
  }
  return (
    <Modal title={mode + " · " + list.length + " 项"} close={close}>
      {!preview && editing && (
        <>
          <FieldsGrid
            f={f}
            set={set}
            names={{
              weight: variant ? "权重（逗号分隔）" : "权重",
              steps: "推理步数",
              cfg: "CFG",
              size: "图片尺寸",
              seed: "Seed",
              precision: "精度",
              count: "数量",
              reason: "修改说明",
            }}
          />
          <Select
            label="替换首个 LoRA"
            list={options}
            value={f.replacement}
            change={(x) => patch("replacement", x?.id || "")}
          />
        </>
      )}
      {!preview && mode === "批量整理" && (
        <FieldsGrid
          f={f}
          set={set}
          names={{
            tags: "追加标签",
            folders: "追加收藏夹",
            scene: "场景",
            state: "验证状态",
          }}
        />
      )}
      {!preview && mode === "批量关联" && (
        <>
          {[
            ["characters", "角色"],
            ["prompts", "提示词"],
            ["refs", "参考组合"],
          ].map(([k, title]) => (
            <div key={k}>
              <b>{title}</b>
              <Checks
                value={f[k]}
                list={
                  k === "refs"
                    ? references(items).filter(group)
                    : items.filter(
                        (i) =>
                          i.kind ===
                          (k === "characters" ? "character" : "prompt")
                      )
                }
                change={(s) => patch(k, s)}
              />
            </div>
          ))}
        </>
      )}
      {preview &&
        next.map((x, j) => {
          const old = list[Math.floor(j / weights.length)]
          return (
            <div className="im-box" key={j}>
              <b>{x.name}</b>
              {x.shelf
                ? "将" + mode + "，保留原件和生成快照"
                : Object.keys(x.fields)
                    .filter(
                      (k) => x.fields[k] !== old.fields[k] && k !== "stack"
                    )
                    .map((k) => (
                      <div key={k}>
                        {keys[k] || k} · {old.fields[k] || "—"} →{" "}
                        {x.fields[k] || "—"}
                      </div>
                    ))}
            </div>
          )
        })}
      <div className="ir-save">
        <span role="alert" className="mr-auto text-destructive">
          {error || problem}
        </span>
        <Action on={preview ? () => show(false) : close}>
          {preview ? "返回" : "取消"}
        </Action>
        <Action active disabled={busy} on={submit}>
          {preview ? "确认保存 " + next.length + " 项" : "预览变更"}
        </Action>
      </div>
    </Modal>
  )
}
function LinkTab({ w, r, tab }: { w: W; r: Item; tab: string }) {
  const { items, persist, start } = w
  const characters = tab === "关联角色",
    prompts = tab === "提示词",
    key = characters ? "characters" : prompts ? "prompts" : "refs"
  const list =
    characters || prompts
      ? items.filter(
          (i) =>
            i.kind === (characters ? "character" : "prompt") &&
            !i.fields.fragment
        )
      : references(items)
  const used = history(items, r)
  const [editing, edit] = useState<Item | null>(null)
  const [values, change] = useState<Fields>({})
  const [cFields, patch] = useState<Fields>({})
  const linked = ids(r.fields[key])
  return (
    <>
      <Gallery
        empty="暂无可选项"
        tiles={list.map((i) => {
          const selected = linked.includes(i.id)
          const times = used.filter((t) =>
            characters
              ? t.fields.character === i.id
              : prompts
                ? t.fields.promptId === i.id
                : t.photos.some((p) => p.setId === i.id || p.origin === i.id)
          ).length
          return {
            id: i.id,
            title: i.name,
            item: i,
            photo: i.photos[0],
            badge: selected
              ? "已推荐"
              : characters && i.fields.recommended === r.id
                ? "角色默认"
                : times
                  ? "实际使用"
                  : "",
            info: times + " 次创作",
            footer: (
              <>
                {owned(r) && (
                  <Action
                    on={() =>
                      persist([
                        changed(r, {
                          [key]: (selected
                            ? linked.filter((v) => v !== i.id)
                            : [...linked, i.id]
                          ).join(","),
                        }),
                      ])
                    }
                  >
                    {selected ? "取消推荐" : "推荐"}
                  </Action>
                )}
                <Action
                  on={() =>
                    start(apply(apply(blank("recipe"), r, items), i, items))
                  }
                >
                  创作
                </Action>
                {characters && (
                  <Action
                    on={() => {
                      edit(i)
                      change(decode<Fields>(i.fields["override." + r.id], {}))
                      patch(i.fields)
                    }}
                  >
                    专属配置
                  </Action>
                )}
              </>
            ),
          }
        })}
        open={(t) =>
          t.item.kind === "reference" ? w.open(t.item) : link(t.item)
        }
        actions={(rows, clear) => (
          <Action
            on={() =>
              persist(
                [
                  changed(r, {
                    [key]: unique([...linked, ...rows.map((t) => t.id)]).join(
                      ","
                    ),
                  }),
                ],
                clear
              )
            }
            disabled={!owned(r)}
          >
            推荐所选
          </Action>
        )}
      />
      {editing && (
        <Modal title={editing.name + " · 专属配置"} close={() => edit(null)}>
          <label>
            <input
              type="checkbox"
              checked={cFields.recommended === r.id}
              onChange={(e) =>
                patch({ ...cFields, recommended: e.target.checked ? r.id : "" })
              }
            />{" "}
            角色默认预设
          </label>
          <FieldsGrid
            f={cFields}
            set={patch}
            names={{
              ["identity." + r.id]: "身份描述",
              ["negative." + r.id]: "负面提示词",
              ["params." + r.id]: "专属参数说明",
            }}
          />
          <FieldsGrid
            f={values}
            set={change}
            names={{
              weight: "首个 LoRA 权重",
              steps: "推理步数",
              cfg: "CFG",
              size: "尺寸",
            }}
          />
          {r.fields.provider === "Colab" && (
            <details>
              <summary>角色专用 LoRA 组合</summary>
              <Layers
                items={items}
                f={{ ...r.fields, ...values }}
                set={(next) => {
                  const patch = { ...values }
                  for (const k of ["stack", "weight"]) patch[k] = next[k] || ""
                  change(patch)
                }}
              />
              {values.stack && (
                <Action
                  on={() => {
                    const a = { ...values }
                    delete a.stack
                    delete a.weight
                    change(a)
                  }}
                >
                  恢复预设组合
                </Action>
              )}
            </details>
          )}
          <b>默认身份图</b>
          <div className="flex flex-wrap gap-2">
            {editing.photos
              .filter((p) => !p.removed && !p.use?.includes("排除"))
              .map((p) => {
                const k = "refs." + r.id,
                  a = ids(cFields[k])
                return (
                  <label key={p.src}>
                    <div className="ir-thumb">
                      <Picture photo={p} className="object-cover" />
                    </div>
                    <input
                      type="checkbox"
                      checked={a.includes(p.src)}
                      onChange={(e) =>
                        patch({
                          ...cFields,
                          [k]: (e.target.checked
                            ? [...a, p.src]
                            : a.filter((v) => v !== p.src)
                          ).join(","),
                        })
                      }
                    />
                    {p.detail}
                  </label>
                )
              })}
          </div>
          <Action
            active
            on={() =>
              persist(
                [
                  changed(editing, {
                    ...cFields,
                    ["override." + r.id]: JSON.stringify(
                      Object.fromEntries(
                        Object.entries(values).filter(([, v]) => v)
                      )
                    ),
                  }),
                ],
                () => edit(null)
              )
            }
          >
            保存专属配置
          </Action>
        </Modal>
      )}
    </>
  )
}
function Outcomes({ w, list, r }: { w: W; list: Item[]; r?: Item }) {
  const [evaluation, rate] = useState<{ item: Item; photo: Photo } | null>(null)
  return (
    <>
      <Gallery
        tiles={results(list).map((t) => ({
          ...t,
          id: t.item.id + t.photo.src,
          title: t.item.fields.promptName || t.item.name,
          info: summary(t.item.fields),
          badge: score(t.item, t.photo)
            ? score(t.item, t.photo) + " ★"
            : t.item.fields.characterName,
          footer: (
            <>
              <Action on={() => rate(t)}>评价</Action>
              {r && owned(r) && (
                <Action
                  on={() => w.persist([changed(r, { cover: t.photo.src })])}
                >
                  {r.fields.cover === t.photo.src ? "当前封面" : "设为封面"}
                </Action>
              )}
              <Action on={() => w.act("实验", [t.item])}>实验</Action>
            </>
          ),
        }))}
        open={(v) => w.open(v.item)}
        empty="还没有正式成片"
        actions={(v) => (
          <>
            <Action
              active
              on={() =>
                w.act("对比", Array.from(new Set(v.map((t) => t.item))))
              }
            >
              对比所选
            </Action>
            <Action
              on={() => w.pack(Array.from(new Set(v.map((t) => t.item))), true)}
            >
              导出成片
            </Action>
          </>
        )}
      />
      {evaluation && (
        <Evaluation
          {...evaluation}
          persist={w.persist}
          close={() => rate(null)}
        />
      )}
    </>
  )
}
function Detail({ r, w }: { r: Item; w: W }) {
  const { items, open, visit, act, applyItem } = w
  const [tab, set] = useState("概览")
  const f = r.fields,
    preset = r.kind === "preset",
    adapter = f.type === "LoRA",
    env = f.type === "运行环境"
  const list = history(items, r),
    all = frames(r, items),
    { avg, n } = stats(list)
  const [at, choose] = useState(0)
  const hero = all[at] || all[0]
  const versions = r.versions || []
  const [version, v] = useState(Math.max(0, versions.length - 2))
  const versionItem = (a: Fields) => ({
    ...r,
    name: a._name,
    note: a._note,
    fields: Object.fromEntries(
      Object.entries(a).filter(([k]) => !k.startsWith("_"))
    ),
    rev: Number(a._rev),
  })
  const related = items.filter(
    (i) => i.kind === "preset" && matches(i.fields, r)
  )
  const peers = assets(items, "LoRA")
    .filter(
      (i) => i.fields.series === f.series && i.fields.modelId === f.modelId
    )
    .sort((a, b) => +a.fields.checkpoint - +b.fields.checkpoint)
  const target = preset ? r : presetFor(r, items)
  const issuesList = issues(f, undefined, items)
  const goto = (x: Item) => (
    <Action key={x.id} on={() => visit(x.id)}>
      {x.name}
    </Action>
  )
  const names = [
    "概览",
    ...(preset
      ? ["生成参数", "关联角色", "提示词", "参考图"]
      : adapter
        ? ["训练版本与权重", "关联预设"]
        : ["关联预设"]),
    "正式成片",
    "实验记录",
    "版本",
  ]
  const info: Fields = {
    ...keys,
    scene: "适用场景",
    issues: "已知问题",
    version: "模型版本",
    source: "来源",
    category: "类型",
    series: "系列",
    file: "文件",
    path: "位置",
    hash: "SHA-256",
    trainModel: "训练底模",
    epoch: "训练轮次",
    range: "推荐权重范围",
    license: "授权",
    requirements: "运行要求",
    alias: "训练来源",
    modelRoot: "模型目录",
    adapterRoot: "LoRA 目录",
    outputRoot: "输出目录",
    maxInputs: "输入上限",
    limits: "输出限制",
    sizes: "支持尺寸",
    tags: "标签",
    folders: "收藏夹",
  }
  const config = (
    <div className="im-props">
      {Object.entries(info)
        .filter(([k]) => f[k] && !["stack", "policy"].includes(k))
        .map(([k, t]) => (
          <div key={k}>
            <span>{t}</span>
            <div>{f[k]}</div>
          </div>
        ))}
    </div>
  )
  return (
    <>
      <Tools>
        <Action on={() => visit("")}>
          <ArrowLeft />
          返回列表
        </Action>
        <h2 className="mr-auto text-lg font-semibold">{r.name}</h2>
        <Action on={() => open(r)}>{owned(r) ? "编辑" : "另存预设"}</Action>
        {owned(r) && <Action on={() => open(clone(r))}>复制</Action>}
        {owned(r) && (adapter || preset) && (
          <Action
            active={!!f.recommended}
            on={() =>
              w.persist([changed(r, { recommended: f.recommended ? "" : "1" })])
            }
          >
            {f.recommended ? "取消推荐标记" : "标记推荐"}
          </Action>
        )}
        {owned(r) && preset && (
          <Action
            on={() =>
              w.persist([
                changed(r, {
                  state: f.state === "已验证" ? "待验证" : "已验证",
                }),
              ])
            }
          >
            {f.state === "已验证" ? "已验证" : "标为已验证"}
          </Action>
        )}
        {adapter && <Action on={() => w.check([r])}>校验文件</Action>}
        {!preset && !env && <Action on={() => open(target)}>创建预设</Action>}
        {!env && (
          <>
            <Action on={() => act("实验", [target])}>参数实验</Action>
            <Action active on={() => applyItem(target)}>
              <Camera />
              用于创作
            </Action>
          </>
        )}
      </Tools>
      <Tabs names={names} value={tab} set={set} />
      {tab === "概览" && (
        <>
          <div className="ir-overview">
            <div className="im-stack">
              {hero ? (
                <>
                  <button className="ir-hero" onClick={() => open(hero.item)}>
                    <Picture
                      photo={hero.photo}
                      full
                      className="object-contain"
                    />
                  </button>
                  <Tools>
                    {all.slice(0, 12).map((t, i) => (
                      <button
                        key={i}
                        onClick={() => choose(i)}
                        className="ir-thumb"
                      >
                        <Picture photo={t.photo} className="object-cover" />
                      </button>
                    ))}
                  </Tools>
                </>
              ) : (
                <div className="im-placeholder">
                  <Boxes size={42} />
                  {env ? "手动交接 · 尚未连接" : "暂无正式成片"}
                </div>
              )}
            </div>
            <div className="im-stack">
              <div className="ir-stats">
                <div>
                  <b>{list.length}</b>次创作
                </div>
                <div>
                  <b>{all.length}</b>张成片
                </div>
                <div>
                  <b>{avg || "—"}</b>
                  {n} 张已评
                </div>
              </div>
              <Tools>
                {items
                  .filter(
                    (i) =>
                      i.kind === "asset" &&
                      [
                        f.modelId,
                        f.runtimeId,
                        ...layers(f).map((x) => x.id),
                      ].includes(i.id)
                  )
                  .map(goto)}
              </Tools>
              {r.note && <p className="text-sm break-words">{r.note}</p>}
              {adapter && (
                <Tools>
                  <Action on={() => set("训练版本与权重")}>
                    训练版本 · {peers.length}
                  </Action>
                  <Action on={() => (location.hash = "training/" + r.id)}>
                    训练来源 · {ids(f.training).length}
                  </Action>
                </Tools>
              )}
              {preset && (
                <>
                  <Tools>
                    {[...issuesList.errors, ...issuesList.warnings].map((k) => (
                      <span key={k} className="ig-sub">
                        {k}
                      </span>
                    ))}
                  </Tools>
                  <div className="ir-pills">
                    {unique(list.map((i) => i.fields.characterName)).map(
                      (k) => (
                        <span key={k}>{k}</span>
                      )
                    )}
                  </div>
                </>
              )}
              {config}
              {!!f.capabilities && (
                <div className="ir-pills">
                  {Object.entries(decode<Fields>(f.capabilities, {})).map(
                    ([k, s]) => (
                      <span key={k}>
                        {k} · {s}
                      </span>
                    )
                  )}
                </div>
              )}
            </div>
          </div>
          {!!all.length && (
            <>
              <Tools>
                <b className="mr-auto">最近成片</b>
                <Action
                  on={() =>
                    act(
                      "对比",
                      list.filter((i) => i.outputs.length).slice(0, 4)
                    )
                  }
                >
                  对比最近成片
                </Action>
              </Tools>
              <Outcomes w={w} list={list.slice(0, 4)} r={r} />
            </>
          )}
        </>
      )}
      {tab === "生成参数" && (
        <>
          {config}
          <Tools>
            {layers(f).map((x, i) => (
              <span className="im-part" key={i}>
                {x.name || x.file} · {x.weight} · {x.off ? "停用" : "启用"}
              </span>
            ))}
          </Tools>
          {Object.entries(decode<Record<string, Fields>>(f.policy, {})).map(
            ([k, x]) => (
              <div key={k}>
                {k} · {Object.values(x).join(" / ")}
              </div>
            )
          )}
        </>
      )}
      {["关联角色", "提示词", "参考图"].includes(tab) && (
        <LinkTab w={w} r={r} tab={tab} />
      )}
      {tab === "关联预设" && (
        <>
          <Tools>{related.map(goto)}</Tools>
          {!related.length && <div className="ig-empty">暂无关联预设</div>}
        </>
      )}
      {tab === "正式成片" && <Outcomes w={w} list={list} r={r} />}
      {tab === "实验记录" && (
        <Gallery
          tiles={list.map((i) => ({
            id: i.id,
            item: i,
            title: i.name,
            photo: i.outputs[0] || i.photos[0],
            info: summary(i.fields),
            badge: i.outputs.length ? "已回填" : "待回填",
          }))}
          open={(t) => open(t.item)}
          actions={(v) => (
            <Action
              on={() =>
                act(
                  "对比",
                  v.map((t) => t.item)
                )
              }
            >
              对比所选
            </Action>
          )}
        />
      )}
      {tab === "训练版本与权重" && <Matrix peers={peers} w={w} />}
      {tab === "版本" && (
        <>
          {versions.length > 1 && (
            <>
              <Field title="与当前版本比较">
                <Choose
                  label="历史版本"
                  value={"v" + (version + 1)}
                  options={versions.map((_, i) => "v" + (i + 1))}
                  change={(k) => v(+k.slice(1) - 1)}
                />
              </Field>
              <Diff
                values={[
                  versions[version],
                  { ...r.fields, _name: r.name, _note: r.note },
                ]}
              />
            </>
          )}
          {versions
            .map((a, i) => {
              const old = versionItem(a),
                records = list.filter(
                  (t) =>
                    +(t.fields.presetRev || 0) >= (i === 0 ? 0 : +a._rev) &&
                    (!versions[i + 1] ||
                      +t.fields.presetRev < +versions[i + 1]._rev)
                )
              return (
                <div className="im-box" key={i}>
                  <Tools>
                    <b>
                      v{i + 1} · {a._name}
                    </b>
                    <span className="ig-sub">
                      {a.reason || "保存配置"} ·{" "}
                      {new Date(+a._date).toLocaleDateString()}
                    </span>
                    {i !== versions.length - 1 && (
                      <Action
                        on={() =>
                          open({
                            ...old,
                            rev: r.rev,
                            fields: {
                              ...old.fields,
                              reason: "恢复 v" + (i + 1),
                            },
                          })
                        }
                      >
                        恢复到编辑器
                      </Action>
                    )}
                    <Action on={() => open(clone(old))}>另存副本</Action>
                    {preset && (
                      <Action on={() => applyItem(old)}>使用此版</Action>
                    )}
                  </Tools>
                  {preset && (
                    <Tools>
                      {results(records).map((t, j) => (
                        <button
                          key={j}
                          className="ir-thumb"
                          onClick={() => open(t.item)}
                        >
                          <Picture photo={t.photo} className="object-cover" />
                        </button>
                      ))}
                    </Tools>
                  )}
                </div>
              )
            })
            .reverse()}
          {!versions.length && (
            <div className="ig-empty">内置模板可另存后管理版本</div>
          )}
        </>
      )}
    </>
  )
}
function Matrix({ peers, w }: { peers: Item[]; w: W }) {
  const weights = unique([
    "0.50",
    "0.65",
    "0.80",
    ...peers.flatMap((r) =>
      history(w.items, r).map((i) => Number(i.fields.weight).toFixed(2))
    ),
  ]).sort()
  return (
    <div className="im-scroll">
      <table>
        <thead>
          <tr>
            <th>训练版本</th>
            {weights.map((k) => (
              <th key={k}>权重 {k}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {peers.map((r) => (
            <tr key={r.id}>
              <td>
                <Action on={() => w.visit(r.id)}>
                  {r.fields.checkpoint} 步
                </Action>
                <button
                  className="mt-2 block text-xs"
                  onClick={() => (location.hash = "training/" + r.id)}
                >
                  查看训练来源
                </button>
              </td>
              {weights.map((k) => {
                const list = history(w.items, r).filter(
                  (i) =>
                    Number(i.fields.weight) === Number(k) && i.outputs.length
                )
                return (
                  <td key={k}>
                    {list.length ? (
                      <Tools>
                        {results(list).map((t, j) => (
                          <button
                            className="ir-thumb"
                            key={j}
                            title={t.item.name}
                            onClick={() => w.open(t.item)}
                          >
                            <Picture photo={t.photo} className="object-cover" />
                          </button>
                        ))}
                        <Action on={() => w.act("对比", list)}>对比</Action>
                      </Tools>
                    ) : (
                      <Action
                        on={() =>
                          w.act("实验", [
                            changed(presetFor(r, w.items), { weight: k }),
                          ])
                        }
                      >
                        ＋ 实验
                      </Action>
                    )}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
function Comparisons({ w }: { w: W }) {
  const rows = runs(w.items),
    batches = new Map<string, Item[]>()
  for (const i of rows) {
    const k =
      i.fields.batch ||
      [i.fields.promptId, i.fields.character, i.fields.seed].join("/")
    if (!batches.has(k)) batches.set(k, [])
    batches.get(k)!.push(i)
  }
  const groups = [...batches.values()]
    .filter((a) => a.length > 1)
    .sort((a, b) => b.length - a.length)
  return (
    <>
      <h2 className="font-semibold">实验批次与历史对照</h2>
      <div className="im-groups">
        {groups.map((a) => (
          <div key={a[0].id} className="im-box">
            <b>
              {a[0].fields.experiment || a[0].fields.promptName || a[0].name}
            </b>
            <span className="ig-sub">
              {a[0].fields.characterName} · {a.length} 组 · Seed{" "}
              {unique(a.map((i) => i.fields.seed)).join(" / ") || "随机"}
            </span>
            <div className="flex gap-1 overflow-auto">
              {a.slice(0, 5).map((i) => (
                <button
                  key={i.id}
                  onClick={() => w.open(i)}
                  className="im-sample"
                >
                  {i.outputs[0] ? (
                    <Picture photo={i.outputs[0]} className="object-cover" />
                  ) : (
                    "待回填"
                  )}
                </button>
              ))}
            </div>
            <Tools>
              <Action active on={() => w.act("对比", a)}>
                对比效果
              </Action>
              <Action on={() => w.act("实验", [a[0]])}>继续实验</Action>
              <Action on={() => w.pack(a, false)}>导出生成材料</Action>
            </Tools>
          </div>
        ))}
      </div>
      {!groups.length && <div className="ig-empty">暂无可对照的批次</div>}
      <h2 className="font-semibold">全部正式成片</h2>
      <Outcomes w={w} list={rows} />
    </>
  )
}
export function Models(props: Props) {
  const { items, id, visit, open, persist, applyItem } = props
  const [tab, select] = useState(views[0]),
    [view, filter] = useState("全部预设"),
    [q, query] = useState<Fields>({}),
    [table, toggle] = useState(false)
  const [panel, set] = useState<{
    mode: string
    list: Item[]
    clear?: () => void
  } | null>(null)
  const [status, mark] = useState<Fields>({}),
    [note, tell] = useState("")
  const input = useRef<HTMLInputElement>(null)
  const act: W["act"] = (mode, list, clear) => set({ mode, list, clear })
  const r = items.find(
    (i) => i.id === id && ["asset", "preset"].includes(i.kind)
  )
  const presets = items.filter((i) => i.kind === "preset")
  const adapters = assets(items, "LoRA")
  async function check(list: Item[]) {
    const picked = adapters.filter((x) =>
      list.some((i) => x.id === i.id || matches(i.fields, x))
    )
    const problems = unique(
      list
        .filter((i) => i.kind === "preset")
        .flatMap((i) => {
          const a = issues(i.fields, undefined, items)
          return [...a.errors, ...a.warnings]
        })
    )
    tell("正在检查权重文件…")
    try {
      const resp = picked.length
        ? await checkWeights(picked.map((i) => i.id))
        : []
      mark({
        ...status,
        ...Object.fromEntries(resp.map((i) => [i.id, i.status])),
      })
      const bad = resp.filter(
        (x) => !["校验一致", "可读，尚无校验基准"].includes(x.status)
      )
      tell(
        [
          "已检查 " + resp.length + " 个权重文件",
          ...bad.map(
            (x) => items.find((i) => i.id === x.id)?.name + " · " + x.status
          ),
          ...problems,
          resp.length && resp.every((x) => x.status === "校验一致")
            ? "全部校验一致"
            : resp.some((x) => x.status === "可读，尚无校验基准")
              ? "部分文件可读但尚无校验基准"
              : "",
        ]
          .filter(Boolean)
          .join(" · ")
      )
    } catch (e) {
      tell((e as Error).message)
    }
  }
  const w = { ...props, act, status, check }
  const close = () => {
    panel?.clear?.()
    set(null)
  }
  const dialog =
    panel &&
    (panel.mode === "对比" ? (
      <Compare
        {...w}
        list={panel.list}
        close={close}
        experiment={(i) => act("实验", [i])}
      />
    ) : panel.mode === "实验" ? (
      <Lab {...w} list={panel.list} close={close} />
    ) : (
      <Batch {...panel} w={w} close={close} />
    ))
  const preset = tab === views[0],
    adapter = tab === views[2],
    env = tab === views[3]
  const kind = types[views.indexOf(tab) - 1]
  const viewsMap: Record<string, Item[]> = {
    全部预设: presets.filter(owned),
    我的收藏: presets.filter((i) => i.fields.star),
    最近使用: presets
      .filter((i) => history(items, i).length)
      .sort(
        (a, b) => history(items, b)[0].updated - history(items, a)[0].updated
      ),
    推荐预设: presets.filter(
      (i) =>
        i.fields.recommended ||
        i.fields.characters ||
        items.some(
          (c) => c.kind === "character" && c.fields.recommended === i.id
        )
    ),
    效果优秀: presets.filter((i) => +stats(history(items, i)).avg >= 4),
    待验证: presets.filter(
      (i) =>
        owned(i) && !stats(history(items, i)).n && i.fields.state !== "已验证"
    ),
    内置模板: presets.filter((i) => !owned(i)),
  }
  for (const folder of unique(
    presets.flatMap((i) =>
      ids(i.fields.folders).flatMap((s) =>
        s.split("/").map((_, j) =>
          s
            .split("/")
            .slice(0, j + 1)
            .join("/")
        )
      )
    )
  ))
    viewsMap[folder] = presets.filter((i) =>
      ids(i.fields.folders).some(
        (s) => s === folder || s.startsWith(folder + "/")
      )
    )
  const base = preset
    ? viewsMap[view] || viewsMap["全部预设"]
    : assets(items, kind)
  const rows = base.filter((i) => {
    const f = i.fields,
      a = history(items, i)
    return (
      (!q.model || q.model === f.model) &&
      (!q.series ||
        q.series === f.series ||
        layers(f).some((x) => x.series === q.series)) &&
      (!q.scene || f.scene === q.scene) &&
      (!q.provider || f.provider === q.provider) &&
      (!q.character ||
        ids(f.characters).includes(q.character) ||
        a.some((t) => t.fields.character === q.character)) &&
      (!q.usage || a.some((t) => t.photos.some((p) => p.role === q.usage))) &&
      (!q.cap || decode<Fields>(f.capabilities, {})[q.cap] === "支持") &&
      (!q.min || +f.weight >= +q.min) &&
      (!q.max || +f.weight <= +q.max) &&
      (!q.problem ||
        adapters.some(
          (x) =>
            matches(f, x) &&
            status[x.id] &&
            !["校验一致", "可读，尚无校验基准"].includes(status[x.id])
        )) &&
      (!q.text ||
        [i.name, i.note, ...Object.values(f)]
          .join(" ")
          .toLowerCase()
          .includes(q.text.toLowerCase()))
    )
  })
  if (q.order === "使用次数")
    rows.sort((a, b) => history(items, b).length - history(items, a).length)
  if (q.order === "综合评分")
    rows.sort(
      (a, b) => +stats(history(items, b)).avg - +stats(history(items, a)).avg
    )
  if (adapter)
    rows.sort(
      (a, b) =>
        (a.fields.series || "").localeCompare(b.fields.series || "") ||
        +a.fields.checkpoint - +b.fields.checkpoint
    )
  const option = (k: string, title: string, a: string[]) => (
    <Choose
      label={title}
      value={q[k] || title}
      options={[title, ...unique(a)]}
      change={(v) => query({ ...q, [k]: v === title ? "" : v })}
    />
  )
  const controls = (
    <>
      {(preset || adapter) &&
        option(
          "model",
          "全部模型",
          base.map((i) => i.fields.model)
        )}
      {(preset || adapter) &&
        option(
          "series",
          "全部系列",
          adapters.map((i) => i.fields.series)
        )}
      {preset && option("order", "默认排序", ["使用次数", "综合评分"])}
    </>
  )
  const buttons = (a: Item[], clear: () => void) => (
    <>
      {preset && (
        <>
          <Action active on={() => act("实验", a, clear)}>
            参数实验
          </Action>
          <Action
            on={() =>
              act(
                "对比",
                a.map(
                  (i) => history(items, i).find((x) => x.outputs.length) || i
                ),
                clear
              )
            }
          >
            对比
          </Action>
          <Action on={() => download(a)}>导出</Action>
        </>
      )}
      {(preset || adapter) && (
        <Action on={() => void check(a)}>校验文件</Action>
      )}
      {a.every(owned) && (
        <>
          <Action
            on={() =>
              persist(
                a.map((i) =>
                  changed(i, {
                    star: a.every((x) => x.fields.star) ? "" : "1",
                  })
                ),
                clear
              )
            }
          >
            {a.every((i) => i.fields.star) ? "取消收藏" : "收藏"}
          </Action>
          <select
            className="ir-select"
            value=""
            aria-label="批量操作"
            onChange={(e) => act(e.target.value, a, clear)}
          >
            <option value="" disabled>
              批量操作
            </option>
            {[
              "批量整理",
              ...(preset ? ["修改参数", "生成变体", "批量关联"] : []),
              "归档",
              "移入回收站",
            ].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </>
      )}
    </>
  )
  async function upload(file: File) {
    try {
      const data = JSON.parse(await file.text())
      if (
        data.version !== 1 ||
        !Array.isArray(data.presets) ||
        !data.presets.length ||
        data.presets.length > 200
      )
        throw Error("请导入工作台导出的预设文件")
      if (
        !data.presets.every(
          (i: Item) =>
            typeof i.name === "string" &&
            i.fields &&
            typeof i.fields === "object" &&
            Object.values(i.fields).every((v) => typeof v === "string")
        )
      )
        throw Error("文件中存在无效预设")
      const next = data.presets.map((i: Item) => ({
        ...blank("preset"),
        fields: i.fields,
        name: i.name + " · 导入",
        note: i.note || "",
      }))
      if (window.confirm("导入 " + next.length + " 个预设副本？")) persist(next)
    } catch (e) {
      tell((e as Error).message)
    }
  }
  return (
    <main className="ig-page im-page">
      {note && (
        <div role="status" className="ig-sub">
          {note}
        </div>
      )}
      {id ? (
        r ? (
          <Detail key={id} r={r} w={w} />
        ) : (
          <div className="ig-empty">
            资产已移除 <Action on={() => visit("")}>返回列表</Action>
          </div>
        )
      ) : (
        <>
          <Tabs
            names={views}
            value={tab}
            set={(k) => {
              select(k)
              query({})
              toggle(false)
              tell("")
            }}
          />
          {tab === views[4] ? (
            <Comparisons w={w} />
          ) : (
            <>
              <Tools>
                <h2 className="mr-auto font-semibold">
                  {preset ? view : tab} · {rows.length}
                </h2>
                {preset && (
                  <>
                    <Action on={() => toggle(!table)}>
                      {table ? "返回图库" : "参数表格"}
                    </Action>
                    <Action on={() => input.current?.click()}>导入</Action>
                    <input
                      hidden
                      type="file"
                      accept=".json"
                      ref={input}
                      onChange={(e) => {
                        if (e.target.files?.[0]) void upload(e.target.files[0])
                        e.target.value = ""
                      }}
                    />
                  </>
                )}
                {(adapter || preset) && (
                  <Action on={() => void check(rows)}>检查权重</Action>
                )}
                {!preset && (
                  <Action
                    active
                    on={() =>
                      open({
                        ...blank("asset"),
                        fields: { type: kind, provider: providers[0] },
                      })
                    }
                  >
                    新建{kind}
                  </Action>
                )}
              </Tools>
              <div className={"ir-layout" + (!preset ? " ir-wide" : "")}>
                {preset && (
                  <aside className="ir-nav">
                    {Object.entries(viewsMap).map(([k, a]) => (
                      <button
                        key={k}
                        aria-pressed={view === k}
                        onClick={() => {
                          filter(k)
                          query({})
                        }}
                      >
                        {k}
                        <small>{a.length}</small>
                      </button>
                    ))}
                  </aside>
                )}
                <div className="im-stack">
                  {preset && (
                    <details>
                      <summary>更多筛选</summary>
                      <div className="ir-fields">
                        {option("provider", "执行方式", providers)}
                        {option(
                          "scene",
                          "适用场景",
                          base.map((i) => i.fields.scene)
                        )}
                        {option(
                          "usage",
                          "参考用途",
                          runs(items).flatMap((i) =>
                            i.photos.map((p) => p.role)
                          )
                        )}
                        {option("cap", "已支持能力", [
                          "多图输入",
                          "LoRA",
                          "局部重绘",
                          "扩图",
                          "Seed",
                        ])}
                        <Select
                          label="关联角色"
                          list={items.filter((i) => i.kind === "character")}
                          value={q.character}
                          change={(x) =>
                            query({ ...q, character: x?.id || "" })
                          }
                        />
                        <FieldsGrid
                          f={q}
                          set={query}
                          names={{ min: "最低权重", max: "最高权重" }}
                        />
                        <label>
                          <input
                            type="checkbox"
                            checked={!!q.problem}
                            onChange={(e) => {
                              query({
                                ...q,
                                problem: e.target.checked ? "1" : "",
                              })
                              if (e.target.checked) void check(base)
                            }}
                          />{" "}
                          文件异常
                        </label>
                        <Action on={() => query({})}>重置筛选</Action>
                      </div>
                    </details>
                  )}
                  {table ? (
                    <>
                      <Tools>
                        <Input
                          aria-label="搜索预设"
                          value={q.text || ""}
                          onChange={(e) =>
                            query({ ...q, text: e.target.value })
                          }
                        />
                        {controls}
                      </Tools>
                      <div className="im-scroll">
                        <table>
                          <thead>
                            <tr>
                              {[
                                "预设",
                                "模型",
                                "训练步数",
                                "权重",
                                "推理步数",
                                "CFG",
                                "尺寸",
                                "使用次数",
                              ].map((k) => (
                                <th key={k}>{k}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {rows.map((i) => (
                              <tr key={i.id}>
                                <td>
                                  <Action on={() => visit(i.id)}>
                                    {i.name}
                                  </Action>
                                </td>
                                {[
                                  "model",
                                  "checkpoint",
                                  "weight",
                                  "steps",
                                  "cfg",
                                  "size",
                                ].map((k) => (
                                  <td key={k}>{i.fields[k] || "—"}</td>
                                ))}
                                <td>{history(items, i).length}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  ) : (
                    <Gallery
                      key={tab + view}
                      size={206}
                      placeholder="搜索名称、模型、标签或文件"
                      tools={controls}
                      empty="暂无匹配资产"
                      tiles={rows.map((i) => {
                        const f = i.fields,
                          h = history(items, i),
                          a = stats(h),
                          cover = frames(i, items)[0]?.photo
                        return {
                          id: i.id,
                          item: i,
                          title: i.name,
                          photo: cover,
                          hoverPhoto: frames(i, items)[1]?.photo,
                          search: [...Object.values(f), i.note].join(" "),
                          badge:
                            status[i.id] ||
                            (f.star
                              ? "★ 收藏"
                              : env
                                ? "手动交接"
                                : adapter
                                  ? ids(f.training).length + " 张训练预览"
                                  : f.provider),
                          info: [
                            env
                              ? f.workflow
                              : adapter
                                ? f.trainModel || f.model
                                : f.model,
                            h.length + " 次",
                            a.photos.length + " 张",
                            a.n && "★ " + a.avg + " (" + a.n + ")",
                          ]
                            .filter(Boolean)
                            .join(" · "),
                          content: (
                            <span className="im-icon">
                              {env ? (
                                <Server />
                              ) : adapter ? (
                                <LayersIcon />
                              ) : (
                                <Boxes />
                              )}
                              {f.series || f.provider}
                            </span>
                          ),
                          footer: (
                            <>
                              {owned(i) && (
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label="收藏资产"
                                  onClick={() =>
                                    persist([
                                      changed(i, { star: f.star ? "" : "1" }),
                                    ])
                                  }
                                >
                                  <Star
                                    className={
                                      f.star
                                        ? "fill-amber-400 text-amber-500"
                                        : ""
                                    }
                                  />
                                </Button>
                              )}
                              <Action on={() => visit(i.id)}>详情</Action>
                              {!env && (
                                <Action
                                  on={() =>
                                    applyItem(preset ? i : presetFor(i, items))
                                  }
                                >
                                  创作
                                </Action>
                              )}
                            </>
                          ),
                        }
                      })}
                      open={(t) => visit(t.id)}
                      actions={(v, clear) =>
                        buttons(
                          v.map((t) => t.item),
                          clear
                        )
                      }
                    />
                  )}
                </div>
              </div>
            </>
          )}
        </>
      )}
      {dialog}
    </main>
  )
}
