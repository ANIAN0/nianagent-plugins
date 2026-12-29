import { useState } from "react"
import { ArrowLeft, Boxes, Camera, Star } from "lucide-react"
import { Button } from "@/ui/button"
import { Choose, Field, Picture } from "./controls"
import { Action, Gallery, Modal, Tools } from "./gallery"
import { FieldsGrid, Layers, Select, Tabs } from "./model-fields"
import { Compare, Diff, Lab } from "./model-lab"
import { Evaluation } from "./prompt-outcomes"
import {
  assets,
  decode,
  ids,
  issues,
  keys,
  layers,
  matches,
  presetFor,
  types,
  unique,
} from "./generation"
import { group, references } from "./reference-model"
import { operation } from "./client"
import { apply } from "./studio-apply"
import { blank, type Fields, type Item, type Photo } from "./model"
import {
  changed,
  clone,
  frames,
  history,
  link,
  owned,
  results,
  runs,
  score,
  stats,
  summary,
  type W,
} from "./models-shared"
import { Matrix } from "./models-compare"

export function LinkTab({ w, r, tab }: { w: W; r: Item; tab: string }) {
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
export function Outcomes({ w, list, r }: { w: W; list: Item[]; r?: Item }) {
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
export function Detail({ r, w }: { r: Item; w: W }) {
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
                  options={versions.slice(0, -1).map((_, i) => "v" + (i + 1))}
                  change={(k) => v(+k.slice(1) - 1)}
                />
              </Field>
              <Diff
                values={[versions[version], versions[versions.length - 1]]}
                labels={["v" + (version + 1), "v" + versions.length + "（当前）"]}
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
