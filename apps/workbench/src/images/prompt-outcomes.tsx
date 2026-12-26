import { useState } from "react"
import { ExternalLink, Star } from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Choose, Field, isVideo, Picture } from "./controls"
import { Action, EditFields, Gallery, Modal, Tools } from "./gallery"
import { keyOf } from "./reference-model"
import type { Workspace } from "./workspace-types"
import {
  blank,
  caption,
  promptVersion,
  readParts,
  variableNames,
  type Fields,
  type Item,
  type Photo,
} from "./model"
import { makeDraft, makeRun, setFields, split, unique } from "./prompt-tools"
import { apply } from "./studio-apply"
import {
  PromptPicture,
  Select,
  formal,
  modelName,
  models,
  people,
  refs,
  results,
  verified,
  version,
  type Detail,
  type W,
} from "./prompts-shared"

type Panel = W & { list: Item[]; close: () => void }

export function Outcomes({
  p,
  runs,
  open,
  openInStudio,
  persist,
  applyItem,
  history,
  items,
}: Detail & { history: boolean }) {
  const goStudio = (i: Item) => (openInStudio ? openInStudio(i.id) : open(i))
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
          <div className="flex flex-wrap items-center gap-1">
            <Button size="xs" onClick={() => goStudio(item)}>
              <ExternalLink className="size-3" />
              创作页
            </Button>
            <Button size="xs" variant="outline" onClick={() => applyItem(item)}>
              复用
            </Button>
            {photo && !history && (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => rate({ photo, item })}
              >
                评价
              </Button>
            )}
            <Button size="xs" variant="ghost" onClick={() => open(item)}>
              详情
            </Button>
          </div>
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
                              <button key={t.id} onClick={() => goStudio(t.item)}>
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
          open={history ? (t) => goStudio(t.item) : undefined}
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
                    <Action active on={() => goStudio(i)}>
                      在创作页打开
                    </Action>
                    {!isVideo(t.photo) && (
                      <Action
                        on={() =>
                          persist([setFields(p, { cover: t.photo!.src })], clear)
                        }
                      >
                        设为封面
                      </Action>
                    )}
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
                    {!isVideo(t.photo) && (
                      <Action on={() => applyItem(i, t.photo)}>继续迭代</Action>
                    )}
                  </>
                )}
              </>
            )
          }}
          previewActions={(v, close) => (
            <>
              <Action
                active
                on={() => {
                  close()
                  goStudio(v.item)
                }}
              >
                在创作页打开
              </Action>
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
                  {!isVideo(v.photo) && (
                    <Action on={() => applyItem(v.item, v.photo)}>
                      继续迭代
                    </Action>
                  )}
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
export function Experiment({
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
