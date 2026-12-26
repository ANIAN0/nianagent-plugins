import { useState } from "react"
import { Input } from "@/ui/input"
import { Choose, Field, Picture } from "./controls"
import { Tools, Action, Modal } from "./gallery"
import {
  blank,
  renderPrompt,
  roles,
  validate,
  type Item,
  type Fields,
} from "./model"
import {
  group,
  withFields,
  makeSet,
  mergePhotos,
  words,
  unique,
} from "./reference-model"
import type { Workspace } from "./workspace-types"
import { apply } from "./studio-apply"
import { exportTasks } from "./client"
export const actions = [
  "批量整理",
  "关联角色",
  "关联提示词",
  "加入组合",
  "对照实验",
  "导出素材",
  "归档",
  "移入回收站",
]
type Props = Workspace & {
  list: Item[]
  mode: string
  close: () => void
  problem: string
  busy: boolean
}
export function ReferenceAction({
  list,
  mode,
  items,
  persist,
  close,
  problem,
  busy,
}: Props) {
  const [f, set] = useState<Fields>({})
  const patch = (k: string, v: string) => set({ ...f, [k]: v })
  const [err, fail] = useState("")
  const [working, lock] = useState(false)
  const people = items.filter((x) => x.kind === "character" && !x.shelf)
  const prompts = items.filter(
    (x) =>
      x.kind === "prompt" && x.fields.prompt && !x.fields.fragment && !x.shelf
  )
  const sets = items.filter((x) => group(x) && !list.includes(x) && !x.shelf)
  const models = items.filter((x) => x.kind === "preset" && !x.shelf)
  function select(k: string, label: string, rows: Item[], empty = "请选择") {
    return (
      <Field title={label}>
        <select
          aria-label={label}
          className="ir-select"
          value={f[k] || ""}
          onChange={(e) => patch(k, e.target.value)}
        >
          <option value="">{empty}</option>
          {rows.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </Field>
    )
  }
  const text = (k: string, label: string) => (
    <Field title={label}>
      <Input value={f[k] || ""} onChange={(e) => patch(k, e.target.value)} />
    </Field>
  )
  const choose = (k: string, label: string, opts: string[]) => (
    <Field title={label}>
      <Choose
        value={f[k] || opts[0]}
        label={label}
        options={opts}
        change={(v) => patch(k, v)}
      />
    </Field>
  )
  const ps = makeSet(list).photos
  const update = (s: string, k: string) => {
    const values = words(f[k])
    return !values.length
      ? s || ""
      : (f.method === "替换"
          ? values
          : f.method === "移除"
            ? words(s).filter((v) => !values.includes(v))
            : unique([...words(s), ...values])
        ).join("，")
  }
  const [baseline, include] = useState(true)
  const [split, separate] = useState(true)
  const [selected, mark] = useState<number[]>(ps.map((_, i) => i))
  const photos = ps.filter((_, i) => selected.includes(i))
  function plan() {
    let d = blank("recipe")
    for (const id of [f.model, f.character, f.prompt]) {
      const x = items.find((v) => v.id === id)
      if (x) d = apply(d, x, items)
    }
    const batch = crypto.randomUUID()
    const seed =
      f.seed?.trim() ||
      d.fields.seed ||
      String(crypto.getRandomValues(new Uint32Array(1))[0])

    const groups = split || list.length === 1 ? list : [makeSet(list, "组合")]
    return [...(baseline ? [null] : []), ...groups].map((x, i) => {
      const draft = x ? apply(d, x, items) : d
      const fields: Fields = {
        ...draft.fields,
        batch,
        seed,
        caseId: String(i + 1),
        stage: "参考对照",
        resolved: renderPrompt(draft.fields),
      }
      return {
        ...draft,
        id: crypto.randomUUID(),
        kind: "run" as const,
        name:
          (f.name || fields.promptName || "参考实验") +
          " · " +
          (x ? x.name : "无附加参考"),
        fields,
        photos: draft.photos.filter((p) => !p.disabled),
      }
    })
  }
  function submit() {
    fail("")
    let change: Item[] = []
    if (mode === "归档" || mode === "移入回收站")
      change = list.map((x) => ({
        ...x,
        shelf: mode === "归档" ? "archive" : "trash",
        previousShelf: x.shelf,
      }))
    if (mode === "批量整理") {
      change = list.map((r) => {
        let photos = r.photos.slice()
        if (f.role && f.role !== "不修改") {
          if (f.method === "移除")
            photos = photos.filter((p) => p.role !== f.role)
          else if (f.method === "替换")
            photos = mergePhotos(
              [],
              r.photos.map((p) => ({ ...p, role: f.role }))
            )
          else
            photos = mergePhotos(
              photos.filter((p) => p.role !== "待整理" && p.role !== "原图"),
              photos.map((p) => ({ ...p, role: f.role }))
            )
        }
        if (!photos.length) photos = [{ ...r.photos[0], role: "待整理" }]
        return {
          ...withFields(r, {
            tags: update(r.fields.tags, "tags"),
            folders: update(r.fields.folders, "folders"),
            ...(f.score && f.score !== "不修改"
              ? { score: f.score === "清除" ? "" : f.score }
              : {}),
            ...(f.star && f.star !== "不修改"
              ? { star: f.star === "收藏" ? "1" : "" }
              : {}),
            ...(f.role && f.role !== "不修改" && !group(r)
              ? { referenceType: "single" }
              : {}),
          }),
          photos: photos.map((p) => ({
            ...p,
            ...(f.phase && f.phase !== "不修改" ? { phase: f.phase } : {}),
            ...(f.strength && f.strength !== "不修改"
              ? { strength: f.strength }
              : {}),
          })),
        }
      })
    }
    if (mode === "关联角色") {
      if (!f.character) return fail("请选择角色")
      change = list.map((r) =>
        withFields(r, {
          characters: unique([
            ...words(r.fields.characters).filter((id) => id !== f.character),
            ...(f.relation === "取消推荐" ? [] : [f.character]),
          ]).join(","),
        })
      )
    }
    if (mode === "关联提示词") {
      const p = prompts.find((x) => x.id === f.prompt)
      if (!p) return fail("请选择提示词")
      const g = f.group?.trim() || list[0].name
      const examples = f.relation === "来源示例"
      const unbind = f.relation === "解除关联"
      const rest = p.photos.filter((t) => {
        const match = list.some((r) =>
          group(r) ? t.setId === r.id : t.origin === r.id && !t.setId
        )
        return !match || (!unbind && (examples ? !!t.group : t.group !== g))
      })
      const updated = photos.map((t) => ({
        ...t,
        role: examples ? "示例" : t.role,
        group: examples ? "" : g,
      }))
      if (!unbind && !updated.length) return fail("请选择要关联的用途")
      const next = unbind ? rest : [...rest, ...updated]
      const refGroup =
        !examples && !unbind && f.relation !== "备用组合"
          ? g
          : next.some((v) => v.group === p.fields.refGroup)
            ? p.fields.refGroup
            : ""
      change = [{ ...withFields(p, { refGroup }), photos: next }]
    }
    if (mode === "加入组合") {
      const item = sets.find((v) => v.id === f.set)
      if (!item || !photos.length) return fail("请选择组合和参考图")
      change = [{ ...item, photos: mergePhotos(item.photos, photos) }]
    }
    if (mode === "对照实验") {
      if (!f.prompt || !f.model) return fail("请选择提示词和模型预设")
      if (f.seed?.trim() && !/^\d{1,10}$/.test(f.seed.trim()))
        return fail("Seed 请填写 1 到 10 位数字")
      change = plan()
      for (const x of change) {
        const issue = validate(x)
        if (issue || /{{[^{}]+}}/.test(x.fields.resolved))
          return fail(issue || "请在创作中心补齐变量后再创建任务")
      }
    }
    if (mode === "导出素材") {
      lock(true)
      const variants = list.map((r) => ({
        ...r,
        photos:
          f.range === "原图"
            ? Array.from(
                new Map(
                  r.photos.map((p) => [p.src, { ...p, crop: "", region: "" }])
                ).values()
              )
            : r.photos,
      }))
      void exportTasks(variants)
        .then(close)
        .catch((e) => fail(e.message))
        .finally(() => lock(false))
      return
    }
    if (!change.length || change.length > 200)
      return fail("每批可处理 1 至 200 项")
    persist(change, close)
  }
  return (
    <Modal title={mode + " · " + list.length + " 项"} close={close}>
      {mode === "批量整理" && (
        <div className="ir-fields">
          {choose("method", "用途、标签和收藏夹操作", ["添加", "移除", "替换"])}
          {choose("role", "用途", ["不修改", ...roles])}
          {text("tags", "标签")}
          {text("folders", "收藏夹路径")}
          {choose("score", "评分", ["不修改", "5", "4", "3", "2", "1", "清除"])}
          {choose("star", "收藏状态", ["不修改", "收藏", "取消收藏"])}
          {choose("strength", "建议强度", ["不修改", "低", "中", "高"])}
          {choose("phase", "参与阶段", [
            "不修改",
            "构图",
            "造型",
            "场景",
            "融合",
            "细节修复",
          ])}
        </div>
      )}
      {mode === "关联角色" && (
        <Tools>
          {select("character", "关联角色", people)}
          {choose("relation", "操作", ["推荐给角色", "取消推荐"])}
        </Tools>
      )}
      {mode === "关联提示词" && (
        <div className="ir-fields">
          {select("prompt", "提示词", prompts)}
          {choose("relation", "关联方式", [
            "默认参考组合",
            "备用组合",
            "来源示例",
            "解除关联",
          ])}
          {text("group", "组合名称（默认使用首项名称）")}
        </div>
      )}
      {mode === "加入组合" && select("set", "已有组合", sets)}
      {(mode === "关联提示词" || mode === "加入组合") &&
        f.relation !== "解除关联" && (
          <Tools>
            {ps.map((p, i) => (
              <Action
                key={i}
                active={selected.includes(i)}
                on={() =>
                  mark(
                    selected.includes(i)
                      ? selected.filter((x) => x !== i)
                      : [...selected, i]
                  )
                }
              >
                {p.role} · {p.region || p.detail}
              </Action>
            ))}
          </Tools>
        )}
      {mode === "导出素材" &&
        choose("range", "导出内容", ["用途配置与局部图片", "原图"])}
      {mode === "对照实验" && (
        <>
          <div className="ir-fields">
            {text("name", "实验名称")}
            {text("seed", "Seed（留空沿用预设或统一随机）")}
            {select("character", "角色", people, "不使用角色")}
            {select("prompt", "提示词", prompts)}
            {select("model", "模型预设", models)}
          </div>
          <Tools>
            <Action active={split} on={() => separate(true)}>
              分别使用
            </Action>
            <Action active={!split} on={() => separate(false)}>
              组合使用
            </Action>
            <label>
              <input
                type="checkbox"
                checked={baseline}
                onChange={(e) => include(e.target.checked)}
              />{" "}
              包含无附加参考的对照组
            </label>
          </Tools>
          <p>
            将创建 {(split ? list.length : 1) + Number(baseline)}{" "}
            个手动任务，沿用相同的角色、提示词和模型参数。
          </p>
        </>
      )}
      {(mode === "归档" || mode === "移入回收站") && (
        <p>保留媒体原件和已有创作快照。</p>
      )}
      <Tools>
        {ps.slice(0, 12).map((p, i) => (
          <div key={i} className="ir-thumb">
            <Picture photo={p} className="object-contain" />
          </div>
        ))}
      </Tools>
      <div className="ir-save">
        <span className="mr-auto text-destructive" role="alert">
          {err || problem}
        </span>
        <Action on={close}>取消</Action>
        <Action disabled={busy || working} active on={submit}>
          {mode === "对照实验" ? "创建对照任务" : "确认"}
        </Action>
      </div>
    </Modal>
  )
}
