import { inputGuide } from "./reference-model"
import {
  blank,
  renderPrompt,
  roles,
  type Item,
  type Fields,
  type Photo,
} from "./model"
export const types = ["基础模型", "LoRA", "运行环境"]
export const caps = [
  "文生图",
  "图生图",
  "多图输入",
  "局部重绘",
  "扩图",
  "LoRA",
  "多 LoRA",
  "姿势控制",
  "参考强度",
  "Seed",
  "负面提示词",
  "分阶段",
]
export const params = [
  "provider",
  "model",
  "modelId",
  "modelVersion",
  "runtimeId",
  "runtimeName",
  "workflow",
  "modelRoot",
  "adapterRoot",
  "outputRoot",
  "capabilities",
  "maxInputs",
  "mode",
  "size",
  "count",
  "steps",
  "cfg",
  "seed",
  "seedMode",
  "sampler",
  "scheduler",
  "denoise",
  "precision",
  "quantization",
  "extra",
  "lora",
  "weight",
  "trigger",
  "adapter",
  "modelPath",
  "checkpoint",
  "stack",
  "policy",
  "baseSeed",
  "walkSeed",
  "sampleIndex",
  "prefix",
  "suffix",
  "presetNegative",
  "promptOrder",
  "inactiveParts",
  "adapterHash",
]
export const keys: Fields = {
  model: "基础模型",
  modelVersion: "版本",
  provider: "执行方式",
  runtimeName: "运行环境",
  mode: "生成模式",
  lora: "LoRA 文件",
  checkpoint: "训练步数",
  weight: "权重",
  size: "尺寸",
  steps: "推理步数",
  cfg: "CFG",
  precision: "精度",
  seed: "Seed",
  sampler: "采样器",
  scheduler: "调度器",
  denoise: "重绘强度",
  quantization: "量化",
  count: "数量",
  workflow: "工作流",
  extra: "附加参数",
  trigger: "触发词",
  stack: "扩展组合",
  policy: "参考策略",
  prefix: "前缀",
  suffix: "后缀",
  presetNegative: "负面提示词",
}
export function decode<T>(s: string | undefined, fallback: T): T {
  try {
    if (!s) return fallback
    const parsed = JSON.parse(s)
    if (
      fallback &&
      typeof fallback === "object" &&
      (!parsed ||
        typeof parsed !== "object" ||
        Array.isArray(parsed) !== Array.isArray(fallback))
    )
      return fallback
    return parsed
  } catch {
    return fallback
  }
}
export const pickParams = (f: Fields) =>
  Object.fromEntries(params.filter((k) => f[k] != null).map((k) => [k, f[k]]))
export const assets = (items: Item[], type: string) =>
  items.filter((i) => i.kind === "asset" && !i.shelf && i.fields.type === type)
