import { useEffect, useState } from "react"
import { ArrowDown, ArrowUp, X, Plus } from "lucide-react"
import { Action, Modal, Tools } from "./gallery"
import { Choose, Field, Text, Picture } from "./controls"
import { Select, FieldsGrid } from "./model-fields"
import {
  blank,
  defaultsFor,
  renderPrompt,
  type Item,
  type Fields,
  type Photo,
} from "./model"
import {
  flow,
  recipeFrom,
  scenes,
  split,
  stages,
  versions,
  distinct,
  projectOf,
  field,
  web,
} from "./creation"
import { decode } from "./generation"
import { resolveProjectId, type ProjectDirectory, type Workspace } from "./workspace-types"
import { operation, webPrompt } from "./client"
import { apply } from "./studio-apply"
type Data = { draft: Item; set: (i: Item) => void; items: Item[] }
export function Projects({
  items,
  value,
  change,
  persist,
  problem,
}: {
  items: Item[]
  value: Fields
  change: (f: Fields) => void
  persist: Workspace["persist"]
  problem: string
}) {
  const [edit, show] = useState<Item | null>(null),
    [error, tell] = useState(""),
    [directory, setDirectory] = useState<ProjectDirectory>(),
    [retry, reload] = useState(0)
  const editing = !!edit
  useEffect(() => {
    if (!editing) return
    const controller = new AbortController()
    operation<ProjectDirectory>("workspaces", {}, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setDirectory(res)
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setDirectory({ available: false, items: [], error: e.message })
      })
    return () => controller.abort()
  }, [editing, retry])
  const list = items.filter((i) => i.kind === "project" && !i.shelf)
  const current = list.find((i) => i.id === value.project)
  const projects = directory?.items || []
  const projectId = resolveProjectId(
    (edit?.fields.projectId ?? edit?.fields.workspaceId ?? "").trim(), projects
  )
  const linked = projects.find((p) => p.projectId === projectId)
  const warning = directory && (!directory.available
    ? directory.error || "项目名录读取失败"
    : projectId && !linked?.available
      ? linked ? "关联项目目录不可用" : "原关联项目已不在名录中"
      : "")
  return (
    <>
      <select
        aria-label="创作项目"
        className="ir-select"
        value={current?.id || ""}
        onChange={(e) => change({ project: e.target.value, scene: "" })}
      >
        <option value="">全部项目</option>
        {list.map((i) => (
          <option key={i.id} value={i.id}>
            {i.name}
          </option>
        ))}
      </select>
      {current && (
        <select
          aria-label="场景"
          className="ir-select"
          value={value.scene || ""}
          onChange={(e) => change({ scene: e.target.value })}
        >
          <option value="">全部场景</option>
          {scenes(current).map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      )}
      <Action
        on={() => {
          tell("")
          setDirectory(undefined)
          show(current || { ...blank("project"), id: crypto.randomUUID() })
        }}
      >
        {current ? "管理项目" : "新建项目"}
      </Action>
      {edit && (
        <Modal title="项目与场景" close={() => show(null)}>
          <Tools>
            {list.map((i) => (
              <Action key={i.id} active={edit.id === i.id} on={() => show(i)}>
                {i.name}
              </Action>
            ))}
            <Action
              on={() => show({ ...blank("project"), id: crypto.randomUUID() })}
            >
              <Plus />
              新项目
            </Action>
          </Tools>
          <Text
            k="name"
            title="项目名称"
            f={{ name: edit.name }}
            set={(v) => show({ ...edit, name: v.name })}
          />
          <Field title="关联注册项目（可选）">
            <select
              aria-label="关联注册项目"
              className="ir-select w-full"
              disabled={!directory?.available}
              value={projectId}
              onChange={(e) =>
                show({
                  ...edit,
                  fields: { ...edit.fields, projectId: e.target.value },
                })
              }
            >
              <option value="">不关联项目</option>
              {projectId && !linked && (
                <option value={projectId}>
                  {projectId}（保留原关联）
                </option>
              )}
              {projects.map((w) => (
                <option key={w.projectId} value={w.projectId} disabled={!w.available}>
                  {w.label ? `${w.label} · ${w.name}` : w.name}
                  {!w.available ? "（目录不可用）" : ""}
                </option>
              ))}
            </select>
            {!directory && <span role="status">读取项目名录中…</span>}
            {warning && (
              <div role="alert">
                {warning} <Action on={() => { setDirectory(undefined); reload((n) => n + 1) }}>重试</Action>
              </div>
            )}
          </Field>
          <Text
            long
            k="scenes"
            title="场景，每行一个"
            f={{ scenes: edit.fields.text ?? scenes(edit).join("\n") }}
            set={(v) =>
              show({ ...edit, fields: { ...edit.fields, text: v.scenes } })
            }
          />
          <Text
            long
            k="note"
            title="创作目标"
            f={{ note: edit.note }}
            set={(v) => show({ ...edit, note: v.note })}
          />
          <span role="alert">{error || problem}</span>
          <Action
            active
            on={() => {
              const names = distinct(
                (edit.fields.text ?? scenes(edit).join("\n"))
                  .split("\n")
                  .map((s) => s.trim())
              )
              if (
                !edit.name.trim() ||
                list.some((i) => i.id !== edit.id && i.name === edit.name)
              )
                return tell("请输入不重复的项目名称")
              if (
                items.some(
                  (i) =>
                    projectOf(i) === edit.id &&
                    field(i, "scene") &&
                    !names.includes(field(i, "scene"))
                )
              )
                return tell("请保留仍有关联的场景，或先批量移出记录和方案")
              const next = {
                ...edit,
                fields: {
                  scenes: JSON.stringify(names),
                  ...(projectId ? { projectId } : {}),
                },
              }
              persist([next], () => {
                change({
                  project: edit.id,
                  scene: names.includes(value.scene)
                    ? value.scene
                    : names[0] || "",
                })
                show(null)
              })
            }}
          >
            保存项目
          </Action>
        </Modal>
      )}
    </>
  )
}
export function RecipeSave({
  draft,
  items,
  busy,
  close,
  commit,
  problem,
}: {
  draft: Item
  items: Item[]
  busy: boolean
  close: () => void
  commit: (i: Item) => void
  problem: string
}) {
  const f = draft.fields,
    source = items.find((i) => i.kind === "recipe" && i.id === f.recipe)
  const [mode, choose] = useState(source ? "保存新版本" : "另建方案"),
    [v, set] = useState<Fields>({
      name: draft.name || f.promptName || "",
      type: f.recipeType || "固定方案",
    })
  return (
    <Modal title="保存生成方案" close={close}>
      <Tools>
        {source && (
          <Choose
            label="保存方式"
            options={["保存新版本", "另建方案"]}
            value={mode}
            change={choose}
          />
        )}
        <Choose
          label="方案类型"
          options={["固定方案", "模板"]}
          value={v.type}
          change={(type) => set({ ...v, type })}
        />
      </Tools>
      <Text title="方案名称" k="name" f={v} set={set} />
      <Text title="版本说明" k="note" long f={v} set={set} />
      {v.type === "模板" && (
        <p>
          移除当前角色和上一步成片，使用时重新选角。请检查描述中的固定人物特征。
        </p>
      )}
      {source && mode === "保存新版本" && (
        <p>
          {source.name} · v{versions(source)} → v{versions(source) + 1}
        </p>
      )}
      {problem && <p className="text-destructive">{problem}</p>}
      <Action
        active
        disabled={busy || !v.name.trim()}
        on={() => {
          const x = recipeFrom(draft, v.name, v.type === "模板")
          if (source && mode === "保存新版本") {
            x.id = source.id
            x.rev = source.rev
          } else if (source) x.fields.fork = source.id
          commit({ ...x, note: v.note || "" })
        }}
      >
        {busy ? "保存中…" : "保存方案"}
      </Action>
    </Modal>
  )
}
export function Direction({ draft, items, set }: Data) {
  const f = draft.fields,
    cast = split(f.castIds),
    people = items.filter((i) => i.kind === "character" && i.id !== f.character)
  const update = (fields: Fields, photos: Photo[] = draft.photos) => {
    const next = { ...f, ...fields }
    next.consistency = ["身份", "发型", "年龄", "体型", "服装", "表情"]
      .filter((k) => next["固定." + k] && next["固定." + k] !== "自由")
      .map((k) => k + " · " + next["固定." + k])
      .join("，")
    next.cast = split(next.castIds)
      .map((id) =>
        [items.find((x) => x.id === id)?.name, next["人物." + id]]
          .filter(Boolean)
          .join(" · ")
      )
      .join("\n")
    set({ ...draft, photos, fields: next })
  }
  return (
    <details className="ic-box">
      <summary>
        一致性与多人构图{cast.length ? " · " + (1 + cast.length) + " 人" : ""}
      </summary>
      <div className="ir-fields">
        {["身份", "发型", "年龄", "体型", "服装", "表情"].map((k) => (
          <Field key={k} title={k}>
            <Choose
              label={k}
              value={f["固定." + k] || "自由"}
              options={["自由", "保持原样", "严格保持", "按参考图", "按提示词"]}
              change={(v) => update({ ["固定." + k]: v })}
            />
          </Field>
        ))}
      </div>
      {draft.fields.character && (
        <Select
          label="添加其他角色"
          list={people.filter((i) => !cast.includes(i.id))}
          change={(i) => {
            if (i)
              update({ castIds: [...cast, i.id].join(",") }, [
                ...draft.photos,
                ...defaultsFor(i).map((p) => ({
                  ...p,
                  origin: i.id,
                  person: i.name,
                })),
              ])
          }}
        />
      )}
      {cast.map((id) => (
        <div key={id}>
          <Text
            title={
              items.find((i) => i.id === id)?.name + " · 位置 / 动作 / 服装"
            }
            k={"人物." + id}
            f={f}
            set={(v) => update(v)}
          />
          <Action
            on={() =>
              update(
                { castIds: cast.filter((x) => x !== id).join(",") },
                draft.photos.filter((p) => p.origin !== id)
              )
            }
          >
            移除角色
          </Action>
        </div>
      ))}
      <Text k="direction" title="构图与人物关系" f={f} set={(v) => update(v)} />
    </details>
  )
}
export function Blocks({ draft, set, items }: Data) {
  const f = draft.fields,
    parts = decode<Fields[]>(f.blocks, []),
    source = items.find((i) => i.id === f.promptId)
  const patch = (blocks: Fields[]) =>
    set({
      ...draft,
      fields: {
        ...f,
        blocks: JSON.stringify(blocks),
        prompt: blocks
          .filter((b) => !b.off)
          .map((b) => b.text)
          .filter(Boolean)
          .join("\n"),
      },
    })
  const add = (name: string, text = "") =>
    patch([
      ...(parts.length
        ? parts
        : f.prompt
          ? [{ name: "原始描述", text: f.prompt }]
          : []),
      { name, text },
    ])
  return (
    <details className="ic-box">
      <summary>结构化编辑与提示词片段</summary>
      {source && (
        <Select
          label="使用历史版本"
          list={(source.versions || []).map((v, k) => ({
            ...source,
            id: String(k + 1),
            name: "v" + (k + 1) + " · " + (v.reason || v.prompt.slice(0, 30)),
          }))}
          value={f.promptRev}
          change={(i) => {
            if (!i) return
            const next = apply(
              draft,
              {
                ...source,
                fields: { ...source.fields, ...source.versions?.[+i.id - 1] },
                versions: source.versions?.slice(0, +i.id),
              },
              items
            )
            set(next)
          }}
        />
      )}
      <Select
        label="添加片段"
        list={items.filter((i) => i.kind === "prompt" && !!i.fields.prompt)}
        change={(i) => i && add(i.name, i.fields.prompt)}
      />
      <Tools>
        {["人物", "动作", "服装", "场景", "光影", "摄影", "细节"].map((x) => (
          <Action key={x} on={() => add(x)}>
            <Plus />
            {x}
          </Action>
        ))}
      </Tools>
      {parts.map((b, k) => {
        const update = (v: Fields) =>
          patch(parts.map((a, n) => (n === k ? v : a)))
        const move = (n: number) => {
          const a = [...parts]
          a.splice(n, 0, ...a.splice(k, 1))
          patch(a)
        }
        return (
          <div key={k} className="im-box">
            <Tools>
              <Action
                active={!b.off}
                on={() => update({ ...b, off: b.off ? "" : "1" })}
              >
                {b.name}
              </Action>
              <Action disabled={!k} on={() => move(k - 1)}>
                <ArrowUp />
              </Action>
              <Action disabled={k === parts.length - 1} on={() => move(k + 1)}>
                <ArrowDown />
              </Action>
              <Action on={() => patch(parts.filter((_, n) => n !== k))}>
                <X />
              </Action>
            </Tools>
            <Text k="text" title={b.name} f={b} set={update} long />
          </div>
        )
      })}
      {source && <p className="ig-sub">原始模板 · {source.fields.prompt}</p>}
      {web(f) && (
        <p className="whitespace-pre-wrap">
          {webPrompt({ ...draft, fields: { ...f, resolved: renderPrompt(f) } })}
        </p>
      )}
    </details>
  )
}
export function Steps({ draft, set, items }: Data) {
  const f = draft.fields,
    steps = flow(f),
    pos = Number(f.step || 0)
  const save = (rows: Fields[], step = pos) =>
    set({
      ...draft,
      fields: {
        ...f,
        ...(rows[step]
          ? {
              stage: rows[step].stage,
              preserve: rows[step].preserve || "",
              modify: rows[step].modify || "",
            }
          : {}),
        flow: JSON.stringify(rows),
        step: String(step),
      },
    })
  const start = (k: number) => {
    const row = steps[k],
      preset = items.find((i) => i.id === row.preset)
    const next = preset ? apply(draft, preset, items) : draft
    set({
      ...next,
      fields: {
        ...next.fields,
        ...row,
        step: String(k),
        creationMode: "分步创作",
      },
    })
  }
  return (
    <div className="im-box">
      <Tools>
        <strong>创作步骤</strong>
        <Action
          on={() =>
            save([
              ...steps,
              {
                stage: stages[(steps.length + 1) % stages.length],
                preserve: "",
                modify: "",
              },
            ])
          }
        >
          添加步骤
        </Action>
        {!steps.length && (
          <Action
            on={() =>
              save(
                stages
                  .slice(1, 7)
                  .map((stage) => ({ stage, preserve: "", modify: "" }))
              )
            }
          >
            载入人像流程
          </Action>
        )}
      </Tools>
      {steps.map((v, k) => {
        const change = (data: Fields) =>
          save(steps.map((x, n) => (k === n ? data : x)))
        return (
          <details key={k}>
            <summary>
              {k + 1} · {v.stage} {k === pos ? " · 当前" : ""}
            </summary>
            <Tools>
              <Choose
                label="步骤类型"
                options={distinct([v.stage, ...stages])}
                value={v.stage}
                change={(stage) => change({ ...v, stage })}
              />
              <Select
                label="阶段预设"
                list={items.filter((x) => x.kind === "preset")}
                value={v.preset}
                change={(i) => change({ ...v, preset: i?.id || "" })}
              />
            </Tools>
            <FieldsGrid
              f={v}
              set={change}
              names={{ preserve: "保留区域 / 内容", modify: "本轮修改要求" }}
            />
            <Tools>
              <Action active on={() => start(k)}>
                应用此步
              </Action>
              <Action
                on={() =>
                  save(
                    steps.filter((_, n) => n !== k),
                    0
                  )
                }
              >
                移除步骤
              </Action>
            </Tools>
          </details>
        )
      })}
      <Select
        label="追加前序结果"
        list={items
          .filter((x) => x.kind === "run" && x.outputs.length)
          .flatMap((i) =>
            i.outputs.map((p, n) => ({
              ...i,
              id: i.id + "_" + n,
              name: i.name + " · " + (n + 1),
            }))
          )}
        change={(x) => {
          if (!x) return
          const [id, n] = x.id.split("_"),
            p = x.outputs[+n]
          if (draft.photos.some((a) => a.src === p.src)) return
          set({
            ...draft,
            photos: [...draft.photos, { ...p, role: "上一步成片", origin: id }],
            fields: {
              ...f,
              parents: distinct([...split(f.parents), id]).join(","),
            },
          })
        }}
      />
    </div>
  )
}
export function Strip({
  runs,
  open,
  select,
  branch,
}: {
  runs: Item[]
  open: Workspace["open"]
  select: (p: Photo) => void
  branch: (i: Item, p: Photo) => void
}) {
  const [mode, choose] = useState("最近生成")
  const list = runs
    .filter(
      (i) =>
        mode === "最近生成" ||
        (mode === "待回填" && !i.outputs.length) ||
        (mode === "已选成片" &&
          i.outputs.some((p) => i.meta?.["pick." + p.src] === "正式成片"))
    )
    .slice(0, 40)
  return (
    <details className="ic-strip" open>
      <summary>创作结果 · {runs.length}</summary>
      <Tools>
        {["最近生成", "待回填", "已选成片"].map((x) => (
          <Action key={x} active={mode === x} on={() => choose(x)}>
            {x}
          </Action>
        ))}
      </Tools>
      <div className="flex gap-2 overflow-x-auto">
        {list.length
          ? list.flatMap((i) =>
              (i.outputs.length ? i.outputs : [undefined]).map((p, k) => (
                <div
                  key={i.id + k}
                  className="flex shrink-0 items-center gap-2 rounded-lg border p-1"
                >
                  {p && (
                    <button
                      className="size-16 overflow-hidden rounded-md"
                      onClick={() => select(p)}
                    >
                      <Picture photo={p} className="object-cover" />
                    </button>
                  )}
                  <div className="grid gap-1">
                    <button
                      className="max-w-44 truncate text-left"
                      onClick={() => open(i)}
                    >
                      {i.name}
                    </button>
                    {p ? (
                      <Action on={() => branch(i, p)}>继续创作</Action>
                    ) : (
                      <Action on={() => open(i)}>回填结果</Action>
                    )}
                  </div>
                </div>
              ))
            )
          : "暂无匹配任务"}
      </div>
    </details>
  )
}
