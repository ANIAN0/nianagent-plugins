import { useState } from "react"
import { Action, Tools, Modal } from "./gallery"
import { Picture, Choose, Field } from "./controls"
import { FieldsGrid, Select, Checks } from "./model-fields"
import { blank, renderPrompt, validate, type Item, type Fields } from "./model"
import {
  asPreset,
  assets,
  ids,
  issues,
  keys,
  layers,
  layer,
  stack,
  unique,
} from "./generation"
import { references, keyOf } from "./reference-model"
import { apply } from "./studio-apply"
import { Evaluation } from "./prompts"
import type { Workspace } from "./workspace-types"
type Props = Workspace & {
  list: Item[]
  close: () => void
  problem: string
  busy: boolean
}
const label = (r: Item) =>
  [
    r.fields.checkpoint && r.fields.checkpoint + " 步",
    r.fields.weight && "权重 " + r.fields.weight,
    r.fields.seed && "Seed " + r.fields.seed,
  ]
    .filter(Boolean)
    .join(" · ") || r.name
export function Lab({ items, list, close, persist, busy, problem }: Props) {
  const first = list[0],
    historic = first?.kind === "run" || first?.kind === "recipe"
  const base = historic
    ? first
    : items
        .filter(
          (i) =>
            i.kind === "run" &&
            i.fields.preset === first?.id &&
            i.outputs.length
        )
        .sort((a, b) => b.updated - a.updated)[0]
  const [f, set] = useState<Fields>({
    name: (base?.fields.promptName || first?.name || "模型") + " · 对照",
    character: base?.fields.character || ids(first?.fields.characters)[0] || "",
    prompt: base?.fields.promptId || ids(first?.fields.prompts)[0] || "",
    models: historic ? "" : list.map((i) => i.id).join(","),
    seed: base?.fields.seed || first?.fields.seed || "",
    count: "1",
  })
  const [random] = useState(() =>
    String(Math.floor(Math.random() * 2147483647))
  )
  const [preview, show] = useState(false)
  const patch = (k: string, v: string) => {
    show(false)
    set({ ...f, [k]: v })
  }
  const presets = items.filter((i) => i.kind === "preset")
  const selected = presets.filter((i) => ids(f.models).includes(i.id))
  const c = items.find((i) => i.id === f.character),
    p = items.find((i) => i.id === f.prompt)
  const picked = assets(items, "LoRA").filter((i) =>
    ids(f.versions).includes(i.id)
  )
  const refs = references(items).filter((i) => ids(f.refs).includes(i.id))
  const each = (s: string) => (ids(s).length ? ids(s) : [""])
  const jobs: Item[] = []
  const errors: string[] = []
  const sources = selected.length
    ? selected
    : historic || !first.id
      ? [first]
      : []
  const versions = p?.versions || []
  const promptVersions = ids(f.promptVersions)
  const prompts = promptVersions.length
    ? promptVersions.map((n) =>
        p && versions[+n - 1]
          ? {
              ...p,
              fields: { ...p.fields, ...versions[+n - 1] },
              versions: versions.slice(0, +n),
            }
          : undefined
      )
    : [p]
  if (
    prompts.includes(undefined) &&
    (!historic || selected.length || promptVersions.length)
  )
    errors.push("请选择有效的提示词及版本")
  if (!sources.length) errors.push("请选择预设")
  const weights = each(f.weight),
    steps = each(f.steps),
    cfg = each(f.cfg),
    seeds = each(f.seed || random)
  const n =
    sources.length *
    prompts.length *
    ((picked.length || 1) * weights.length + Number(!!f.base)) *
    steps.length *
    cfg.length *
    seeds.length *
    (refs.length || 1)
  if (n > 200) errors.push("超过单批 200 个任务，请减少变量")
  if (!errors.length)
    for (const s of sources)
      for (const prompt of prompts)
        for (const ref of refs.length ? refs : [null])
          for (const v of [
            ...(picked.length ? picked : [null]),
            ...(f.base ? [false as const] : []),
          ])
            for (const weight of v === false ? [""] : weights)
              for (const step of steps)
                for (const guidance of cfg)
                  for (const seed of seeds) {
                    let d = apply(blank("recipe"), s, items)
                    if (
                      c &&
                      (!historic ||
                        s.kind === "preset" ||
                        c.id !== d.fields.character)
                    )
                      d = apply(d, c, items)
                    if (
                      prompt &&
                      (!historic ||
                        s.kind === "preset" ||
                        prompt.id !== d.fields.promptId ||
                        promptVersions.length)
                    )
                      d = apply(d, prompt, items)
                    if (ref) d = apply(d, ref, items)
                    let a = { ...d.fields }
                    if (v === false) {
                      const old = layers(a).flatMap((l) => ids(l.trigger))
                      a = stack(a, [])
                      for (const t of old)
                        if (a.prompt?.startsWith(t + ","))
                          a.prompt = a.prompt.slice(t.length + 1).trimStart()
                    } else if (v)
                      a = stack(a, [
                        layer(v, weight || a.weight),
                        ...layers(a).slice(1),
                      ])
                    if (weight && v !== false && !a.lora)
                      errors.push("当前预设未加载 LoRA，无法调整权重")
                    if (weight && a.lora) a = stack(a, layers({ ...a, weight }))
                    if (step) a.steps = step
                    if (guidance) a.cfg = guidance
                    if (a.provider === "Colab" || f.seed) a.seed = seed
                    const fields: Fields = {
                      ...a,
                      count: f.count,
                      caseId: String(jobs.length + 1),
                      stage: "参数实验",
                      resolved: renderPrompt(a),
                      experiment: f.name,
                    }
                    const job = {
                      ...d,
                      kind: "run" as const,
                      name:
                        f.name +
                        " · " +
                        fields.caseId +
                        " · " +
                        label({ ...d, fields }),
                      fields,
                    }
                    jobs.push(job)
                    const issue = validate(job)
                    if (issue) errors.push(issue)
                    if (/{{[^{}]+}}/.test(fields.resolved))
                      errors.push("请在创作台先补齐提示词变量")
                    errors.push(...issues(fields, d.photos, items).errors)
                  }
  const checks = (key: string, label: string, options: Item[]) => (
    <details>
      <summary>
        {label} · {ids(f[key]).length}
      </summary>
      <Checks list={options} value={f[key]} change={(s) => patch(key, s)} />
    </details>
  )
  return (
    <Modal title="参数实验" close={close}>
      <div className="ir-fields">
        <Select
          label="角色"
          list={items.filter((i) => i.kind === "character")}
          value={f.character}
          change={(i) => patch("character", i?.id || "")}
          empty={historic ? "继承快照" : "无角色"}
        />
        <Select
          label="提示词"
          list={items.filter(
            (i) => i.kind === "prompt" && i.fields.prompt && !i.fields.fragment
          )}
          value={f.prompt}
          change={(i) => set({ ...f, prompt: i?.id || "", promptVersions: "" })}
        />
      </div>
      {checks(
        "models",
        historic ? "替换为预设（留空沿用快照）" : "预设",
        presets
      )}
      {checks("versions", "替换首个 LoRA 版本", assets(items, "LoRA"))}
      {checks(
        "refs",
        "分别附加参考图或组合",
        references(items).sort(
          (a, b) =>
            Number(ids(first.fields.refs).includes(b.id)) -
            Number(ids(first.fields.refs).includes(a.id))
        )
      )}
      <FieldsGrid
        f={f}
        set={(v) => {
          set(v)
          show(false)
        }}
        names={{
          name: "实验名称",
          seed: "Seed",
          weight: "LoRA 权重",
          steps: "推理步数",
          cfg: "CFG",
          count: "每组数量",
          ...(versions.length > 1
            ? { promptVersions: "提示词版本 1–" + versions.length }
            : {}),
        }}
      />
      <span className="ig-sub">
        多值以逗号分隔，未填写的参数沿用原配置。Colab 未指定 Seed
        时同批共用随机值。
      </span>
      <label>
        <input
          type="checkbox"
          checked={!!f.base}
          onChange={(e) => patch("base", e.target.checked ? "1" : "")}
        />{" "}
        包含无 LoRA 基准组
      </label>
      <b>
        预计 {n} 个手动任务 · {n * (Number(f.count) || 0)} 张图片
      </b>
      {preview && (
        <div className="im-scroll">
          <table>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.fields.caseId}>
                  <td>{j.name}</td>
                  <td>{j.fields.model}</td>
                  <td>
                    {j.fields.promptName} v{j.fields.promptRev}
                  </td>
                  <td>
                    {j.fields.steps} 步 · CFG {j.fields.cfg}
                  </td>
                  <td>{j.photos.length} 张输入</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="ir-save">
        <span role="alert" className="mr-auto text-destructive">
          {unique(errors).join(" · ") || problem}
        </span>
        <Action on={() => show(!preview)}>预览任务</Action>
        <Action
          active
          disabled={busy || !!errors.length || !jobs.length}
          on={() => {
            const batch = crypto.randomUUID()
            persist(
              jobs.map((j) => ({ ...j, fields: { ...j.fields, batch } })),
              close
            )
          }}
        >
          创建实验
        </Action>
      </div>
    </Modal>
  )
}
export function Diff({ values, labels }: { values: Fields[]; labels?: string[] }) {
  const [only, filter] = useState(true)
  const rows = Object.entries({
    ...keys,
    resolved: "实际提示词",
    negative: "负面提示词",
    inputs: "参考输入",
    characterName: "角色",
    promptRev: "提示词版本",
    file: "文件名",
    path: "权重路径",
    hash: "校验值",
    series: "训练系列",
    trainModel: "训练底模",
    capabilities: "生成能力",
    maxInputs: "输入数量上限",
    training: "训练来源",
    version: "版本",
    modelRoot: "模型目录",
    adapterRoot: "扩展目录",
    outputRoot: "输出目录",
    models: "支持模型",
    _name: "名称",
    _note: "说明",
    scene: "适用场景",
    issues: "已知问题",
    reason: "版本说明",
  }).filter(([k]) => values.some((v) => v[k]))
  return (
    <>
      <label>
        <input
          type="checkbox"
          checked={only}
          onChange={(e) => filter(e.target.checked)}
        />{" "}
        只看差异
      </label>
      <div className="im-scroll">
        <table>
          <thead>
            <tr>
              <th>参数</th>
              {values.map((_, i) => (
                <th key={i}>{labels?.[i] ?? `方案 ${i + 1}`}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([k, t]) => {
              const changed = new Set(values.map((v) => v[k] || "")).size > 1
              if (!changed && only) return null
              return (
                <tr key={k} className={changed ? "im-change" : ""}>
                  <td>{t}</td>
                  {values.map((v, i) => (
                    <td key={i}>
                      {k === "stack"
                        ? layers(v)
                            .map((x) =>
                              [x.name || x.file, x.weight, x.off && "停用"]
                                .filter(Boolean)
                                .join(" · ")
                            )
                            .join(" / ") || "—"
                        : v[k] || "—"}
                    </td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}
export function Compare({
  list,
  close,
  items,
  persist,
  open,
  applyItem,
  experiment,
  readOnly = false,
}: Props & { readOnly?: boolean; experiment: (x: Item) => void }) {
  const rows = list.map((i) => items.find((v) => v.id === i.id) || i)
  const [mode, change] = useState("并排"),
    [scale, zoom] = useState(1),
    [split, move] = useState(50),
    [pos, pan] = useState([50, 50]),
    [reference, include] = useState(false)
  const [rating, rate] = useState<Item | null>(null),
    [frames, frame] = useState<Record<string, number>>({})
  const photo = (i: Item) => i.outputs[frames[i.id] || 0] || i.photos[0]
  const values = rows.map((i) => ({
    ...i.fields,
    inputs: i.photos
      .map(
        (p) => p.role + " " + p.src.slice(0, 8) + (p.crop ? " " + p.crop : "")
      )
      .join(" / "),
  }))
  const [left, from] = useState("1"),
    [right, to] = useState("2")
  const pictures = [
    ...(reference ? rows[0].photos : []),
    ...rows.map(photo),
  ].filter(Boolean)
  const same =
    new Set(
      rows.map((i) =>
        JSON.stringify([
          i.fields.prompt,
          i.fields.resolved,
          i.fields.negative,
          i.fields.character,
          i.fields.seed,
          i.fields.model,
          i.fields.steps,
          i.fields.cfg,
          i.fields.size,
          i.photos.map(keyOf),
        ])
      )
    ).size === 1
  return (
    <Modal title="效果对比" close={close}>
      {mode === "滑动叠加" && pictures.length > 1 && (
        <div className="ir-fields">
          {[left, right].map((n, j) => (
            <Field key={j} title={j ? "右图" : "左图"}>
              <Choose
                label={j ? "右图" : "左图"}
                options={pictures.map((_, i) => String(i + 1))}
                change={j ? to : from}
                value={n}
              />
            </Field>
          ))}
        </div>
      )}
      <Tools>
        {["并排", "网格", "滑动叠加"].map((k) => (
          <Action key={k} active={mode === k} on={() => change(k)}>
            {k}
          </Action>
        ))}
        <Action active={reference} on={() => include(!reference)}>
          参考原图
        </Action>
        <Action
          on={() => {
            pan([50, 27])
            zoom(2.5)
          }}
        >
          面部区域
        </Action>
        <Action
          on={() => {
            pan([50, 50])
            zoom(1)
          }}
        >
          复位
        </Action>
        <label>
          同步缩放{" "}
          <input
            type="range"
            min="1"
            max="5"
            step=".1"
            value={scale}
            onChange={(e) => zoom(+e.target.value)}
          />
        </label>
      </Tools>
      <div className="im-scroll">
        <div
          className={"im-compare " + (mode === "滑动叠加" ? "im-slide" : "")}
          style={{
            gridTemplateColumns:
              mode === "网格"
                ? "repeat(auto-fit,minmax(185px,1fr))"
                : "repeat(" + pictures.length + ",minmax(175px,1fr))",
          }}
        >
          {(mode === "滑动叠加"
            ? [
                pictures[+left - 1] || pictures[0],
                pictures[+right - 1] || pictures[1],
              ].filter(Boolean)
            : pictures
          ).map((p, i) => (
            <div
              className="im-frame"
              key={i}
              style={{
                clipPath:
                  mode === "滑动叠加" && i === 1
                    ? "inset(0 " + (100 - split) + "% 0 0)"
                    : undefined,
              }}
              onPointerMove={(e) => {
                if (e.buttons) {
                  const b = e.currentTarget.getBoundingClientRect()
                  pan([
                    ((e.clientX - b.left) * 100) / b.width,
                    ((e.clientY - b.top) * 100) / b.height,
                  ])
                }
              }}
            >
              <div
                className="pointer-events-none size-full"
                style={{
                  transform: "scale(" + scale + ")",
                  transformOrigin: pos.join("% ") + "%",
                }}
              >
                <Picture photo={p} full className="object-contain" />
              </div>
              <small>{p.detail}</small>
            </div>
          ))}
        </div>
      </div>
      {mode === "滑动叠加" && (
        <label>
          叠加比例{" "}
          <input
            aria-label="叠加比例"
            type="range"
            className="w-full"
            value={split}
            onChange={(e) => move(+e.target.value)}
          />
        </label>
      )}
      <div className="ir-fields">
        {rows.map((r, i) => (
          <div className="im-box" key={r.id}>
            <strong>
              方案 {i + 1} · {label(r)}
            </strong>
            <span>
              {r.fields.promptName} · {r.fields.characterName}
            </span>
            {r.outputs.length > 1 && (
              <Choose
                label="成片序号"
                options={r.outputs.map((_, j) => String(j + 1))}
                value={String((frames[r.id] || 0) + 1)}
                change={(v) => frame({ ...frames, [r.id]: +v - 1 })}
              />
            )}
            {!readOnly && !rows.some((i) => i.shelf) && (
              <Tools>
                <Action on={() => applyItem(r)}>复用</Action>
                <Action
                  on={() => {
                    close()
                    open(asPreset(r, items))
                  }}
                >
                  另存预设
                </Action>
                <Action on={() => experiment(r)}>再实验</Action>
                {!!r.outputs.length && (
                  <Action on={() => rate(r)}>
                    评价 {r.meta?.["score." + photo(r).src]}
                  </Action>
                )}
              </Tools>
            )}
          </div>
        ))}
      </div>
      <span className="ig-sub">
        {same && rows[0].fields.seed
          ? "模型、提示词、角色、输入、尺寸、推理步数、CFG 和 Seed 一致"
          : "存在其他变量或未固定 Seed，请结合参数差异判断"}
      </span>
      <Diff values={values} />
      {rating && (
        <Evaluation
          item={rating}
          photo={photo(rating)}
          persist={persist}
          close={() => rate(null)}
        />
      )}
    </Modal>
  )
}
