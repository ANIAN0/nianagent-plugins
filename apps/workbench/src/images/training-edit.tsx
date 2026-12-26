import { useEditorRecovery } from "./drafts"
import { useState } from "react"
import { type Item, type Fields, validate, defaultsFor } from "./model"
import { Action, Tools, Gallery } from "./gallery"
import { Field, Text, Choose } from "./controls"
import { FieldsGrid, Checks, Select } from "./model-fields"
import { Dataset, FileButton } from "./training-data"
import { saveFile } from "./training-files"
import {
  ids,
  trainList,
  isVersion,
  versionName,
  jobSets,
  platforms,
  yaml,
  stringify,
  checkTraining,
  quality,
  dataPhotos,
} from "./training"
import type { Workspace } from "./workspace-types"
const goals = [
  "摄影风格",
  "人物身份",
  "体型",
  "服装",
  "场景",
  "动作",
  "综合",
  "自定义",
]
function Configuration({ f, set }: { f: Fields; set: (f: Fields) => void }) {
  let config: ReturnType<typeof yaml> | undefined,
    error = ""
  try {
    config = yaml(f.yaml)
  } catch (e) {
    error = String(e)
  }
  const groups = {
    network: { linear: "Rank", linear_alpha: "Alpha" },
    train: {
      steps: "训练步数",
      batch_size: "批量",
      lr: "学习率",
      optimizer: "优化器",
      dtype: "训练精度",
      gradient_accumulation: "梯度累积",
      gradient_accumulation_steps: "梯度累积步数",
    },
    model: { name_or_path: "训练底模路径", arch: "架构" },
    save: { save_every: "保存间隔", dtype: "保存精度" },
    sample: {
      sample_every: "采样间隔",
      width: "宽",
      height: "高",
      seed: "验证 Seed",
      sample_steps: "采样步数",
      guidance_scale: "CFG",
    },
  }
  return (
    <div className="ig-wrap">
      <Tools>
        <FileButton
          title="导入 YAML"
          accept=".yaml,.yml"
          run={async (files) =>
            set({ ...f, yaml: await files[0].text(), source: files[0].name })
          }
        />
        <Action on={() => saveFile("train.yaml", new Blob([f.yaml || ""]))}>
          下载 YAML
        </Action>
        <span className="ig-sub">{f.source}</span>
      </Tools>
      {config && f.framework === "AI Toolkit" && (
        <div className="ir-fields">
          {Object.entries(groups).flatMap(([g, names]) =>
            Object.entries(names).map(([key, title]) => {
              const section = config![g as keyof typeof groups]
              if (!(key in section)) return null
              return (
                <Field title={title} key={g + key}>
                  <input
                    key={String(section[key])}
                    className="ir-select"
                    defaultValue={String(section[key])}
                    onBlur={(e) => {
                      if (e.target.value === String(section[key])) return
                      section[key] =
                        typeof section[key] === "number"
                          ? Number(e.target.value)
                          : e.target.value
                      set({ ...f, yaml: stringify(config!.doc) })
                    }}
                  />
                </Field>
              )
            })
          )}
        </div>
      )}
      <Field title="YAML">
        <textarea
          className="it-yaml"
          rows={18}
          spellCheck={false}
          value={f.yaml || ""}
          onChange={(e) => set({ ...f, yaml: e.target.value })}
        />
      </Field>
      {error && <p className="text-destructive">{error}</p>}
    </div>
  )
}
export function TrainingEdit({
  initial,
  all,
  persist,
  close,
  problem,
  busy,
  done,
}: {
  initial: Item
  all: Item[]
  persist: Workspace["persist"]
  close: () => void
  problem: string
  busy: boolean
  done: (i: Item) => void
}) {
  const [i, edit] = useState(initial),
    [error, tell] = useState("")
  useEditorRecovery(initial, i, edit)
  const f = i.fields,
    t = f.type,
    set = (fields: Fields) => edit({ ...i, fields }),
    patch = (k: string, v: string) => set({ ...f, [k]: v })
  const derived = t === "配置" || t === "数据集",
    job = t === "任务",
    projects = trainList(all, "项目").filter(
      (p) => !p.fields.archived || p.id === f.project
    ),
    roles = all.filter((a) => a.kind === "character" && !a.shelf),
    models = all.filter((a) => a.fields.type === "基础模型"),
    weights = all.filter(
      (a) => a.fields.type === "LoRA" && a.fields.modelId === f.modelId
    )
  const pick = (
    label: string,
    k: string,
    list: Item[],
    change?: (a?: Item) => void
  ) => (
    <Select
      label={label}
      value={f[k]}
      list={list}
      change={change || ((a) => patch(k, a?.id || ""))}
    />
  )
  const choose = (label: string, k: string, options: string[]) => (
    <Field title={label}>
      <Choose
        label={label}
        options={options}
        value={f[k] || ""}
        change={(v) => patch(k, v)}
      />
    </Field>
  )
  const versions = (type: string) =>
    trainList(all, type)
      .filter(
        (a) =>
          isVersion(a) &&
          !all.find((x) => x.id === a.fields.parent)?.fields.archived
      )
      .map((x) => ({ ...x, name: versionName(x) }))
  const archived = all.filter((a) => a.fields.parent === i.id && isVersion(a))
  function save(publish: boolean) {
    const next = i
    const v = {
      ...next,
      rev: 0,
      id: crypto.randomUUID(),
      fields: {
        ...next.fields,
        parent: i.id,
        version: String(
          1 + Math.max(0, ...archived.map((x) => Number(x.fields.version)))
        ),
      },
    }
    const message = validate(next) || checkTraining(publish ? v : next, all)
    if (message) return tell(message)
    if (job && f.platform === "自定义" && !f.environment)
      return tell("请填写平台名称与环境")
    if (job && f.seed && !/^\d+$/.test(f.seed)) return tell("请填写有效 Seed")
    if (
      publish &&
      t === "数据集" &&
      quality(i.photos, f.trigger).some((p) => p.length) &&
      !confirm("部分标注为空或缺少触发词，仍要发布吗？")
    )
      return
    tell("")
    persist(publish ? [next, v] : [next], () => done(publish ? v : next))
  }
  const role = roles.find((a) => a.id === f.validationRole)
  const refs = all.filter(
    (a) =>
      a.kind === "reference" && !a.shelf && a.fields.referenceType !== "set"
  )
  const sets = jobSets(i, all)
  return (
    <section className="ig-wrap">
      <div className="it-bar">
        <Tools>
          <Action
            on={() => {
              if (i === initial || confirm("放弃未保存的变更？")) close()
            }}
          >
            返回
          </Action>
          <strong>
            {i.rev ? "编辑" : "新建"}
            {job ? "实验" : t}
          </strong>
          <span className="flex-1" />
          <Action active={!derived} disabled={busy} on={() => save(false)}>
            保存{job ? "实验" : derived ? "草稿" : ""}
          </Action>
          {derived && (
            <Action active disabled={busy} on={() => save(true)}>
              发布 v{archived.length + 1}
            </Action>
          )}
        </Tools>
        {(error || problem) && (
          <p className="text-destructive">{error || problem}</p>
        )}
      </div>
      <div className="im-box">
        <div className="ir-fields">
          <Text
            title={(job ? "实验" : t) + "名称"}
            k="name"
            f={{ name: i.name }}
            set={(v) => edit({ ...i, name: v.name })}
          />
          {t === "项目" ? (
            <>
              {choose("训练目标", "goal", goals)}
              {pick("训练对象", "subject", roles)}
              {pick("验证角色", "validationRole", roles)}
              {pick("推荐角色", "recommendedRole", roles)}
            </>
          ) : (
            pick("所属项目", "project", projects, (a) =>
              edit({
                ...i,
                fields: {
                  ...f,
                  project: a?.id || "",
                  trigger: a?.fields.trigger || f.trigger || "",
                  validationRole:
                    f.validationRole || a?.fields.validationRole || "",
                },
                photos:
                  job && !f.validationRole && a?.fields.validationRole
                    ? [
                        ...i.photos,
                        ...roles
                          .filter((r) => r.id === a.fields.validationRole)
                          .flatMap((r) =>
                            defaultsFor(r).map((p) => ({ ...p, origin: r.id }))
                          ),
                      ]
                    : i.photos,
              })
            )
          )}
          <Text f={f} set={set} title="触发词" k="trigger" />
          {t === "配置" && (
            <>
              {pick("关联底模", "modelId", models)}
              {choose("框架", "framework", [
                "AI Toolkit",
                "kohya_ss",
                "自定义 YAML",
              ])}
            </>
          )}
          {job && (
            <>
              {pick("配置版本", "config", versions("配置"), (a) => {
                let sample: Record<string, unknown> = {}
                if (a) sample = yaml(a.fields.yaml).sample
                set({
                  ...f,
                  config: a?.id || "",
                  trigger: f.trigger || a?.fields.trigger || "",
                  modelId: a?.fields.modelId || "",
                  initial: "",
                  initialPath: "",
                  prompts: Array.isArray(sample.prompts)
                    ? sample.prompts.join("\n")
                    : "",
                  seed: String(sample.seed ?? ""),
                })
              })}
              {choose("实验平台", "platform", platforms)}
              {choose("起点", "mode", ["从头训练", "权重起训", "断点续训"])}
              {f.mode === "权重起训" && (
                <>
                  {pick("初始 LoRA", "initial", weights, (a) =>
                    set({
                      ...f,
                      initial: a?.id || "",
                      initialPath: a?.fields.path || "",
                    })
                  )}
                  <Text f={f} set={set} title="平台权重路径" k="initialPath" />
                </>
              )}
              {f.mode === "断点续训" && (
                <Text
                  f={f}
                  set={set}
                  title="包含优化器及完整状态的恢复目录"
                  k="resume"
                />
              )}
            </>
          )}
        </div>
        <Text
          title="备注"
          k="note"
          f={{ note: i.note }}
          set={(v) => edit({ ...i, note: v.note })}
        />
        {t === "项目" && (
          <FieldsGrid
            f={f}
            set={set}
            names={{ keep: "固定特征", vary: "变化特征", criteria: "验收标准" }}
          />
        )}
      </div>
      {t === "配置" && <Configuration f={f} set={set} />}
      {t === "数据集" && <Dataset item={i} all={all} set={edit} />}
      {job && (
        <>
          <div className="im-box">
            <strong>数据集版本</strong>
            <Checks
              list={versions("数据集")}
              value={f.sets || ""}
              change={(v) => patch("sets", v)}
            />
            <div className="ir-fields">
              {sets.map((d) => (
                <Text
                  key={d.id}
                  f={f}
                  set={set}
                  k={"repeat." + d.id}
                  title={
                    versionName(d) +
                    " · " +
                    dataPhotos(d).length +
                    " 张 × 重复次数"
                  }
                  placeholder="1"
                />
              ))}
            </div>
            <span>
              每轮{" "}
              {sets.reduce(
                (a, d) =>
                  a +
                  dataPhotos(d).reduce((n, p) => n + Number(p.repeat || 1), 0) *
                    Number(f["repeat." + d.id] || 1),
                0
              )}{" "}
              个训练样本
            </span>
          </div>
          <div className="im-box">
            <strong>实验环境与材料路径</strong>
            <FieldsGrid
              f={f}
              set={set}
              names={{
                environment: "平台 / GPU / 显存",
                device: "设备",
                modelPath: "平台底模路径",
                output: "输出目录",
                instructions: "实验说明",
              }}
            />
          </div>
          <div className="im-box">
            <strong>固定验证方案</strong>
            <div className="ir-fields">
              {pick("验证角色", "validationRole", roles, (a) =>
                edit({
                  ...i,
                  fields: { ...f, validationRole: a?.id || "" },
                  photos: [
                    ...(a
                      ? defaultsFor(a).map((p) => ({ ...p, origin: a.id }))
                      : []),
                    ...i.photos.filter((p) => p.origin !== role?.id),
                  ],
                })
              )}
              {pick(
                "追加提示词",
                "validationPrompt",
                all.filter((a) => a.kind === "prompt" && !a.shelf),
                (a) =>
                  set({
                    ...f,
                    validationPrompt: a?.id || "",
                    prompts: [f.prompts, a?.fields.prompt]
                      .filter(Boolean)
                      .join("\n"),
                  })
              )}
              <Text title="基础 Seed" f={f} k="seed" set={set} />
            </div>
            <Text
              title="验证用词 · 每行一个样本"
              f={f}
              k="prompts"
              set={set}
              long
            />
            <details>
              <summary>验证参考图 · {i.photos.length}</summary>
              <Checks
                list={refs}
                value={f.validationRefs || ""}
                change={(v) =>
                  edit({
                    ...i,
                    fields: { ...f, validationRefs: v },
                    photos: [
                      ...i.photos.filter(
                        (p) => !ids(f.validationRefs).includes(p.origin)
                      ),
                      ...refs
                        .filter((r) => ids(v).includes(r.id))
                        .flatMap((r) =>
                          r.photos.map((p) => ({ ...p, origin: r.id }))
                        ),
                    ],
                  })
                }
              />
            </details>
            {!!i.photos.length && (
              <Gallery
                size={128}
                tiles={i.photos.map((photo, k) => ({
                  photo,
                  title: photo.role,
                  id: String(k),
                }))}
                actions={(v) => (
                  <Action
                    on={() =>
                      edit({
                        ...i,
                        photos: i.photos.filter(
                          (_, k) => !v.some((t) => +t.id === k)
                        ),
                      })
                    }
                  >
                    移除验证图
                  </Action>
                )}
              />
            )}
          </div>
        </>
      )}
    </section>
  )
}
