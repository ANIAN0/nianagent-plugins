import {
  blank,
  renderPrompt,
  validate,
  type Fields,
  type Item,
  type Photo,
} from "./model"
import {
  normalizePlatform,
  decode,
  hydrate,
  issues,
  layers,
  stack,
} from "./generation"

export const web = (f: Fields) => ["GPT", "Gemini"].includes(f.provider)
export const distinct = (a: string[]) => Array.from(new Set(a.filter(Boolean)))
export const split = (s = "") =>
  distinct(s.split(/[,，\n]/).map((x) => x.trim()))
export const field = (i: Item, key: string) =>
  i.meta?.[key] ?? i.fields[key] ?? ""
export const statuses = [
  "待执行",
  "已导出",
  "已提交",
  "执行中",
  "待回填",
  "部分完成",
  "待选片",
  "已完成",
  "失败",
  "已取消",
]
export const picks = ["待筛选", "候选", "正式成片", "待修改", "淘汰"]
export const pickOf = (i: Item, p: Photo) =>
  i.meta?.["pick." + p.src] || picks[0]
export function statusOf(i: Item) {
  const state = i.meta?.state
  if (
    state &&
    !["待选片", "部分完成"].includes(state) &&
    !(i.outputs.length > 0 && ["已导出", "待回填", "已提交", "执行中"].includes(state))
  )
    return state
  if (!i.outputs.length) return "待执行"
  if (i.outputs.length < +i.fields.count) return "部分完成"
  return i.outputs.some((p) => pickOf(i, p) === "正式成片")
    ? "已完成"
    : "待选片"
}
export function mark(i: Item, meta: Fields) {
  const old = i.meta || {}
  return {
    ...i,
    meta: {
      ...old,
      ...meta,
      ...(meta.state && meta.state !== statusOf(i)
        ? {
            history: [
              old.history,
              new Date().toLocaleString() + " · " + meta.state,
            ]
              .filter(Boolean)
              .join("\n"),
          }
        : {}),
    },
  }
}
export const projectOf = (i: Item) => field(i, "project")
export const sessionOf = (i: Item) => field(i, "session")
export const scenes = (i?: Item) => decode<string[]>(i?.fields.scenes, [])
export const versions = (i: Item) => i.versions?.length || 1
export function snapshot(i: Item, n: number) {
  const v = i.versions?.[n - 1]
  if (!v) return i
  return {
    ...i,
    name: v._name,
    note: v._note,
    fields: decode<Fields>(v._fields, {}),
    photos: decode<Photo[]>(v._photos, []),
    rev: n,
    versions: undefined,
  }
}
export const inputsOf = (i: Item) =>
  distinct([
    i.fields.parent,
    ...split(i.fields.parents),
    ...i.photos.map((p) => p.origin),
  ])
export const byTime = (i: Item) =>
  Number(i.fields.created) || Date.parse(i.fields.timestamp) || i.updated
