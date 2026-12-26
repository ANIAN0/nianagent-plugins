import { checkWeights } from "./client"
import { Validation } from "./training-validation"
import { useState, Fragment } from "react"
import { type Workspace } from "./workspace-types"
import { defaultsFor, blank, type Item, type Photo, type Fields } from "./model"
import { Action, Tools, Gallery, Modal } from "./gallery"
import { Picture, Choose, Text } from "./controls"
import { FieldsGrid, Select, Checks } from "./model-fields"
import { Compare } from "./model-lab"
import { apply } from "./studio-apply"
import { matches, presetFor } from "./generation"
import {
  tabs,
  types,
  make,
  ids,
  trainList,
  versionName,
  isVersion,
  unique,
  yaml,
  dataPhotos,
} from "./training"
import { TrainingEdit } from "./training-edit"
import { Job } from "./training-job"
import { exportExperiments, saveFile } from "./training-files"
import { operation } from "./client"

type Props = Workspace & {
  catalog: Item[]
  focus: string
  problem: string
  busy: boolean
  incoming: Photo[]
  consume: () => void
}
const photosOf = (job: Item, all: Item[]) =>
  all
    .filter((x) => ids(job.fields.samples).includes(x.id) && x.outputs.length)
    .sort(
      (a, b) =>
        +a.fields.checkpoint - +b.fields.checkpoint ||
        +a.fields.sampleIndex - +b.fields.sampleIndex
    )
const weightsOf = (job: Item, all: Item[]) =>
  all
    .filter((x) => ids(job.fields.weights).includes(x.id))
    .sort((a, b) => +b.fields.checkpoint - +a.fields.checkpoint)
const uses = (i: Item, weights: Item[]) =>
  ["preset", "run"].includes(i.kind) &&
  !i.shelf &&
  weights.some((w) => matches(i.fields, w))
const card = (i: Item) => ({
  id: i.id,
  item: i,
  title: i.name,
  photo: i.outputs[0] || i.photos[0],
  info: [
    i.fields.characterName,
    i.fields.weight && "权重 " + i.fields.weight,
    i.fields.seed && "Seed " + i.fields.seed,
  ]
    .filter(Boolean)
    .join(" · "),
})
const versions = (all: Item[], i: Item) =>
  all
    .filter(
      (a) => a.fields.parent === (i.fields.parent || i.id) && isVersion(a)
    )
    .sort((a, b) => +b.fields.version - +a.fields.version)
const related = (jobs: Item[], i: Item, all: Item[]) =>
  jobs.filter(
    (j) =>
      j.fields.project === i.id ||
      [i, ...(!isVersion(i) ? versions(all, i) : [])].some((v) =>
        [j.fields.config, ...ids(j.fields.sets)].includes(v.id)
      )
  )
