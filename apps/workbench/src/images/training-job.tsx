import { useState } from "react"
import { type Item, type Fields } from "./model"
import { Action, Tools, Modal } from "./gallery"
import { Text } from "./controls"
import { FieldsGrid, Checks } from "./model-fields"
import { FileButton } from "./training-data"
import { downloadTraining, recover } from "./training-files"
import { ids, versionName, jobSets, yaml } from "./training"
import { operation } from "./client"
import type { Workspace } from "./workspace-types"

export function Job({
  job,
  all,
  persist,
  view,
  edit,
  problem,
}: {
  job: Item
  all: Item[]
  persist: Workspace["persist"]
  view: (i: Item) => void
  edit: (i: Item) => void
  problem: string
}) {
  const f = job.fields,
    config = all.find((i) => i.id === f.config)!,
    sets = jobSets(job, all)
  const [note, tell] = useState(""),
    [busy, lock] = useState(false),
    [inputs, set] = useState<Fields>({}),
    [changes, review] = useState<Item[]>([])
  const v = yaml(config.fields.yaml),
    model = all.find((i) => i.id === f.modelId)
  const save = (fields: Fields) =>
    persist([{ ...job, fields: { ...f, ...fields } }], () => set({}))
  async function act(fn: () => Promise<void>) {
    lock(true)
    tell("处理中…")
    try {
      await fn()
    } catch (e) {
      tell(
        e instanceof TypeError && e.message === "Failed to fetch"
          ? "本机服务连接中断，请检查工作台并重试。"
          : String(e)
      )
    } finally {
      lock(false)
    }
  }
  async function pack(file?: File) {
    if (Object.keys(inputs).some((k) => k !== "directory"))
      throw Error("请先保存已修改的实验信息")
    await downloadTraining(job, file)
    tell("训练材料已导出")
  }
  const upload = (files: File[]) =>
    act(async () => {
      if (Object.keys(inputs).some((k) => k !== "directory"))
        throw Error("请先保存已修改的实验信息")
      const result = await recover(
        job,
        config,
        all,
        files,
        inputs.directory || ""
      )
      review(result.changes)
      tell(result.warnings.join(" · "))
    })
  const values = { ...f, ...inputs }
  const final = changes.at(-1)
  function dismiss() {
    for (const i of changes)
      for (const p of i.outputs)
        if (p.src.startsWith("blob:")) URL.revokeObjectURL(p.src)
    review([])
  }
  return (
    <section className="ig-wrap" inert={busy}>
      <Tools>
        <strong>
          {job.name} ·{" "}
          {f.state === "已评估"
            ? "已评估"
            : f.weights || f.samples
              ? "已有产物"
              : "待补充产物"}
        </strong>
        {f.state === "草稿" && <Action on={() => edit(job)}>编辑实验</Action>}
        <Action
          on={() =>
            act(async () => {
              const data = await operation<{
                images: number
                errors: string[]
                warnings: string[]
              }>("validateTraining", { ids: [job.id] })
              tell(
                [
                  data.errors.length
                    ? "检查失败"
                    : "校验通过 · " + data.images + " 张原件",
                  ...data.errors,
                  ...data.warnings,
                ].join(" · ")
              )
            })
          }
        >
          检查训练材料
        </Action>
        <Action on={() => act(() => pack())}>导出训练材料</Action>
        <FileButton
          title="增量导出 · 选旧清单"
          accept=".json"
          run={(files) => act(() => pack(files[0]))}
        />
      </Tools>
      {note && <p role="status">{note}</p>}
      <div className="im-box">
        <Tools>
          <b>训练输入</b>
          {sets.map((d) => (
            <Action key={d.id} on={() => view(d)}>
              {versionName(d)} × {f["repeat." + d.id] || 1}
            </Action>
          ))}
          <Action on={() => view(config)}>{versionName(config)}</Action>
          {model && <Action on={() => view(model)}>{model.name}</Action>}
        </Tools>
        <p>
          {[
            f.platform,
            config.fields.framework,
            f.environment,
            f.mode,
            v.model.name_or_path,
            v.train.steps && v.train.steps + " 步",
            v.network.linear && "Rank " + v.network.linear,
            v.train.lr && "LR " + v.train.lr,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <p className="ig-sub">{job.note}</p>
        <details>
          <summary>验证方案及备注</summary>
          <p className="whitespace-pre-wrap">
            {[f.prompts, f.seed && "基础 Seed " + f.seed, f.instructions]
              .filter(Boolean)
              .join("\n")}
          </p>
          <Tools>
            {all
              .filter(
                (i) =>
                  ids(f.validationWords).includes(i.id) ||
                  [f.validationRole, f.validationPrompt, f.initial].includes(
                    i.id
                  )
              )
              .map((i) => (
                <Action key={i.id} on={() => view(i)}>
                  {i.name}
                </Action>
              ))}
          </Tools>
        </details>
      </div>
      <div className="im-box">
        <Tools>
          <b>导入训练结果</b>
          <FileButton title="选择权重、预览、清单或 ZIP" run={upload} />
          <FileButton title="导入结果目录" folder run={upload} />
        </Tools>
        <Text
          title="权重所在目录（可选，仅登记路径）"
          f={inputs}
          set={set}
          k="directory"
          placeholder="预览按 sample_step600_0.jpg 匹配"
        />
        <details>
          <summary>关联已有 LoRA · {ids(values.weights).length}</summary>
          <Checks
            list={all.filter(
              (i) => i.fields.type === "LoRA" && i.fields.modelId === f.modelId
            )}
            value={values.weights || ""}
            change={(weights) => set({ ...inputs, weights })}
          />
        </details>
        <FieldsGrid
          names={{
            externalId: "外部实验编号",
            experimentTool: "实验工具及版本",
            elapsed: "实际耗时",
            experimentNotes: "实验备注",
          }}
          f={values}
          set={(v) =>
            set(
              Object.fromEntries(
                Object.entries(v).filter(([k, x]) => x !== f[k])
              )
            )
          }
        />
        {f.experimentSummary && <p>{f.experimentSummary}</p>}
        <Tools>
          <Action
            active
            disabled={!Object.keys(inputs).some((k) => k !== "directory")}
            on={() => {
              const next = { ...inputs }
              delete next.directory
              save(next)
            }}
          >
            保存实验信息
          </Action>
        </Tools>
      </div>
      {final && (
        <Modal title="确认导入训练结果" close={dismiss}>
          <p>
            {job.name} ·{" "}
            {final.fields.state === "已回收" ? "含最终权重" : "部分产物"} · 关联{" "}
            {ids(final.fields.weights).length} 个权重，
            {ids(final.fields.samples).length} 张预览
          </p>
          {changes.slice(0, -1).map((x) => (
            <div key={x.id}>
              {x.name} · {x.fields.file || x.outputs[0]?.detail}{" "}
              <span className="ig-sub">{x.fields.hash}</span>
            </div>
          ))}
          <p>{problem || note}</p>
          <Action active on={() => persist(changes, dismiss)}>
            确认写入
          </Action>
        </Modal>
      )}
    </section>
  )
}
