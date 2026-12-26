import { useEditorRecovery } from "./drafts"
import { useState } from "react"
import { Input } from "@/ui/input"
import { Field, Text, Choose, Params } from "./controls"
import { Action, Tools, Modal } from "./gallery"
import {
  partsOrder,
  roles,
  providers,
  validate,
  type Item,
  type Fields,
} from "./model"
import {
  assets,
  decode,
  ids,
  layers,
  layer,
  stack,
  setModel,
  runtime,
  caps,
  issues,
  types,
  params,
} from "./generation"
import type { Workspace } from "./workspace-types"
export type Data = { items: Item[]; f: Fields; set: (f: Fields) => void }
export function Select({
  label,
  list,
  value,
  change,
  empty = "请选择",
}: {
  label: string
  list: Item[]
  value?: string
  change: (i?: Item) => void
  empty?: string
}) {
  return (
    <Field title={label}>
      <select
        aria-label={label}
        className="ir-select"
        value={value || ""}
        onChange={(e) => change(list.find((i) => i.id === e.target.value))}
      >
        <option value="">{empty}</option>
        {value && !list.some((i) => i.id === value) && (
          <option value={value}>已失效</option>
        )}
        {list.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
          </option>
        ))}
      </select>
    </Field>
  )
}
export function FieldsGrid({
  f,
  set,
  names,
}: {
  f: Fields
  set: (f: Fields) => void
  names: Fields
}) {
  return (
    <div className="ir-fields">
      {Object.entries(names).map(([k, title]) => (
        <Text
          key={k}
          {...{ f, set, k, title }}
          long={[
            "note",
            "issues",
            "prefix",
            "suffix",
            "presetNegative",
          ].includes(k)}
        />
      ))}
    </div>
  )
}
export function Checks({
  list,
  value,
  change,
}: {
  list: Item[]
  value: string
  change: (s: string) => void
}) {
  const selected = ids(value)
  return (
    <div className="im-checks">
      {list.map((i) => (
        <label key={i.id}>
          <input
            type="checkbox"
            checked={selected.includes(i.id)}
            onChange={(e) =>
              change(
                (e.target.checked
                  ? [...selected, i.id]
                  : selected.filter((id) => id !== i.id)
                ).join(",")
              )
            }
          />{" "}
          {i.name}
        </label>
      ))}
      {!list.length && "暂无可选项"}
    </div>
  )
}
export function Parts({ f, set }: Pick<Data, "f" | "set">) {
  const order = f.promptOrder?.split("|") || partsOrder,
    off = f.inactiveParts?.split("|") || []
  return (
    <Tools>
      {order.map((k, i) => (
        <span className="im-part" key={k}>
          <label>
            <input
              type="checkbox"
              checked={!off.includes(k)}
              onChange={(e) =>
                set({
                  ...f,
                  inactiveParts: (e.target.checked
                    ? off.filter((v) => v !== k)
                    : [...off, k]
                  ).join("|"),
                })
              }
            />{" "}
            {k}
          </label>
          {i > 0 && (
            <button
              type="button"
              aria-label={"前移" + k}
              onClick={() => {
                const next = [...order]
                next.splice(i, 1)
                next.splice(i - 1, 0, k)
                set({ ...f, promptOrder: next.join("|") })
              }}
            >
              ←
            </button>
          )}
        </span>
      ))}
    </Tools>
  )
}
export function Rules({ f, set }: Pick<Data, "f" | "set">) {
  const rules = decode<Record<string, Fields>>(f.policy, {})
  return (
    <div className="im-scroll">
      <table>
        <thead>
          <tr>
            {["参考类型", "输入规则", "建议强度", "阶段", "数量上限"].map(
              (k) => (
                <th key={k}>{k}</th>
              )
            )}
          </tr>
        </thead>
        <tbody>
          {["原图", ...roles].map((r) => {
            const v = rules[r] || {},
              patch = (k: string, x: string) =>
                set({
                  ...f,
                  policy: JSON.stringify({ ...rules, [r]: { ...v, [k]: x } }),
                })
            return (
              <tr key={r}>
                <td>{r === "原图" ? "身份原图" : r}</td>
                {Object.entries({
                  use: ["可选", "必需", "禁用"],
                  strength: ["默认", "低", "中", "高"],
                  phase: [
                    "全部阶段",
                    "构图",
                    "造型",
                    "场景",
                    "融合",
                    "细节修复",
                  ],
                }).map(([k, options]) => (
                  <td key={k}>
                    <Choose
                      label={r + k}
                      value={v[k] || options[0]}
                      options={options}
                      change={(x) => patch(k, x)}
                    />
                  </td>
                ))}
                <td>
                  <Input
                    type="number"
                    min={1}
                    aria-label={r + "数量"}
                    value={v.limit || ""}
                    onChange={(e) => patch("limit", e.target.value)}
                  />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
export function Layers({ f, set, items }: Data) {
  const list = layers(f),
    save = (a: Fields[]) => set(stack(f, a))
  return (
    <div className="im-stack">
      <Select
        label="添加 LoRA"
        empty="选择已登记的训练版本"
        list={assets(items, "LoRA").filter(
          (x) =>
            !list.some((y) => y.id === x.id) &&
            (!f.modelId || !x.fields.modelId || x.fields.modelId === f.modelId)
        )}
        change={(i) => i && save([...list, layer(i)])}
      />
      {list.map((v, i) => {
        const patch = (next: Fields) =>
          save(list.map((x, j) => (j === i ? next : x)))
        return (
          <div className="im-box" key={i}>
            <Tools>
              <label>
                <input
                  type="checkbox"
                  checked={!v.off}
                  onChange={(e) =>
                    patch({ ...v, off: e.target.checked ? "" : "1" })
                  }
                />{" "}
                {v.name || v.file}
              </label>
              <Action
                disabled={!i}
                on={() => {
                  const a = [...list]
                  a.splice(i, 1)
                  a.splice(i - 1, 0, v)
                  save(a)
                }}
              >
                上移
              </Action>
              <Action on={() => save(list.filter((_, j) => i !== j))}>
                移除
              </Action>
            </Tools>
            <FieldsGrid
              f={v}
              set={patch}
              names={{ weight: "权重", trigger: "触发词", phase: "生效阶段" }}
            />
            <label>
              <input
                type="checkbox"
                checked={!v.noTrigger}
                onChange={(e) =>
                  patch({ ...v, noTrigger: e.target.checked ? "" : "1" })
                }
              />{" "}
              自动加入触发词
            </label>
          </div>
        )
      })}
    </div>
  )
}
const restoreKeys = new Set([...params, "preset", "presetName", "presetRev"])
export function ModelParams({ items, f, set }: Data) {
  const [stash, keep] = useState<Record<string, Fields>>({})
  const models = assets(items, "基础模型")
  const change = (v: Fields) => {
    if (v.provider === f.provider) return set(v)
    keep({ ...stash, [f.provider]: f })
    const compatible = (p: string) => !["GPT", "Gemini", "手动"].includes(p)
    if (
      compatible(f.provider) &&
      compatible(v.provider) &&
      !stash[v.provider]
    ) {
      const env = assets(items, "运行环境").find(
        (x) => x.fields.provider === v.provider
      )
      return set(
        runtime(
          {
            ...f,
            provider: v.provider,
            preset: "",
            presetName: "",
            presetRev: "",
            extra: "",
          },
          env
        )
      )
    }
    const m = models.find((x) => x.fields.provider === v.provider)
    const clean = runtime({
      ...v,
      modelId: "",
      modelVersion: "",
      stack: "",
      capabilities: "",
      maxInputs: "",
      adapterHash: "",
      mode: "",
      sampler: "",
      scheduler: "",
      denoise: "",
      quantization: "",
      seedMode: "",
      size: m?.fields.size || v.size,
    })
    const restored = stash[v.provider]
    const neutral = Object.fromEntries(
      Object.entries(v).filter(([k]) => !restoreKeys.has(k))
    )
    set(
      restored
        ? {
            ...neutral,
            ...Object.fromEntries(
              Object.entries(restored).filter(([k]) => restoreKeys.has(k))
            ),
          }
        : m
          ? setModel(clean, m)
          : clean
    )
  }
  const cap = decode<Fields>(f.capabilities, {})
  return (
    <div className="im-stack">
      <div className="ir-fields">
        <Select
          label="模型档案"
          list={models.filter(
            (m) =>
              m.fields.provider === f.provider ||
              f.provider === "手动" ||
              (!["GPT", "Gemini"].includes(f.provider) &&
                !["GPT", "Gemini"].includes(m.fields.provider))
          )}
          value={f.modelId}
          empty="自定义模型"
          change={(m) =>
            set(
              m
                ? setModel(f, m)
                : {
                    ...f,
                    modelId: "",
                    capabilities: "",
                    maxInputs: "",
                    modelVersion: "",
                  }
            )
          }
        />
        <Select
          label="运行环境"
          list={assets(items, "运行环境").filter(
            (x) => x.fields.provider === f.provider
          )}
          value={f.runtimeId}
          change={(x) => set(runtime(f, x))}
          empty="手动交接"
        />
        <Field title="生成模式">
          <Choose
            label="生成模式"
            value={f.mode || "自动"}
            options={["自动", "文生图", "图生图", "局部重绘", "扩图"].filter(
              (k) => cap[k] !== "不支持"
            )}
            change={(x) => set({ ...f, mode: x === "自动" ? "" : x })}
          />
        </Field>
      </div>
      <Params f={f} set={change} />
      {Object.values(stash).some((saved) => layers(saved).length > 0) &&
        !layers(f).length && (
          <span className="ig-sub">原 LoRA 已暂停，切回原执行方式可恢复。</span>
        )}
      {!["GPT", "Gemini"].includes(f.provider) && (
        <>
          <details>
            <summary>采样与推理</summary>
            <FieldsGrid
              f={f}
              set={set}
              names={{
                sampler: "采样器",
                scheduler: "调度器",
                denoise: "重绘强度",
                quantization: "量化方式",
              }}
            />
            <Field title="Seed 策略">
              <Choose
                label="Seed 策略"
                options={["随机", "固定", "连续"]}
                value={f.seedMode || (f.seed ? "固定" : "随机")}
                change={(v) =>
                  set({
                    ...f,
                    seedMode: v,
                    seed: v === "随机" ? "" : f.seed || "0",
                  })
                }
              />
            </Field>
          </details>
          {cap.LoRA !== "不支持" && (
            <details open={!!layers(f).length}>
              <summary>LoRA 与扩展 · {layers(f).length}</summary>
              <Layers {...{ f, set, items }} />
            </details>
          )}
        </>
      )}
    </div>
  )
}
export function Tabs({
  names,
  value,
  set,
}: {
  names: string[]
  value: string
  set: (s: string) => void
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
export function ModelEditor({
  initial,
  items,
  close,
  persist,
  after,
  problem,
  busy,
}: {
  initial: Item
  close: () => void
  after: (x: Item) => void
  problem: string
  busy: boolean
} & Pick<Workspace, "persist" | "items">) {
  const [item, update] = useState<Item>(() =>
    initial.id.startsWith("default-")
      ? { ...initial, id: "", name: initial.name + " · 副本" }
      : initial
  )
  useEditorRecovery(initial, item, update)
  const f = item.fields,
    set = (fields: Fields) => update({ ...item, fields }),
    patch = (k: string, v: string) => set({ ...f, [k]: v })
  const [tab, select] = useState("基本信息"),
    [error, tell] = useState("")
  const preset = item.kind === "preset",
    base = f.type === types[0],
    adapter = f.type === types[1],
    env = f.type === types[2]
  const cap = decode<Fields>(f.capabilities, {})
  const check = preset
    ? issues(f, undefined, items)
    : { errors: [], warnings: [] }
  const inputs = { f, set, items }
  function submit() {
    const issue = validate(item) || check.errors[0]
    if (issue) return tell(issue)
    if (base && !f.model?.trim()) return tell("请填写模型标识")
    if (adapter && (!f.file || !f.modelId || !f.series))
      return tell("请填写系列、基础模型和文件名")
    if (env && !f.provider) return tell("请选择执行方式")
    const next = {
      ...item,
      id: item.id || crypto.randomUUID(),
      fields: preset && f.stack ? stack(f, layers(f)) : f,
    }
    persist([next], () => {
      close()
      after(next)
    })
  }
  return (
    <Modal
      title={(item.rev ? "编辑" : "新建") + (preset ? "预设" : f.type)}
      close={close}
    >
      <Tabs
        names={[
          "基本信息",
          ...(preset
            ? ["生成参数", "参考策略", "提示词组装"]
            : base
              ? ["生成能力"]
              : []),
        ]}
        value={tab}
        set={select}
      />
      {tab === "基本信息" && (
        <>
          <Field title="名称">
            <Input
              aria-label="名称"
              value={item.name}
              onChange={(e) => update({ ...item, name: e.target.value })}
            />
          </Field>
          {(env || base) && (
            <Field title="执行方式">
              <Choose
                label="执行方式"
                options={providers}
                value={f.provider}
                change={(v) => patch("provider", v)}
              />
            </Field>
          )}
          {base && (
            <FieldsGrid
              {...inputs}
              names={{
                model: "模型标识",
                version: "模型版本",
                family: "模型系列",
                source: "来源地址",
                license: "授权信息",
                requirements: "运行要求",
                size: "推荐尺寸",
                precision: "推荐精度",
                steps: "推理步数",
                cfg: "CFG",
              }}
            />
          )}
          {adapter && (
            <>
              <Select
                label="基础模型"
                list={assets(items, "基础模型")}
                value={f.modelId}
                change={(x) =>
                  set({
                    ...f,
                    modelId: x?.id || "",
                    model: x?.fields.model || "",
                  })
                }
              />
              <FieldsGrid
                {...inputs}
                names={{
                  series: "系列",
                  category: "类型",
                  checkpoint: "训练步数",
                  trigger: "触发词",
                  weight: "推荐权重",
                  range: "推荐权重范围",
                  file: "文件名",
                  path: "本机路径或远程来源",
                  hash: "SHA-256",
                  training: "训练记录 ID（逗号分隔）",
                }}
              />
            </>
          )}
          {env && (
            <>
              <FieldsGrid
                {...inputs}
                names={{
                  workflow: "工作流及版本",
                  modelRoot: "模型目录",
                  adapterRoot: "LoRA 目录",
                  outputRoot: "输出目录",
                  format: "任务包格式",
                  precision: "默认精度",
                }}
              />
              <b>支持模型 · 未选时不限制</b>
              <Checks
                list={assets(items, "基础模型")}
                value={f.models}
                change={(v) => patch("models", v)}
              />
            </>
          )}
          <FieldsGrid
            {...inputs}
            names={{
              folders: "收藏夹路径",
              tags: "标签",
              scene: "适用场景",
              issues: "已知问题",
              reason: "版本说明",
            }}
          />
          <Text
            f={{ note: item.note }}
            set={(v) => update({ ...item, note: v.note })}
            k="note"
            title="使用说明"
            long
          />
        </>
      )}
      {tab === "生成能力" && (
        <>
          <FieldsGrid
            {...inputs}
            names={{
              maxInputs: "最大输入张数",
              sizes: "支持的尺寸与比例",
              limits: "输出限制",
            }}
          />
          <div className="ir-fields">
            {caps.map((k) => (
              <Field key={k} title={k}>
                <Choose
                  label={k}
                  options={["待确认", "支持", "不支持"]}
                  value={cap[k] || "待确认"}
                  change={(v) =>
                    patch("capabilities", JSON.stringify({ ...cap, [k]: v }))
                  }
                />
              </Field>
            ))}
          </div>
        </>
      )}
      {tab === "生成参数" && <ModelParams {...inputs} />}
      {tab === "参考策略" && <Rules {...inputs} />}
      {tab === "提示词组装" && (
        <>
          <Parts {...inputs} />
          <FieldsGrid
            {...inputs}
            names={{
              prefix: "模型前缀",
              suffix: "补充要求",
              presetNegative: "预设负面提示词",
            }}
          />
        </>
      )}
      {!!check.warnings.length && (
        <span className="ig-sub">{check.warnings.join(" · ")}</span>
      )}
      <div className="ir-save">
        <span role="alert" className="mr-auto text-destructive">
          {error || problem || check.errors.join(" · ")}
        </span>
        <Action on={close}>取消</Action>
        <Action active disabled={busy} on={submit}>
          保存
        </Action>
      </div>
    </Modal>
  )
}
