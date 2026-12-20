import { useState } from "react"
import type { Workspace } from "./characters"
import { Action, Tools, Gallery, Modal } from "./gallery"
import { Choose, Picture, Text } from "./controls"
import { Select } from "./model-fields"
import { Compare, Diff } from "./model-lab"
import { Evaluation } from "./prompts"
import { Projects } from "./creation-tools"
import { Recover, Batch } from "./creation-batch"
import { apply } from "./studio"
import {
  field,
  projectOf,
  distinct,
  mark,
  pickOf,
  picks,
  linkedRun,
  invalid,
  statusOf,
  statuses,
  byTime,
  inputsOf,
  sessionOf,
  versions,
  snapshot,
  recipeFrom,
  prepareDraft,
  task,
} from "./creation"

import { type Item, type Photo, type Fields, blank } from "./model"
import { exportTasks } from "./client"
type Props = Workspace & {
  kind: "run" | "recipe"
  busy: boolean
  problem: string
  filter: Fields
  change: (x: Fields) => void
}
export function RecipeHistory({
  item,
  items,
  applyItem,
  persist,
  open,
}: { item: Item } & Pick<
  Workspace,
  "items" | "applyItem" | "persist" | "open"
>) {
  const [n, see] = useState(versions(item))
  const v = snapshot(item, n),
    f = v.fields
  const linked = items.filter(
    (i) =>
      i.kind === "run" &&
      field(i, "recipe") === item.id &&
      Number(field(i, "recipeRev")) === n
  )
  const summary = (a: Item) => ({
    ...a.fields,
    _name: a.name,
    _note: a.note,
    inputs: a.photos
      .map((p) => [p.detail, p.role, p.crop, p.strength].join(" "))
      .join(", "),
    resolved: a.fields.resolved || a.fields.prompt,
  })
  return (
    <section className="im-box">
      <Tools>
        <b>{item.fields.recipeType || "固定方案"}</b>
        {Array.from({ length: versions(item) }, (_, k) => (
          <Action key={k} active={n === k + 1} on={() => see(k + 1)}>
            v{k + 1}
          </Action>
        ))}
      </Tools>
      <span>
        {v.name} · {linked.length} 个任务 ·{" "}
        {linked.flatMap((i) => i.outputs).length} 张结果
      </span>
      <Tools>
        <Action active on={() => applyItem(v)}>
          载入 v{n}
        </Action>
        <Action
          on={() =>
            persist([
              {
                ...v,
                id: crypto.randomUUID(),
                rev: 0,
                name: v.name + " · 分支",
                fields: { ...f, fork: item.id, forkRev: String(n) },
              },
            ])
          }
        >
          创建分支
        </Action>
        {item.meta?.preferred !== String(n) && (
          <Action on={() => persist([mark(item, { preferred: String(n) })])}>
            设为推荐版本
          </Action>
        )}
        {n !== versions(item) && (
          <Action
            on={() =>
              persist([
                { ...v, rev: item.rev, note: "恢复自 v" + n + " · " + v.note },
              ])
            }
          >
            恢复为新版本
          </Action>
        )}
      </Tools>
      {n !== versions(item) && <Diff values={[summary(v), summary(item)]} />}
      <Tools>
        {linked.map((i) => (
          <Action key={i.id} on={() => open(i)}>
            {i.name}
          </Action>
        ))}
      </Tools>
    </section>
  )
}
export function ExecutionInfo({
  i,
  set,
  items,
  open,
  disabled,
}: {
  i: Item
  set: (v: Item) => void
  items: Item[]
  open: Workspace["open"]
  disabled: boolean
}) {
  const project = items.find((x) => x.id === projectOf(i)),
    recipe = items.find((x) => x.id === field(i, "recipe"))
  const siblings = items.filter(
    (a) =>
      a.kind === "run" &&
      a.id !== i.id &&
      sessionOf(i) &&
      sessionOf(a) === sessionOf(i)
  )
  const deps = items.filter(
    (a) =>
      a.kind === "run" && inputsOf(i).includes(a.id) && a.id !== i.fields.parent
  )
  return (
    <section className="im-box">
      <Tools>
        <strong>
          {[project?.name, field(i, "scene"), i.fields.stage]
            .filter(Boolean)
            .join(" / ") || "生成记录"}
        </strong>
        <Choose
          label="生成状态"
          options={statuses}
          value={statusOf(i)}
          change={(state) => set(mark(i, { state }))}
        />
        {recipe && (
          <Action disabled={disabled} on={() => open(recipe)}>
            生成方案 · v{field(i, "recipeRev")}
          </Action>
        )}
        {deps.map((x) => (
          <Action key={x.id} disabled={disabled} on={() => open(x)}>
            {x.name}
          </Action>
        ))}
        {i.fields.round && <span>网页第 {i.fields.round} 轮</span>}
      </Tools>
      {siblings.length > 0 && (
        <Tools>
          {siblings
            .sort((a, b) => byTime(a) - byTime(b))
            .map((x) => (
              <Action key={x.id} disabled={disabled} on={() => open(x)}>
                第 {x.fields.round} 轮 · {x.name}
              </Action>
            ))}
        </Tools>
      )}
      <details>
        <summary>外部实验与生成记录</summary>
        {Object.entries(i.meta || {})
          .filter(([k]) => k.startsWith("experiment."))
          .map(([k, v]) => (
            <p key={k}>
              {k.slice(11)} · {v}
            </p>
          ))}
        <Text
          k="external"
          title="外部实验编号 / 地址"
          f={i.meta || {}}
          set={(meta) => set({ ...i, meta })}
        />
        <Text
          k="failure"
          title="实验备注"
          f={i.meta || {}}
          set={(meta) => set({ ...i, meta })}
        />
        <pre className="whitespace-pre-wrap">{i.meta?.history}</pre>
      </details>
    </section>
  )
}
export function CreationLibrary(w: Props) {
  const {
    items,
    kind,
    open,
    applyItem,
    persist,
    filter: q,
    change,
    problem,
  } = w
  const run = kind === "run"
  const [mode, select] = useState("图库"),
    [compare, pair] = useState<Item[]>([]),
    [recover, fill] = useState<Item[]>([]),
    [rating, rate] = useState<{ item: Item; photo: Photo } | null>(null),
    [edit, group] = useState<Item[]>([]),
    [batch, experiment] = useState<Item | null>(null),
    [note, tell] = useState("")
  const all = items.filter((x) => x.kind === kind && !x.shelf),
    runs = items.filter((i) => i.kind === "run" && !i.shelf)
  const versionsOf = (i: Item) =>
    runs.filter((x) => field(x, "recipe") === i.id)
  const options: Record<string, (x: Item) => string> = {
    ...(run
      ? {
          状态: statusOf,
          步骤: (i: Item) => i.fields.stage,
          批次: (i: Item) => field(i, "batch"),
          方案: (i: Item) => field(i, "recipeName"),
        }
      : { 类型: (i: Item) => i.fields.recipeType }),
    工具: (i) =>
      i.fields.tool ||
      (["GPT", "Gemini"].includes(i.fields.provider)
        ? i.fields.provider + " 网页"
        : "人像work"),
    角色: (i) => i.fields.characterName,
    提示词: (i) => i.fields.promptName,
    平台: (i) => i.fields.provider,
    模型: (i) => i.fields.model,
    预设: (i) => i.fields.presetName,
    LoRA: (i) => i.fields.lora,
  }
  const list = all
    .filter(
      (i) =>
        (!q.project || q.project === projectOf(i)) &&
        (!q.scene || q.scene === field(i, "scene")) &&
        Object.entries(options).every(([k, get]) => !q[k] || get(i) === q[k]) &&
        (!q.star || i.meta?.star === "1") &&
        (!q.date ||
          new Date(byTime(i)).toLocaleDateString() ===
            new Date(q.date + "T12:00").toLocaleDateString()) &&
        (!q.pick || i.outputs.some((p) => pickOf(i, p) === q.pick)) &&
        (!q.score ||
          i.outputs.some((p) => i.meta?.["score." + p.src] === q.score))
    )
    .sort((a, b) => byTime(b) - byTime(a))
  const patch = (f: Fields) => change({ ...q, ...f })
  const changeMany = (a: Item[], f: Fields, done?: () => void) =>
    persist(
      a.map((i) => mark(i, f)),
      done
    )
  const retry = (a: Item[], done?: () => void) => {
    const batch = crypto.randomUUID()
    const tasks = a.map((i, k) => {
      const x = task(apply(blank("recipe"), i, items), batch, String(k + 1))
      return i.kind === "run"
        ? { ...x, fields: { ...x.fields, retryOf: i.id } }
        : x
    })
    for (const x of tasks) {
      const problem = invalid(x, items)
      if (problem) return tell(x.name + " · " + problem)
    }
    persist(tasks, done)
  }
  async function pack(rows: Item[], results = false) {
    try {
      tell("正在打包…")
      await exportTasks(
        rows.map((i) => linkedRun(i, items)),
        results
      )
      tell("已生成下载包")
      const pending = rows.filter(
        (i) => i.kind === "run" && statusOf(i) === "待执行"
      )
      if (!results && pending.length) changeMany(pending, { state: "已导出" })
    } catch (e) {
      tell(String(e))
    }
  }
  function openVersion(i: Item) {
    applyItem(i.meta?.preferred ? snapshot(i, +i.meta.preferred) : i)
  }
  const frames = run && ["选片", "正式作品"].includes(mode)
  const tiles = list.flatMap((i) => {
    const history = run ? [i] : versionsOf(i),
      outputs = history.flatMap((x) => x.outputs),
      picked = history.flatMap((x) =>
        x.outputs.filter((p) => pickOf(x, p) === "正式成片")
      )
    const photos = frames
      ? i.outputs.filter(
          (p) =>
            (mode !== "正式作品" || pickOf(i, p) === "正式成片") &&
            (!q.pick || pickOf(i, p) === q.pick) &&
            (!q.score || i.meta?.["score." + p.src] === q.score)
        )
      : [picked[0] || outputs[0] || i.photos[0]]
    return photos.map((photo, n) => ({
      id: i.id + (frames ? "-" + photo.src : ""),
      item: i,
      photo,
      title: i.name + (frames && i.outputs.length > 1 ? " · " + (n + 1) : ""),
      badge: frames
        ? pickOf(i, photo)
        : run
          ? statusOf(i)
          : (i.fields.recipeType || "方案") + " · v" + versions(i),
      info: run
        ? [
            i.fields.characterName,
            i.fields.provider,
            i.fields.weight && "×" + i.fields.weight,
            i.fields.seed && "Seed " + i.fields.seed,
            photo &&
              i.meta?.["score." + photo.src] &&
              "★ " + i.meta?.["score." + photo.src],
          ]
            .filter(Boolean)
            .join(" · ")
        : history.length +
          " 次生成 · " +
          outputs.length +
          " 张结果 · 选片率 " +
          (outputs.length
            ? Math.round((picked.length * 100) / outputs.length) + "%"
            : "—"),
      search: [
        ...Object.values(i.fields),
        ...Object.values(i.meta || {}),
        i.note,
      ].join(" "),
      content: (
        <p className="line-clamp-4 p-4">
          {i.fields.resolved || i.fields.prompt || i.fields.model}
        </p>
      ),
      footer: (
        <Tools>
          {run ? (
            <>
              <Action on={() => applyItem(i, frames ? photo : undefined)}>
                {frames ? "继续创作" : "复用输入"}
              </Action>
              {i.outputs.length ? (
                <Action on={() => rate({ item: i, photo })}>评价</Action>
              ) : (
                <Action on={() => open(i)}>回填</Action>
              )}
            </>
          ) : (
            <>
              <Action active on={() => openVersion(i)}>
                载入方案
              </Action>
              <Action on={() => open(i)}>版本</Action>
            </>
          )}
        </Tools>
      ),
    }))
  })
  const groupBy = (x: Item) =>
    mode === "批次矩阵"
      ? field(x, "batch") || "单次生成"
      : new Date(byTime(x)).toLocaleDateString()
  const parent = (x: Item) => list.find((i) => i.id === x.fields.parent)
  function depth(i: Item) {
    let n = 0,
      x = parent(i)
    while (x && n < list.length) {
      n++
      x = parent(x)
    }
    return n
  }
  const tree: Item[] = []
  function walk(i: Item) {
    if (tree.includes(i)) return
    tree.push(i)
    list.filter((x) => parent(x) === i).forEach(walk)
  }
  if (mode === "分支树") list.filter((i) => !parent(i)).forEach(walk)
  return (
    <main className="ig-page ic-library">
      <Tools>
        <Projects
          items={items}
          value={q}
          change={patch}
          persist={persist}
          problem={problem}
        />
        <Action active={!!q.star} on={() => patch({ star: q.star ? "" : "1" })}>
          收藏
        </Action>
        <Action on={() => change({})}>清空筛选</Action>
        <b>{list.length} 条</b>
      </Tools>
      <Tools>
        {(run
          ? ["图库", "时间线", "分支树", "批次矩阵", "选片", "正式作品"]
          : ["图库", "使用情况"]
        ).map((x) => (
          <Action key={x} active={mode === x} on={() => select(x)}>
            {x}
          </Action>
        ))}
        {run && (
          <Action disabled={!list.length} on={() => fill(list)}>
            批量回填
          </Action>
        )}
      </Tools>
      <details className="ic-box">
        <summary>
          筛选条件 · {Object.keys(q).filter((k) => q[k]).length}
        </summary>
        <Tools>
          {Object.entries(options).map(([k, get]) => (
            <Choose
              label={k}
              key={k}
              options={["全部" + k, ...distinct(all.map(get))]}
              value={q[k] || "全部" + k}
              change={(v) => patch({ [k]: v === "全部" + k ? "" : v })}
            />
          ))}
          {run && (
            <>
              <Choose
                label="选片状态"
                options={["全部选片", ...picks]}
                value={q.pick || "全部选片"}
                change={(v) => patch({ pick: v === "全部选片" ? "" : v })}
              />
              <Choose
                label="评分"
                options={["全部评分", "1", "2", "3", "4", "5"]}
                value={q.score || "全部评分"}
                change={(v) => patch({ score: v === "全部评分" ? "" : v })}
              />
            </>
          )}
          <input
            type="date"
            aria-label="日期"
            value={q.date || ""}
            onChange={(e) => patch({ date: e.target.value })}
          />
        </Tools>
      </details>
      {note && <p role="status">{note}</p>}
      {["时间线", "批次矩阵", "分支树"].includes(mode) ? (
        mode === "分支树" ? (
          <div className="im-box">
            {tree.map((i) => (
              <div
                key={i.id}
                style={{ paddingLeft: Math.min(6, depth(i)) * 15 }}
              >
                <Tools>
                  <Action on={() => open(i)}>
                    {depth(i) ? "↳ " : ""}
                    {i.name}
                  </Action>
                  <span>
                    {i.fields.stage} · {statusOf(i)}
                  </span>
                  {i.outputs.map((p) => (
                    <button
                      key={p.src}
                      className="size-16 overflow-hidden rounded"
                      onClick={() => applyItem(i, p)}
                      title="基于此图继续"
                    >
                      <Picture photo={p} />
                    </button>
                  ))}
                </Tools>
              </div>
            ))}
          </div>
        ) : (
          distinct(list.map(groupBy)).map((k) => {
            const rows = list.filter((i) => groupBy(i) === k)
            return (
              <section key={k} className="im-box">
                <Tools>
                  <b>
                    {k} · {rows.length}
                  </b>
                  <Action on={() => fill(rows)}>回填本组</Action>
                  <Action
                    disabled={rows.filter((i) => i.outputs.length).length < 2}
                    on={() => pair(rows.filter((i) => i.outputs.length))}
                  >
                    对比结果
                  </Action>
                </Tools>
                <div className="im-scroll">
                  <table>
                    <thead>
                      <tr>
                        {[
                          "任务",
                          "渠道",
                          "步数 / 权重",
                          "Seed",
                          "状态",
                          "结果",
                        ].map((s) => (
                          <th key={s}>{s}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((i) => (
                        <tr key={i.id}>
                          <td>
                            <button onClick={() => open(i)}>{i.name}</button>
                          </td>
                          <td>{i.fields.provider}</td>
                          <td>
                            {i.fields.checkpoint || "—"} /{" "}
                            {i.fields.weight || "—"}
                          </td>
                          <td>{i.fields.seed || "—"}</td>
                          <td>{statusOf(i)}</td>
                          <td>
                            <Tools>
                              {i.outputs.map((p) => (
                                <button
                                  className="size-16 overflow-hidden rounded"
                                  key={p.src}
                                  onClick={() => open(i)}
                                >
                                  <Picture photo={p} />
                                </button>
                              ))}
                            </Tools>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )
          })
        )
      ) : (
        <Gallery
          key={mode}
          tiles={tiles}
          size={mode === "使用情况" ? 265 : 205}
          placeholder={run ? "搜索记录、场景、参数" : "搜索方案、角色或参数"}
          empty={
            !all.length
              ? run
                ? "在创作页创建生成任务后，记录会显示在这里"
                : "在创作页将草稿保存为方案后，可在这里复用"
              : mode === "正式作品"
                ? "尚未选为正式成片"
                : "暂无匹配内容"
          }
          open={(v) => open(v.item)}
          actions={(v, clear) => {
            const a = Array.from(new Set(v.map((x) => x.item)))
            const outputs = a.filter((i) => i.outputs.length)
            const comparisons = frames
              ? v.map((t, index) => ({
                  ...t.item,
                  id: t.item.id + "#frame" + index,
                  outputs: [t.photo],
                }))
              : outputs
            const score = (k: string, s: string) =>
              persist(
                a.map((i) =>
                  mark(
                    i,
                    Object.fromEntries(
                      v
                        .filter(
                          (t) => t.item === i && i.outputs.includes(t.photo)
                        )
                        .map((t) => [k + "." + t.photo.src, s])
                    )
                  )
                ),
                clear
              )
            return (
              <>
                <Action
                  on={() =>
                    changeMany(
                      a,
                      { star: a.every((i) => i.meta?.star) ? "" : "1" },
                      clear
                    )
                  }
                >
                  切换收藏
                </Action>
                <Action on={() => group(a)}>移至项目</Action>
                {run ? (
                  <>
                    {frames && (
                      <>
                        <Choose
                          label="批量选片"
                          value="批量选片"
                          options={["批量选片", ...picks]}
                          change={(s) => score("pick", s)}
                        />
                        <Choose
                          label="批量评分"
                          value="批量评分"
                          options={["批量评分", "1", "2", "3", "4", "5"]}
                          change={(s) => score("score", s)}
                        />
                        <Action
                          on={() =>
                            w.train?.(
                              v.map((t) => ({ ...t.photo, origin: t.item.id }))
                            )
                          }
                        >
                          加入训练集
                        </Action>
                      </>
                    )}
                    <Action
                      disabled={comparisons.length < 2}
                      on={() => pair(comparisons)}
                    >
                      对比
                    </Action>
                    <Action on={() => pack(a)}>导出生成材料</Action>
                    <Action
                      disabled={!outputs.length}
                      on={() =>
                        pack(
                          frames
                            ? v.map((t) => ({ ...t.item, outputs: [t.photo] }))
                            : outputs,
                          true
                        )
                      }
                    >
                      下载成片
                    </Action>
                    <Action on={() => fill(a)}>回填所选</Action>
                    <Action on={() => retry(a, clear)}>重新创建</Action>
                    <Action
                      on={() =>
                        persist(
                          a.map((i) =>
                            recipeFrom(prepareDraft(i, items), i.name, false)
                          ),
                          clear
                        )
                      }
                    >
                      另存方案
                    </Action>
                    <Choose
                      label="批量状态"
                      options={["批量状态", ...statuses]}
                      value="批量状态"
                      change={(state) => changeMany(a, { state }, clear)}
                    />
                  </>
                ) : (
                  <>
                    <Action
                      on={() =>
                        persist(
                          a.map((i) => ({
                            ...i,
                            id: crypto.randomUUID(),
                            name: i.name + " · 副本",
                            rev: 0,
                            meta: {},
                            fields: { ...i.fields, fork: i.id },
                          })),
                          clear
                        )
                      }
                    >
                      复制
                    </Action>
                    <Action on={() => retry(a, clear)}>批量创建任务</Action>
                  </>
                )}
                <Action
                  on={() =>
                    persist(
                      a.map((i) => ({ ...i, shelf: "archive" })),
                      clear
                    )
                  }
                >
                  归档
                </Action>
                <Action
                  on={() =>
                    persist(
                      a.map((i) => ({
                        ...i,
                        shelf: "trash",
                        previousShelf: "",
                      })),
                      clear
                    )
                  }
                >
                  移入回收站
                </Action>
              </>
            )
          }}
        />
      )}
      {!list.length && ["时间线", "分支树", "批次矩阵"].includes(mode) && (
        <div className="ig-empty">没有匹配的记录</div>
      )}
      {!!edit.length && <Move list={edit} {...w} close={() => group([])} />}
      {!!recover.length && (
        <Recover
          list={recover}
          persist={persist}
          problem={problem}
          close={() => fill([])}
        />
      )}
      {!!compare.length && (
        <Compare
          {...w}
          list={compare}
          readOnly={compare.some((i) => i.id.includes("#frame"))}
          close={() => pair([])}
          experiment={(i) => {
            pair([])
            experiment(i)
          }}
        />
      )}
      {rating && (
        <Evaluation {...rating} persist={persist} close={() => rate(null)} />
      )}
      {batch && (
        <Batch
          {...w}
          draft={apply(blank("recipe"), batch, items)}
          close={() => experiment(null)}
        />
      )}
    </main>
  )
}
function Move({
  list,
  items,
  persist,
  close,
}: { list: Item[]; close: () => void } & Workspace) {
  const [q, set] = useState<Fields>({})
  const p = items.find((i) => i.id === q.project)
  return (
    <Modal title="移动到项目" close={close}>
      <Select
        label="目标项目"
        list={items.filter((i) => i.kind === "project")}
        value={q.project}
        change={(i) => set({ project: i?.id || "", scene: "" })}
      />
      {p && (
        <Choose
          label="目标场景"
          options={["", ...JSON.parse(p.fields.scenes || "[]")]}
          value={q.scene}
          change={(scene) => set({ ...q, scene })}
        />
      )}
      <Action
        active
        disabled={!q.project}
        on={() =>
          persist(
            list.map((i) => mark(i, q)),
            close
          )
        }
      >
        移动 {list.length} 条
      </Action>
    </Modal>
  )
}
