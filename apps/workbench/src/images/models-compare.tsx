import { useState } from "react"
import { Field, Picture } from "./controls"
import { Action, Tools } from "./gallery"
import { Checks, Select } from "./model-fields"
import { Compare } from "./model-lab"
import { matches, presetFor, unique } from "./generation"
import type { Item } from "./model"
import { changed, frames, history, results, runs, summary, type W } from "./models-shared"
import { Outcomes } from "./models-detail"

export function Matrix({ peers, w }: { peers: Item[]; w: W }) {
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
export function Comparisons({ w }: { w: W }) {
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
