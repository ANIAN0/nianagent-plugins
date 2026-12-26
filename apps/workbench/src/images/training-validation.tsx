import { useState } from "react"
import type { Workspace } from "./workspace-types"
import { Lab } from "./model-lab"
import { Tools, Action, Gallery } from "./gallery"
import { Upload } from "./controls"
import { exportTasks } from "./client"
import { matches, presetFor } from "./generation"
import type { Item } from "./model"

export function Validation({
  w,
  catalog,
  job,
  current,
  presets,
  compare,
}: {
  w: Workspace & { problem: string; busy: boolean }
  catalog: Item[]
  job: Item
  current: Item
  presets: Item[]
  compare: (v: Item[]) => void
}) {
  const [lab, toggle] = useState(false),
    [note, tell] = useState("")
  const list = w.items.filter(
    (i) => i.kind === "run" && i.fields.validationJob === job.id
  )
  const pack = async (rows: Item[]) => {
    try {
      tell("正在打包…")
      await exportTasks(rows)
      tell("已生成验证包")
    } catch (e) {
      tell(String(e))
    }
  }
  const publish = (rows: Item[]) => {
    const ready = rows.filter(
      (i) =>
        i.outputs.length &&
        !catalog.some((a) => a.fields.validationSource === i.id)
    )
    if (ready.length)
      w.persist(
        ready.map((r) => ({
          ...r,
          id: crypto.randomUUID(),
          shelf: "",
          rev: 0,
          fields: { ...r.fields, validationSource: r.id, stage: "验证选片" },
        }))
      )
    else tell("所选记录已转为正式成片或尚未回填")
  }
  return (
    <section className="im-box">
      <Tools>
        <strong>创作场景验证 · {list.length}</strong>
        <Action active on={() => toggle(true)}>
          新建验证实验
        </Action>
      </Tools>
      {note && <p role="status">{note}</p>}
      {!!list.length && (
        <Gallery
          size={180}
          placeholder="搜索验证任务"
          tiles={list.map((i) => ({
            id: i.id,
            item: i,
            title: [
              i.fields.checkpoint ? i.fields.checkpoint + " 步" : "底模",
              i.fields.weight && "权重 " + i.fields.weight,
              i.fields.seed && "Seed " + i.fields.seed,
            ]
              .filter(Boolean)
              .join(" · "),
            search: i.name,
            photo: i.outputs[0] || i.photos[0],
            info: [i.fields.characterName, i.fields.promptName, i.name]
              .filter(Boolean)
              .join(" · "),
            badge: i.outputs.length ? "已回填" : "待回填",
            footer: (
              <Tools>
                <Action on={() => pack([i])}>导出</Action>
                <Upload
                  role="验证结果"
                  add={(photos) =>
                    w.persist([{ ...i, outputs: [...i.outputs, ...photos] }])
                  }
                >
                  回填
                </Upload>
                {!!i.outputs.length && (
                  <Action
                    disabled={catalog.some(
                      (a) => a.fields.validationSource === i.id
                    )}
                    on={() => publish([i])}
                  >
                    转正式成片
                  </Action>
                )}
              </Tools>
            ),
          }))}
          actions={(v) => (
            <>
              <Action on={() => pack(v.map((x) => x.item))}>批量导出</Action>
              <Action on={() => publish(v.map((x) => x.item))}>
                转正式成片
              </Action>
              <Action
                disabled={v.filter((t) => t.item.outputs.length).length < 2}
                on={() =>
                  compare(v.map((t) => t.item).filter((i) => i.outputs.length))
                }
              >
                对比验证
              </Action>
            </>
          )}
        />
      )}
      {lab && (
        <Lab
          {...w}
          list={[presets[0] || presetFor(current, catalog)]}
          items={catalog.filter(
            (i) => i.kind !== "preset" || matches(i.fields, current)
          )}
          persist={(jobs, done) =>
            w.persist(
              jobs.map((i) => ({
                ...i,
                shelf: "training",
                fields: {
                  ...i.fields,
                  stage: "训练验证",
                  validationJob: job.id,
                },
              })),
              done
            )
          }
          close={() => toggle(false)}
        />
      )}
    </section>
  )
}