export function related(items: Item[], draft: Item) {
  return items
    .filter(
      (r) =>
        r.kind === "run" &&
        !r.shelf &&
        (!projectOf(draft) || projectOf(r) === projectOf(draft)) &&
        (!field(draft, "scene") || field(r, "scene") === field(draft, "scene"))
    )
    .sort((a, b) => byTime(b) - byTime(a))
}
export const channels = [
  "快速创作",
  "参考创作",
  "分步创作",
  "批量创作",
  "对照实验",
]
export const stages = [
  "直接生成",
  "构图",
  "人物身份",
  "服装调整",
  "场景设计",
  "光影融合",
  "局部修复",
  "高清处理",
  "后期调色",
]
export const flow = (f: Fields) => decode<Fields[]>(f.flow, [])
export function locked(before: Item, next: Item) {
  const f = { ...next.fields }
  for (const key of split(before.fields.locks)) {
    if (web(f) && !["size", "count"].includes(key)) continue
    if (before.fields[key] != null) f[key] = before.fields[key]
  }
  return { ...next, fields: f }
}
// Imported runs retain the original parameter snapshot. Only enrich from the
// recorded recipe version, never from its latest revision.
export function linkedRun(i: Item, items: Item[]) {
  if (i.kind !== "run" || !i.meta?.recipe || i.fields.recipe) return i
  const recipe = items.find(
    (x) => x.kind === "recipe" && x.id === i.meta?.recipe
  )
  const n = Number(i.meta.recipeRev)
  if (!recipe || !recipe.versions?.[n - 1]) return i
  const fields = { ...snapshot(recipe, n).fields, ...i.fields }
  for (const k of [
    "project",
    "scene",
    "recipe",
    "recipeName",
    "recipeRev",
    "batch",
  ])
    if (i.meta[k] !== undefined) fields[k] = i.meta[k]
  return { ...i, fields }
}
export function prepareDraft(i: Item, items: Item[]) {
  const fields = hydrate(linkedRun(i, items).fields, items)
  for (const k of [
    "project",
    "scene",
    "recipe",
    "recipeName",
    "recipeRev",
    "session",
    "round",
  ])
    if (field(i, k)) fields[k] = field(i, k)
  if (i.meta?.conversation) fields.conversation = i.meta.conversation
  return { ...i, fields }
}
export function recipeFrom(i: Item, name: string, template: boolean) {
  const fields: Fields = {
    ...i.fields,
    recipeType: template ? "模板" : "固定方案",
  }
  for (const k of [
    "lastRun",
    "created",
    "timestamp",
    "elapsedSec",
    "sourceFile",
    "runId",
    "batch",
    "caseId",
    "parent",
    "parents",
    "session",
    "round",
    "conversation",
    "recipe",
    "recipeRev",
    "recipeName",
    "validationJob",
    "validationSource",
    "experiment",
    "retryOf",
    "submitted",
    "taskId",
  ])
    delete fields[k]
  let photos = i.photos
  if (template) {
    const keys = [
      "character",
      "characterName",
      "characterRev",
      "characterNegative",
      "identity",
      "characterParams",
      "cast",
      "castIds",
    ]
    photos = photos.filter(
      (p) =>
        p.origin !== fields.character &&
        !p.person &&
        !["原图", "证件照", "上一步成片"].includes(p.role)
    )
    if (fields.characterNegative && fields.negative)
      fields.negative = fields.negative
        .replace(fields.characterNegative, "")
        .replace(/,\s*$/, "")
    for (const k of keys) delete fields[k]
  }
  fields.resolved = renderPrompt(fields)
  return { ...blank("recipe"), name, fields, photos }
}
export function task(d: Item, batch = "", index = ""): Item {
  const f: Fields = {
    ...d.fields,
    created: String(Date.now()),
    stage: d.fields.stage || "直接生成",
    batch,
    caseId: index,
  }
  normalizePlatform(f)
  if (f.stack) Object.assign(f, stack(f, layers(f)))
  f.resolved = renderPrompt(f)
  return {
    ...blank("run"),
    id: crypto.randomUUID(),
    name:
      d.name.trim() ||
      [f.characterName, f.promptName || f.scene || f.stage]
        .filter(Boolean)
        .join(" · "),
    fields: f,
    photos: d.photos.filter((p) => !p.disabled),
  }
}
export function invalid(i: Item, items: Item[]) {
  if (i.fields.recipeType === "模板" && !i.fields.character)
    return "请为模板选择角色"
  if (/{{[^{}]+}}/.test(renderPrompt(i.fields))) return "请填写提示词变量"
  return validate(i) || issues(i.fields, i.photos, items).errors[0] || ""
}
export function forPlatform(d: Item, provider: string, items: Item[]) {
  if (provider === d.fields.provider) return d
  const dest = items.find(
    (x) =>
      x.kind === "asset" &&
      x.fields.type === "运行环境" &&
      x.fields.provider === provider
  )
  let f: Fields = {
    ...d.fields,
    provider,
    runtimeId: dest?.id || "",
    runtimeName: dest?.name || "",
    workflow: dest?.fields.workflow || "",
    preset: "",
    presetName: "",
    presetRev: "",
    extra: "",
    channel: "",
    tool: web(d.fields) ? "人像work" : d.fields.tool || "人像work",
  }
  for (const k of [
    "session",
    "round",
    "conversation",
    "modelRoot",
    "outputRoot",
    "adapterRoot",
  ])
    delete f[k]
  if (web(f) || web(d.fields)) {
    const model = items.find(
      (x) => x.fields.type === "基础模型" && x.fields.provider === provider
    )
    for (const k of [
      "seed",
      "seedMode",
      "steps",
      "cfg",
      "precision",
      "stack",
      "lora",
      "weight",
      "trigger",
      "adapter",
      "checkpoint",
      "adapterHash",
      "modelPath",
      "sampler",
      "scheduler",
      "denoise",
      "quantization",
      "mode",
      "modelVersion",
      "policy",
      "maxInputs",
    ])
      delete f[k]
    f = {
      ...f,
      model: model?.fields.model || "",
      modelId: model?.id || "",
      capabilities: model?.fields.capabilities || "",
      size: model?.fields.size || f.size || "",
    }
  }
  return { ...d, fields: f }
}
