import { useRef, useState } from "react"
import { Input } from "@/ui/input"
import { Choose, Field } from "./controls"
import { Action, Modal, Tools } from "./gallery"
import { Checks, FieldsGrid, Select } from "./model-fields"
import { assets, ids, issues, keys, layer, layers, stack, unique } from "./generation"
import { group, references } from "./reference-model"
import { blank, providers, type Fields, type Item } from "./model"
import { changed, clone, type W } from "./models-shared"

export function Batch({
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