export const unique = (a: string[]) => Array.from(new Set(a.filter(Boolean)))
export const ids = (s = "") => unique(s.split(/[,，\n]/).map((t) => t.trim()))
export function layers(f: Fields): Fields[] {
  const parsed = decode<Fields[]>(f.stack, [])
  const list = Array.isArray(parsed)
    ? parsed.filter(
        (v) =>
          v &&
          typeof v === "object" &&
          !Array.isArray(v) &&
          Object.values(v).every((x) => typeof x === "string")
      )
    : []
  if (!list.length && !f.stack && f.lora)
    return [
      {
        file: f.lora,
        weight: f.weight || "1",
        trigger: f.trigger || "",
        path: f.modelPath || "",
        checkpoint: f.checkpoint || "",
        code: f.adapter || "",
      },
    ]
  const first = list.find((x) => !x.off)
  return list.map((x) =>
    x === first && f.weight ? { ...x, weight: f.weight } : x
  )
}
export function layer(i: Item, weight = "") {
  const f = i.fields
  return {
    id: i.id,
    name: i.name,
    series: f.series || "",
    modelId: f.modelId || "",
    file: f.file || "",
    path: f.path || "",
    hash: f.hash || "",
    code: f.adapter || "",
    checkpoint: f.checkpoint || "",
    trigger: f.trigger || "",
    weight: weight || f.weight || "1",
    rev: String(i.rev),
  } as Fields
}
export function stack(f: Fields, a: Fields[]): Fields {
  const live = a.filter((x) => !x.off),
    first = live[0]
  return {
    ...f,
    extra:
      f.adapter && first?.code !== f.adapter
        ? (f.extra || "")
            .split(" · ")
            .filter((x) => x !== f.adapter)
            .join(" · ")
        : f.extra || "",
    stack: JSON.stringify(a),
    lora: first?.file || "",
    adapter: first?.code || "",
    modelPath: first?.path || "",
    adapterHash: first?.hash || "",
    checkpoint: first?.checkpoint || "",
    weight: first?.weight || "",
    trigger: unique(
      live.filter((x) => !x.noTrigger).flatMap((x) => ids(x.trigger))
    ).join(", "),
  }
}
export function setModel(f: Fields, m: Item): Fields {
  const next = {
    ...f,
    modelId: m.id,
    model: m.fields.model || m.name,
    modelVersion: m.fields.version || "",
    capabilities: m.fields.capabilities || "",
    maxInputs: m.fields.maxInputs || "",
  }
  return next
}
export function runtime(f: Fields, m?: Item): Fields {
  const a = m?.fields
  return {
    ...f,
    runtimeId: m?.id || "",
    runtimeName: m?.name || "",
    provider: a?.provider || f.provider,
    workflow: a?.workflow || "",
    modelRoot: a?.modelRoot || "",
    adapterRoot: a?.adapterRoot || "",
    outputRoot: a?.outputRoot || "",
  }
}
export function hydrate(f: Fields, items: Item[]) {
  let out = { ...f }
  const model = assets(items, "基础模型").filter(
    (x) => x.fields.model === f.model
  )
  if (!out.modelId && model.length === 1) out = setModel(out, model[0])
  const env = assets(items, "运行环境").filter(
    (x) => x.fields.provider === f.provider
  )
  if (!out.runtimeId && env.length === 1) out = runtime(out, env[0])
  if (!f.stack && f.lora) {
    const candidates = assets(items, "LoRA").filter(
      (x) => matchLayer(f, x) && x.fields.modelId === out.modelId
    )
    if (candidates.length === 1)
      out = stack(out, [layer(candidates[0], f.weight)])
  }
  return out
}
export const asPreset = (i: Item, items: Item[] = []): Item => ({
  ...blank("preset"),
  name: i.name + " · 副本",
  fields: hydrate(pickParams(i.fields), items),
  note: i.kind === "preset" ? i.note : "",
})
export function presetFor(i: Item, items: Item[]) {
  let f = blank("preset").fields
  const model =
    i.fields.type === "基础模型"
      ? i
      : items.find((x) => x.id === i.fields.modelId)
  if (model) f = setModel({ ...f, ...pickParams(model.fields) }, model)
  const env = assets(items, "运行环境").find(
    (x) => x.fields.provider === f.provider
  )
  if (env) f = runtime(f, env)
  if (i.fields.type === "LoRA") f = stack(f, [layer(i)])
  return { ...blank("preset"), name: i.name + " · 预设", fields: f }
}
export function matchLayer(f: Fields, i: Item) {
  return layers(f).some((v) =>
    v.id
      ? v.id === i.id
      : !!v.file &&
        v.file === i.fields.file &&
        (!v.checkpoint || v.checkpoint === i.fields.checkpoint)
  )
}
export function matches(f: Fields, i: Item) {
  if (i.kind === "preset") return f.preset === i.id
  if (i.fields.type === "LoRA") return matchLayer(f, i)
  if (i.fields.type === "运行环境")
    return f.runtimeId ? f.runtimeId === i.id : f.provider === i.fields.provider
  return f.modelId ? f.modelId === i.id : f.model === i.fields.model
}
export function issues(f: Fields, photos?: Photo[], items?: Item[]) {
  const errors: string[] = [],
    warnings: string[] = []
  const live = layers(f).filter((x) => !x.off)
  const triggers = live.flatMap((x) => (x.noTrigger ? [] : ids(x.trigger)))
  if (unique(triggers).length !== triggers.length)
    warnings.push("重复触发词将合并")
  if (
    f.stack &&
    (!Array.isArray(decode(f.stack, null)) ||
      !layers(f).every((x) => typeof x.file === "string"))
  )
    errors.push("扩展模型配置格式无效")
  const cap = decode<Fields>(f.capabilities, {})
  const add = (key: string) => {
    if (cap[key] === "不支持") errors.push("不支持" + key)
    else if (cap[key] !== "支持") warnings.push(key + "能力待确认")
  }
  if (live.length) add("LoRA")
  if (live.length > 1) add("多 LoRA")
  if (f.mode) add(f.mode)
  if (f.seedMode === "固定" && !f.seed) errors.push("固定模式需要 Seed")
  if (f.seed) add("Seed")
  if (f.negative) add("负面提示词")
  if (["GPT", "Gemini"].includes(f.provider) && live.length)
    errors.push("当前执行方式无法直接加载 LoRA")
  if (unique(live.map((x) => x.file || x.id)).length !== live.length)
    errors.push("请移除重复或空的扩展模型")
  for (const x of live) {
    if (!x.weight?.trim() || !Number.isFinite(Number(x.weight)))
      errors.push("请填写有效权重")
    if (f.modelId && x.modelId && x.modelId !== f.modelId)
      errors.push("LoRA 与基础模型不兼容")
    if (!x.file) errors.push("缺少权重文件名")
    if (x.phase) add("分阶段")
  }
  if (items) {
    const registered = items.find((i) => i.id === f.modelId)
    if (registered && registered.fields.model !== f.model)
      warnings.push("当前模型版本信息已变化，沿用快照")
    for (const x of live) {
      const asset = items.find((i) => i.id === x.id)
      if (asset && x.hash && asset.fields.hash !== x.hash)
        warnings.push("权重校验信息已变化，请确认版本")
    }
    for (const id of [f.modelId, f.runtimeId, ...live.map((x) => x.id)].filter(
      Boolean
    ))
      if (!items.some((i) => i.id === id && !i.shelf))
        warnings.push("关联资产已归档或缺失")
    const env = items.find((i) => i.id === f.runtimeId)
    if (env && env.fields.provider !== f.provider)
      errors.push("运行环境与执行方式不匹配")
    if (env?.fields.models && !ids(env.fields.models).includes(f.modelId))
      errors.push("运行环境未配置此模型")
  }
  if (f.maxInputs && !/^[1-9]\d*$/.test(f.maxInputs))
    errors.push("输入上限应为正整数")
  if (f.steps && !/^[1-9]\d*$/.test(f.steps)) errors.push("推理步数应为正整数")
  if (f.cfg && !Number.isFinite(+f.cfg)) errors.push("CFG 应为数字")
  if (f.seed && !/^\d+$/.test(f.seed)) errors.push("Seed 应为非负整数")
  if (photos) {
    const ps = photos.filter((p) => !p.disabled)
    if (ps.length > 1) add("多图输入")
    if (f.maxInputs && ps.length > Number(f.maxInputs))
      errors.push("最多输入 " + f.maxInputs + " 张图片")
    const policy = decode<Record<string, Fields>>(f.policy, {})
    for (const role of ["原图", ...roles]) {
      const rule = policy[role],
        count = ps.filter((p) => p.role === role).length
      if (rule?.use === "必需" && !count) errors.push("需要" + role + "参考")
      if (count && rule?.use === "禁用")
        errors.push("当前预设禁用" + role + "参考")
      if (rule?.limit && count > +rule.limit) errors.push(role + "参考过多")
    }
    if (ps.some((p) => p.role === "服装" && !p.crop))
      warnings.push("整图服装参考可能带入其他人物，建议检查裁剪")
    if (ps.some((p) => p.strength) && cap["参考强度"] !== "支持")
      warnings.push("强度仅作为执行建议")
    if (ps.some((p) => p.role === "风格") && live.length)
      warnings.push("请检查风格图与 LoRA 是否一致")
  }
  return { errors: unique(errors), warnings: unique(warnings) }
}
export function policyPhotos(f: Fields, photos: Photo[]) {
  const rules = decode<Record<string, Fields>>(f.policy, {})
  return photos.map((p) => {
    const rule = rules[p.role]
    return rule
      ? {
          ...p,
          strength: p.strength || rule.strength || "",
          phase: p.phase || rule.phase || "",
        }
      : p
  })
}
export function normalizePlatform(f: Fields) {
  if (["GPT", "Gemini"].includes(f.provider)) {
    f.session = f.session || crypto.randomUUID()
    f.round = f.round || "1"
    f.channel = "网页"
    f.tool = f.provider + " 网页"
    for (const k of [
      "seed",
      "seeds",
      "seedMode",
      "steps",
      "cfg",
      "precision",
      "sampler",
      "scheduler",
      "quantization",
      "denoise",
      "baseSeed",
      "walkSeed",
      "sampleIndex",
      "modelPath",
      "checkpoint",
      "adapter",
      "adapterHash",
      "weight",
      "trigger",
    ])
      delete f[k]
  } else {
    f.channel = f.channel && f.channel !== "网页" ? f.channel : "手动交接"
    delete f.session
    delete f.round
    delete f.conversation
  }
}
export function finish(i: Item): Item {
  if (i.kind !== "run" || i.rev) return i
  let f = { ...i.fields }
  if (!i.shelf) normalizePlatform(f)
  if (f.stack) f = stack(f, layers(f))
  if (
    f.presetNegative &&
    f.negative !== f.presetNegative &&
    !f.negative?.startsWith(f.presetNegative + ", ")
  )
    f.negative = unique([f.presetNegative, f.negative]).join(", ")
  if (
    f.provider === "Colab" &&
    !f.seed &&
    decode<Fields>(f.capabilities, {}).Seed !== "不支持"
  )
    f.seed = String(crypto.getRandomValues(new Uint32Array(1))[0])
  if (f.seed && /^\d+$/.test(f.seed) && f.seedMode === "连续")
    f.seeds = Array.from({ length: Math.min(99, +f.count || 1) }, (_, i) =>
      String(BigInt(f.seed) + BigInt(i))
    ).join(",")
  f.resolved = renderPrompt(f)
  return {
    ...i,
    fields: f,
    photos: policyPhotos(
      f,
      i.photos.filter((p) => !p.disabled)
    ),
  }
}
export function webPrompt(item: Item) {
  const f = item.fields
  const text = (f.resolved || f.prompt || "").replace(
    /(^|[,，\n])\s*zw_[a-z0-9_]+_style\s*[,，]?\s*/gi,
    "$1 "
  )
  return [
    text.trim(),
    f.size && "画幅 " + f.size,
    f.count && "生成 " + f.count + " 张",
    inputGuide(item.photos),
    f.negative && "避免 " + f.negative,
  ]
    .filter(Boolean)
    .join("\n\n")
}
export type ExecutionRequest = {
  prompt: string
  version: 1
  taskId: string
  provider: string
  runtimeId: string
  workflow: string
  parameters: Fields
  adapters: Fields[]
  inputs: Photo[]
}
export function execution(i: Item): ExecutionRequest {
  return {
    version: 1,
    taskId: i.id,
    prompt: ["GPT", "Gemini"].includes(i.fields.provider)
      ? webPrompt(i)
      : i.fields.resolved || renderPrompt(i.fields),
    provider: i.fields.provider,
    runtimeId: i.fields.runtimeId || "",
    workflow: i.fields.workflow || "",
    parameters: i.fields,
    adapters: layers(i.fields).filter((x) => !x.off),
    inputs: i.photos,
  }
}