function summary(i: Item) {
  const f = i.fields
  if (f.type === "配置" && f.yaml)
    try {
      const v = yaml(f.yaml)
      return [
        f.framework,
        v.model.name_or_path,
        v.train.steps && v.train.steps + " 步",
        v.train.lr && "LR " + v.train.lr,
      ]
        .filter(Boolean)
        .join(" · ")
    } catch {
      return "YAML 待修正"
    }
  return [
    f.goal,
    f.platform,
    f.trigger,
    i.photos.length ? dataPhotos(i).length + " 张训练图" : "",
    f.type === "任务"
      ? f.weights || f.samples
        ? "已有产物"
        : "待补充产物"
      : "",
  ]
    .filter(Boolean)
    .join(" · ")
}
function Review({
  defaultWeight,
  job,
  all,
  persist,
  close,
  problem,
}: {
  defaultWeight: string
  job: Item
  all: Item[]
  persist: Workspace["persist"]
  close: () => void
  problem: string
}) {
  const [f, set] = useState<Fields>({
    outcome: "候选",
    job: job.id,
    weight: defaultWeight,
  })
  const weights = weightsOf(job, all)
  return (
    <Modal title={"训练评价 · " + job.name} close={close}>
      <Select
        label="评估产物"
        value={f.weight}
        list={weights}
        change={(a) => set({ ...f, weight: a?.id || "" })}
      />
      <Choose
        label="结论"
        options={["候选", "推荐", "待改进", "淘汰"]}
        value={f.outcome}
        change={(outcome) => set({ ...f, outcome })}
      />
      <FieldsGrid
        f={f}
        set={set}
        names={{
          score: "综合评分 1–5",
          strength: "建议强度",
          style: "风格还原",
          identity: "身份保持",
          overfit: "过拟合",
          issues: "问题与改进",
        }}
      />
      <Text title="评价依据" k="basis" long f={f} set={set} />
      {problem}
      <Action
        active
        disabled={
          !f.weight ||
          !f.basis?.trim() ||
          (!!f.score && !/^[1-5]$/.test(f.score))
        }
        on={() =>
          persist(
            [
              make("评估", job.name + " · " + f.outcome, f),
              { ...job, fields: { ...job.fields, state: "已评估" } },
            ],
            close
          )
        }
      >
        保存评价
      </Action>
    </Modal>
  )
}
function Difference({ a, b, close }: { a: Item; b: Item; close: () => void }) {
  const lines = (i: Item) =>
    i.fields.yaml
      ? i.fields.yaml.split("\n").map((s, n) => String(n + 1) + " " + s)
      : i.photos.map((p) =>
          [
            p.detail,
            p.src.slice(0, 10),
            p.role,
            p.angle,
            p.look,
            p.caption,
            p.split,
            p.repeat,
            p.crop,
            p.mirror,
            p.resize,
          ].join(" · ")
        )
  const left = lines(a),
    right = lines(b)
  return (
    <Modal title={versionName(a) + " ↔ " + versionName(b)} close={close}>
      {unique([...left, ...right])
        .filter((l) => left.includes(l) !== right.includes(l))
        .map((l) => (
          <p key={l} className="font-mono text-xs whitespace-pre-wrap">
            {left.includes(l) ? "− " : "+ "}
            {l}
          </p>
        ))}
      {JSON.stringify(left) === JSON.stringify(right) && "内容一致"}
    </Modal>
  )
}
export function Training(w: Props) {
  const { items, catalog, focus, open, start, persist, busy, problem } = w,
    all = [...items, ...catalog]
  const projects = trainList(items, "项目"),
    jobs = trainList(items, "任务"),
    reviews = trainList(items, "评估")
  const roleFocus = catalog.find(
    (a) => a.kind === "character" && a.id === focus
  )
  const initial = jobs.find(
    (j) => ids(j.fields.weights).includes(focus) || j.id === focus
  )
  const [project, select] = useState(initial?.fields.project || ""),
    [jobId, pick] = useState(initial?.id || ""),
    [tab, change] = useState(initial?.id === focus ? 3 : initial ? 4 : 0),
    [archived, show] = useState(!!initial?.fields.archived)
  const [editing, edit] = useState<Item | null>(null),
    [detail, inspect] = useState(""),
    [compare, pair] = useState<Item[]>([]),
    [diff, contrast] = useState<Item[]>([]),
    [review, rate] = useState(false),
    [multi, batch] = useState(false),
    [checked, check] = useState(""),
    [other, add] = useState(""),
    [filter, filterBy] = useState(""),
    [target, choose] = useState(focus),
    [presetId, setPreset] = useState(""),
    [message, tell] = useState("")
  const find = (id: string) => all.find((a) => a.id === id)
  const visible = (a: Item) => !!a.fields.archived === archived
  const list = jobs.filter(
    (j) => (!project || j.fields.project === project) && visible(j)
  )
  const job = list.find((j) => j.id === jobId) || list[0]
  const weights = job ? weightsOf(job, all) : [],
    samples = job ? photosOf(job, items) : []
  const runs = catalog.filter(
    (i) => uses(i, weights) && i.kind === "run" && i.outputs.length
  )
  const presets = catalog.filter((i) => uses(i, weights) && i.kind === "preset")
  const selected = find(detail),
    type = types[tab],
    base = find(project)
  const current = weights.find((x) => x.id === target) || weights[0]
  function go(n: number) {
    if (n >= 4 && archived && !job) show(false)
    batch(false)
    check("")
    change(n)
    inspect("")
    add("")
    filterBy("")
    tell("")
    window.scrollTo(0, 0)
  }
  function view(i: Item) {
    if (i.kind !== "training") {
      return open(i)
    }
    if (i.fields.type === "项目") {
      select(i.id)
      show(!!i.fields.archived)
      go(0)
      inspect(i.id)
      return
    }
    if (i.fields.type === "任务") {
      select(i.fields.project)
      pick(i.id)
      show(!!i.fields.archived)
      go(3)
      return
    }
    select(i.fields.project || "")
    go(types.indexOf(i.fields.type))
    inspect(i.id)
  }
  function create(t: string, extra: Fields = {}, photos: Photo[] = []) {
    const config = find(extra.config)
    const a = make(t, "", {
      project: t === "项目" ? "" : project,
      trigger:
        config?.fields.trigger ||
        find(extra.sets)?.fields.trigger ||
        base?.fields.trigger ||
        "",
      validationRole: base?.fields.validationRole || "",
      ...(t === "项目"
        ? { goal: "摄影风格" }
        : t === "配置"
          ? { framework: "AI Toolkit" }
          : t === "任务"
            ? { state: "草稿", mode: "从头训练", platform: "本地" }
            : {}),
      ...extra,
    })
    if (config) {
      const sample = yaml(config.fields.yaml).sample
      a.fields.modelId = config.fields.modelId
      a.fields.prompts = Array.isArray(sample.prompts)
        ? sample.prompts.join("\n")
        : ""
      a.fields.seed = String(sample.seed ?? "")
    }
    const role = find(a.fields.validationRole)
    edit({
      ...a,
      photos:
        t === "任务" && role
          ? defaultsFor(role).map((p) => ({ ...p, origin: role.id }))
          : photos,
    })
  }
  function discard(rows: Item[]) {
    const keys = rows.map((x) => x.id)
    const previews = items.filter(
      (x) => x.kind === "run" && keys.includes(x.fields.job)
    )
    if (
      !window.confirm(
        "将 " +
          rows.length +
          " 个实验和 " +
          previews.length +
          " 张关联预览移入回收站？权重及原始文件保留。"
      )
    )
      return
    persist(
      [...previews, ...rows].map((x) => ({
        ...x,
        shelf: "trash",
        previousShelf: "training",
      })),
      () => {
        batch(false)
        check("")
        pick("")
      }
    )
  }
  function copy(i: Item) {
    const f = { ...i.fields }
    for (const k of [
      "parent",
      "version",
      "source",
      "samples",
      "weights",
      "log",
      "progress",
      "elapsed",
      "externalId",
      "experimentSummary",
      "experimentNotes",
      "history",
      "archived",
    ])
      delete f[k]
    if (f.type === "任务") {
      f.state = "草稿"
      f.previous = i.id
    }
    edit({
      ...make(f.type, i.name + " · 副本", f),
      photos: i.photos,
      note: i.note,
    })
  }
  function startWithPreset(i: Item) {
    start(apply(blank("recipe"), i, catalog))
  }
  function cards(rows: Item[]) {
    return (
      <div className="it-cards">
        {rows.map((i) => {
          const jobsHere =
              i.fields.type === "任务" ? [i] : related(jobs, i, items),
            ws = jobsHere.flatMap((j) => weightsOf(j, all)),
            outputs = catalog.filter(
              (r) => r.kind === "run" && r.outputs.length && uses(r, ws)
            )
          const photos =
            i.photos.length && i.fields.type === "数据集"
              ? i.photos
              : [
                  ...outputs.flatMap((i) => i.outputs),
                  ...jobsHere.flatMap((j) =>
                    photosOf(j, items).flatMap((r) => r.outputs)
                  ),
                ]
          const versionsHere = versions(items, i)
          return (
            <article className="ig-card" key={i.id}>
              {!!photos.length && (
                <button className="it-cover" onClick={() => view(i)}>
                  {photos.slice(0, 3).map((p, k) => (
                    <Picture key={k} photo={p} className="object-cover" />
                  ))}
                </button>
              )}
              <div className="ig-wrap p-4">
                <button
                  className="text-left font-semibold"
                  onClick={() => view(i)}
                >
                  {versionName(i)}
                </button>
                <p className="ig-sub">{summary(i)}</p>
                <Tools>
                  {i.fields.type !== "任务" && (
                    <span>{jobsHere.length} 个实验</span>
                  )}
                  <span>{ws.length} 个权重</span>
                  <span>{outputs.flatMap((r) => r.outputs).length} 张成片</span>
                  {!!versionsHere.length && (
                    <span>{versionsHere.length} 版</span>
                  )}
                </Tools>
                <Tools>
                  <Action active on={() => view(i)}>
                    查看{type}
                  </Action>
                  {(!i.fields.state || i.fields.state === "草稿") && (
                    <Action on={() => edit(i)}>编辑</Action>
                  )}
                  <Action on={() => copy(i)}>复制</Action>
                </Tools>
              </div>
            </article>
          )
        })}
      </div>
    )
  }
  const rows = trainList(items, type).filter(
    (i) =>
      !isVersion(i) &&
      visible(i) &&
      (!project ||
        tab === 0 ||
        i.fields.project === project ||
        !i.fields.project ||
        related(list, i, items).length) &&
      (!filter ||
        [i.name, i.note, summary(i)]
          .join(" ")
          .toLowerCase()
          .includes(filter.toLowerCase()))
  )
  const links = (a: Item[]) => (
    <Tools>
      {a.map((x) => (
        <Action key={x.id} on={() => view(x)}>
          {versionName(x)}
        </Action>
      ))}
    </Tools>
  )
  function details(i: Item) {
    const f = i.fields,
      vs = versions(items, i),
      source = find(f.parent) || i,
      history = related(jobs, i, items)
    return (
      <>
        <Tools>
          <Action
            on={() => {
              inspect("")
              if (!tab) select("")
            }}
          >
            返回列表
          </Action>
          <strong>{versionName(i)}</strong>
          <Action
            active
            on={() =>
              edit(
                isVersion(i)
                  ? {
                      ...i,
                      id: source.id,
                      rev: source.rev,
                      fields: { ...f, parent: "", version: "" },
                    }
                  : i
              )
            }
          >
            {isVersion(i) ? "恢复到草稿编辑" : "编辑"}
          </Action>
          <Action on={() => copy(i)}>复制</Action>
          {isVersion(i) && (
            <Action
              on={() =>
                create("任务", {
                  project: f.project || project,
                  ...(tab === 1 ? { sets: i.id } : { config: i.id }),
                })
              }
            >
              用此版本新建实验
            </Action>
          )}
          {!isVersion(i) && (
            <Action
              on={() =>
                persist(
                  [{ ...i, fields: { ...f, archived: f.archived ? "" : "1" } }],
                  () => {
                    inspect("")
                    select("")
                  }
                )
              }
            >
              {f.archived ? "恢复" : "归档实验"}
            </Action>
          )}
        </Tools>
        <div className="im-box">
          <b>{summary(i)}</b>
          {tab === 1 && (
            <Tools>
              {unique(i.photos.map((p) => p.origin))
                .map((id) => find(id))
                .filter(
                  (a): a is Item => !!a && !a.shelf && a.kind === "character"
                )
                .map((c) => (
                  <Action key={c.id} on={() => view(c)}>
                    素材角色 · {c.name}
                  </Action>
                ))}
            </Tools>
          )}
          {i.note && <p>{i.note}</p>}
          {["subject", "validationRole", "recommendedRole", "modelId"].map(
            (k, n) => {
              const a = find(f[k])
              return (
                a && (
                  <Tools key={k}>
                    {["训练对象", "验证角色", "推荐角色", "基础模型"][n]}
                    <Action on={() => view(a)}>{a.name}</Action>
                  </Tools>
                )
              )
            }
          )}
          {[f.keep, f.vary, f.criteria].filter(Boolean).join(" · ")}
          {!!vs.length && (
            <Tools>
              <strong>版本</strong>
              {[source, ...vs].map((x) => (
                <Fragment key={x.id}>
                  <Action active={x.id === i.id} on={() => view(x)}>
                    {x.fields.version ? "v" + x.fields.version : "草稿"}
                  </Action>
                  {x.id !== i.id && (
                    <Action on={() => contrast([i, x])}>
                      对比{x.fields.version ? " v" + x.fields.version : "草稿"}
                    </Action>
                  )}
                </Fragment>
              ))}
            </Tools>
          )}
        </div>
        {tab === 0 && (
          <>
            <Tools>
              <Action on={() => create("数据集")}>新建数据集</Action>
              <Action on={() => create("配置")}>新建配置</Action>
              <Action active on={() => create("任务")}>
                新建实验
              </Action>
            </Tools>
            {links(
              items.filter(
                (x) =>
                  x.kind === "training" &&
                  x.fields.project === i.id &&
                  !isVersion(x) &&
                  x.fields.type !== "任务" &&
                  !x.fields.archived
              )
            )}
          </>
        )}
        {!!history.length && (
          <>
            <strong>关联训练实验</strong>
            {links(history)}
          </>
        )}
        {tab === 1 && (
          <Gallery
            size={150}
            tiles={i.photos.map((photo, n) => ({
              id: String(n),
              photo,
              title: photo.detail,
              info: photo.caption,
              badge: photo.split,
            }))}
            actions={(v) => (
              <Action
                on={() =>
                  create(
                    "数据集",
                    {},
                    v.map((x) => x.photo)
                  )
                }
              >
                另建数据集
              </Action>
            )}
          />
        )}
        {tab === 2 && (
          <>
            <Tools>
              <Action
                on={() => saveFile(i.name + ".yaml", new Blob([f.yaml || ""]))}
              >
                下载配置
              </Action>
            </Tools>
            <pre className="it-yaml">{f.yaml}</pre>
          </>
        )}
      </>
    )
  }
  if (editing)
    return (
      <TrainingEdit
        {...{ all, persist, busy, problem }}
        initial={editing}
        close={() => edit(null)}
        done={(i) => {
          edit(null)
          view(i)
        }}
      />
    )
  const batchRows = tab === 3 ? list : rows
  const chosen = batchRows.filter((i) => ids(checked).includes(i.id))
  const extra = find(other)
  const compareRows = extra ? [...samples, ...photosOf(extra, items)] : samples
  const steps = unique(samples.map((i) => i.fields.checkpoint)),
    cols = unique(samples.map((i) => i.fields.sampleIndex))
  const example = runs.filter((i) => current && matches(i.fields, current))
  const relevant = presets.filter((i) => current && matches(i.fields, current))
  const chosenPreset = relevant.find((p) => p.id === presetId) || relevant[0]
  return (
    <section className="ig-wrap">
      <Tools>
        {tabs.map((name, n) => (
          <Action
            key={name}
            active={tab === n}
            on={() => {
              go(n)
              if (!n) select("")
            }}
          >
            {name}
          </Action>
        ))}
      </Tools>
      {roleFocus && tab === 0 && (
        <div className="im-box">
          <Tools>
            <b>{roleFocus.name}</b>
            <Action
              on={() =>
                create("项目", {
                  subject: roleFocus.id,
                  goal: "人物身份",
                  validationRole: roleFocus.id,
                })
              }
            >
              新建身份项目
            </Action>
          </Tools>
          {links(
            projects.filter((p) =>
              [
                p.fields.subject,
                p.fields.validationRole,
                p.fields.recommendedRole,
              ].includes(roleFocus.id)
            )
          )}
          <strong>实际创作用过的训练实验</strong>
          {links(
            jobs.filter((j) =>
              catalog.some(
                (r) =>
                  r.kind === "run" &&
                  r.fields.character === roleFocus.id &&
                  uses(r, weightsOf(j, all))
              )
            )
          )}
        </div>
      )}
      {!!w.incoming.length && (
        <div className="im-box">
          <Tools>
            已选 {w.incoming.length} 张素材
            <Action
              active
              on={() => {
                create("数据集", {}, w.incoming)
                w.consume()
              }}
            >
              新建数据集
            </Action>
            <Action on={w.consume}>取消</Action>
          </Tools>
          {trainList(items, "数据集")
            .filter((i) => !isVersion(i) && !i.fields.archived)
            .map((i) => (
              <Action
                key={i.id}
                on={() => {
                  edit({
                    ...i,
                    photos: [
                      ...i.photos,
                      ...w.incoming.filter(
                        (p) => !i.photos.some((x) => x.src === p.src)
                      ),
                    ],
                  })
                  w.consume()
                }}
              >
                加入 {i.name}
              </Action>
            ))}
        </div>
      )}
      {selected ? (
        details(selected)
      ) : (
        <>
          <Tools>
            {tab > 0 && (
              <Select
                label="训练项目"
                list={projects}
                value={project}
                change={(i) => {
                  select(i?.id || "")
                  pick("")
                  filterBy("")
                }}
                empty="所有项目"
              />
            )}
            {tab >= 3 && (
              <Select
                label="当前实验"
                list={list}
                value={job?.id}
                change={(i) => {
                  pick(i?.id || "")
                  choose("")
                  add("")
                  filterBy("")
                }}
              />
            )}
            {tab < 3 && (
              <input
                className="ir-select max-w-64"
                placeholder={"搜索" + type}
                value={filter}
                onChange={(e) => filterBy(e.target.value)}
              />
            )}
            <span className="flex-1" />
            {tab < 4 && (
              <>
                <Action
                  active={multi}
                  on={() => {
                    batch(!multi)
                    check("")
                  }}
                >
                  批量管理
                </Action>
                <Action active={archived} on={() => show(!archived)}>
                  {archived ? "查看在用" : "已归档"}
                </Action>
                <Action active on={() => create(type)}>
                  新建{type === "任务" ? "实验" : type}
                </Action>
              </>
            )}
          </Tools>
          {multi && tab < 4 && (
            <div className="im-box">
              <Tools>
                <Action on={() => check(batchRows.map((i) => i.id).join(","))}>
                  全部选择
                </Action>
                <Action on={() => check("")}>清空</Action>
                <Action
                  disabled={!chosen.length}
                  on={() =>
                    persist(
                      chosen.map((i) => ({
                        ...i,
                        fields: { ...i.fields, archived: archived ? "" : "1" },
                      })),
                      () => {
                        check("")
                        batch(false)
                      }
                    )
                  }
                >
                  {archived ? "批量恢复" : "批量归档"} · {chosen.length}
                </Action>
                {tab === 3 && (
                  <>
                    <Action
                      disabled={!chosen.length}
                      on={() => {
                        tell("正在打包…")
                        void exportExperiments(chosen)
                          .then(() => tell("训练材料已生成"))
                          .catch((e) => tell(String(e)))
                      }}
                    >
                      批量导出训练材料
                    </Action>
                    <Action
                      disabled={!chosen.length}
                      on={() => discard(chosen)}
                    >
                      批量移入回收站
                    </Action>
                  </>
                )}
                {tab === 1 && (
                  <Action
                    disabled={!chosen.length}
                    on={() =>
                      create(
                        "数据集",
                        {},
                        chosen.flatMap((d) => d.photos)
                      )
                    }
                  >
                    合并为新数据集
                  </Action>
                )}
                {tab === 2 && (
                  <Action
                    disabled={chosen.length !== 2}
                    on={() => contrast(chosen)}
                  >
                    对比配置
                  </Action>
                )}
              </Tools>
              <Checks list={batchRows} value={checked} change={check} />
            </div>
          )}
          {tab < 3 ? (
            rows.length ? (
              cards(rows)
            ) : (
              <div className="ig-empty">暂无匹配的{type}</div>
            )
          ) : !job ? (
            <div className="ig-empty">暂无训练实验</div>
          ) : (
            <>
              {tab === 3 && (
                <>
                  <Tools>
                    <Action on={() => view(find(job.fields.project)!)}>
                      所属项目
                    </Action>
                    <Action on={() => copy(job)}>复制实验</Action>
                    <Action on={() => discard([job])}>移入回收站</Action>
                    <Action on={() => go(4)}>
                      训练评估 · {samples.length}
                    </Action>
                    <Action on={() => go(5)}>
                      训练产物 · {weights.length}
                    </Action>
                    <Action
                      on={() =>
                        persist([
                          {
                            ...job,
                            fields: {
                              ...job.fields,
                              archived: archived ? "" : "1",
                            },
                          },
                        ])
                      }
                    >
                      {archived ? "恢复" : "归档实验"}
                    </Action>
                  </Tools>
                  <Job
                    key={job.id + job.rev}
                    {...{ job, all, persist, view, edit, problem }}
                  />
                  {job.fields.previous &&
                    find(job.fields.previous) &&
                    links([find(job.fields.previous)!])}
                </>
              )}
              {tab === 4 && (
                <>
                  <Tools>
                    <Action
                      active
                      disabled={!weights.length}
                      on={() => rate(true)}
                    >
                      记录评价
                    </Action>
                    <Action on={() => go(5)}>查看训练产物</Action>
                    <Select
                      label="跨实验对比"
                      list={jobs.filter(
                        (i) => i.id !== job.id && !i.fields.archived
                      )}
                      value={other}
                      change={(i) => add(i?.id || "")}
                      empty="仅当前实验"
                    />
                    <Choose
                      label="评估视图"
                      value={filter || "步数矩阵"}
                      options={["步数矩阵", "对比图库"]}
                      change={filterBy}
                    />
                  </Tools>
                  {extra && (
                    <p className="ig-sub">
                      请勾选不同实验的预览进行对比，留意底模、用词和种子差异。
                    </p>
                  )}
                  {job.note && <p className="ig-sub">{job.note}</p>}
                  {!compareRows.length ? (
                    <div className="ig-empty">尚未回收预览</div>
                  ) : extra || filter === "对比图库" ? (
                    <Gallery
                      tiles={compareRows.map((r) => ({
                        ...card(r),
                        info: r.fields.prompt,
                      }))}
                      actions={(v) => (
                        <Action
                          disabled={v.length < 2}
                          on={() => pair(v.map((t) => t.item))}
                        >
                          对比所选
                        </Action>
                      )}
                    />
                  ) : (
                    <div className="im-scroll">
                      <div
                        className="it-matrix"
                        style={{
                          gridTemplateColumns:
                            "100px repeat(" +
                            cols.length +
                            ", minmax(155px, 1fr))",
                        }}
                      >
                        <b>步数</b>
                        {cols.map((k) => (
                          <Action
                            key={k}
                            on={() =>
                              pair(
                                samples.filter(
                                  (r) => r.fields.sampleIndex === k
                                )
                              )
                            }
                          >
                            对比 ·{" "}
                            {samples
                              .find((r) => r.fields.sampleIndex === k)
                              ?.name.split(" · ")
                              .at(-1)}
                          </Action>
                        ))}
                        {steps.map((step) => (
                          <Fragment key={step}>
                            <div className="grid gap-2 text-center">
                              <b>{step === "0" ? "原始底模" : step + " 步"}</b>
                              {weights
                                .filter((x) => x.fields.checkpoint === step)
                                .map((x) => (
                                  <Action
                                    key={x.id}
                                    on={() => {
                                      choose(x.id)
                                      go(5)
                                    }}
                                  >
                                    查看产物
                                  </Action>
                                ))}
                            </div>
                            {cols.map((k) => {
                              const r = samples.find(
                                (i) =>
                                  i.fields.checkpoint === step &&
                                  i.fields.sampleIndex === k
                              )
                              return r ? (
                                <button
                                  className="h-60 overflow-hidden rounded-lg bg-muted"
                                  key={k}
                                  onClick={() => view(r)}
                                >
                                  <Picture
                                    photo={r.outputs[0]}
                                    className="object-contain"
                                  />
                                </button>
                              ) : (
                                <span key={k}>—</span>
                              )
                            })}
                          </Fragment>
                        ))}
                      </div>
                    </div>
                  )}
                  {reviews
                    .filter((x) => x.fields.job === job.id)
                    .map((x) => (
                      <div key={x.id} className="im-box">
                        <b>
                          {find(x.fields.weight)?.name} · {x.fields.outcome}{" "}
                          {x.fields.score}
                        </b>
                        {[
                          x.fields.basis,
                          x.fields.style,
                          x.fields.identity,
                          x.fields.overfit,
                          x.fields.issues,
                          x.fields.strength,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    ))}
                </>
              )}
              {tab === 5 &&
                (!current ? (
                  <div className="ig-empty">请在训练实验中回收或关联权重</div>
                ) : (
                  <>
                    <Tools>
                      {weights.map((x) => (
                        <Action
                          key={x.id}
                          active={x === current}
                          on={() => choose(x.id)}
                        >
                          {x.fields.checkpoint} 步 ·{" "}
                          {reviews.find((r) => r.fields.weight === x.id)?.fields
                            .outcome || "已登记"}
                        </Action>
                      ))}
                      <Action
                        on={async () => {
                          tell("核对中…")
                          try {
                            const res = await checkWeights(
                              weights.map((x) => x.id)
                            )
                            tell(
                              res
                                .map(
                                  (x) =>
                                    find(x.id)?.fields.checkpoint +
                                    " 步 · " +
                                    x.status
                                )
                                .join(" / ")
                            )
                          } catch (e) {
                            tell(String(e))
                          }
                        }}
                      >
                        批量核对权重
                      </Action>
                    </Tools>
                    {message}
                    <div className="im-box">
                      <b>{current.name}</b>
                      <p>
                        {current.fields.trainModel} · {current.fields.trigger}
                      </p>
                      <span className="ig-sub">
                        {current.fields.path || current.fields.file}
                      </span>
                      <Tools>
                        {!!chosenPreset && (
                          <Select
                            label="创作预设"
                            value={chosenPreset.id}
                            list={relevant}
                            change={(p) => setPreset(p?.id || "")}
                          />
                        )}
                        <Action on={() => view(current)}>模型档案</Action>
                        <Action on={() => rate(true)}>评价</Action>
                        <Action on={() => open(presetFor(current, catalog))}>
                          另存预设
                        </Action>
                        <Action
                          active
                          on={() =>
                            startWithPreset(
                              chosenPreset || presetFor(current, catalog)
                            )
                          }
                        >
                          用于创作
                        </Action>
                      </Tools>
                    </div>
                    <Tools>
                      <strong>关联预设</strong>
                      {relevant.map((p) => (
                        <Action key={p.id} on={() => view(p)}>
                          {p.name}
                        </Action>
                      ))}
                    </Tools>
                    <Validation
                      w={w}
                      catalog={catalog}
                      job={job}
                      current={current}
                      presets={chosenPreset ? [chosenPreset] : []}
                      compare={pair}
                    />
                    <strong>
                      正式成片 · {example.flatMap((r) => r.outputs).length}
                    </strong>
                    <Gallery
                      key={current.id}
                      placeholder="搜索成片、角色或 Seed"
                      size={196}
                      tiles={example.map((r) => ({
                        ...card(r),
                        footer: (
                          <Tools>
                            <Action on={() => view(r)}>查看记录</Action>
                            <Action
                              on={() =>
                                start(apply(blank("recipe"), r, catalog))
                              }
                            >
                              复用输入
                            </Action>
                          </Tools>
                        ),
                      }))}
                      actions={(v) => (
                        <Action
                          disabled={v.length < 2}
                          on={() => pair(v.map((t) => t.item))}
                        >
                          对比成片
                        </Action>
                      )}
                    />
                  </>
                ))}
            </>
          )}
        </>
      )}
      {review && job && (
        <Review
          defaultWeight={current?.id || ""}
          {...{ job, all, persist, problem }}
          close={() => rate(false)}
        />
      )}
      {!!compare.length && (
        <Compare
          {...w}
          items={all}
          list={compare}
          close={() => pair([])}
          readOnly
          experiment={() => {}}
        />
      )}
      {!!diff.length && (
        <Difference a={diff[0]} b={diff[1]} close={() => contrast([])} />
      )}
    </section>
  )
}
