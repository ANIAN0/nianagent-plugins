export const labels = {
  project: "创作项目",
  training: "模型训练",
  character: "角色",
  prompt: "提示词",
  reference: "参考素材",
  preset: "模型与预设",
  asset: "模型资产",
  recipe: "生成方案",
  run: "生成记录",
}
export type Kind = keyof typeof labels
export type Photo = {
  mediaType?: string
  tags?: string
  caption?: string
  repeat?: string
  split?: string
  mirror?: string
  resize?: string
  person?: string
  src: string
  role: string
  detail: string
  origin: string
  angle?: string
  age?: string
  look?: string
  use?: string
  rank?: string
  rating?: string
  favorite?: string
  removed?: string
  preferred?: string
  memo?: string
  expression?: string
  hair?: string
  makeup?: string
  pose?: string
  dataSet?: string
  group?: string
  variable?: string
  strength?: string
  required?: string
  disabled?: string
  promptOwner?: string
  crop?: string
  region?: string
  keep?: string
  ignore?: string
  phase?: string
  setId?: string
  fitModel?: string
  sourceUrl?: string
}
export function pendingLabel(item: Item) {
  return item.fields.stage?.includes("缺原片") ? "历史缺图" : "待回填"
}
export function caption(p: Photo) {
  return [
    p.role,
    p.tags,
    p.angle,
    p.age,
    p.look,
    p.expression,
    p.hair,
    p.makeup,
    p.pose,
    p.region,
    p.keep,
    p.ignore,
    p.memo,
    p.dataSet,
    p.detail,
  ]
    .filter(Boolean)
    .join(" · ")
}
export type Fields = Record<string, string>
export type Item = {
  id: string
  kind: Kind
  rev: number
  name: string
  fields: Fields
  photos: Photo[]
  outputs: Photo[]
  shelf?: "archive" | "training" | "trash" | ""
  previousShelf?: Item["shelf"]
  versions?: Fields[]
  meta?: Fields
  updated: number
  note: string
}
// An explicit empty string means the user cleared every tag.
export function photoTags(p: Photo) {
  const role = p.role === "角色卡" ? "脸部设定" : p.role
  const names =
    p.tags ??
    [
      photoSections.includes(role) ? "" : role,
      p.angle,
      p.age,
      p.look,
      p.expression,
      p.hair,
      p.makeup,
      p.pose,
    ].join(",")
  return Array.from(
    new Set(
      names
        .split(/[,，]/)
        .map((name) => name.trim())
        .filter(Boolean)
    )
  )
}
export const settingTags = ["脸部设定", "全身设定", "服装设定", "妆造设定"]
export const photoSections = ["原图", "设定图"]
// Retain historical roles for matching saved creation inputs only.
export const subjects = [
  ...photoSections,
  ...settingTags,
  "其他设定",
  "角色卡",
  "证件照",
  "半身照",
  "全身照",
  "造型",
  "年龄设定",
  "表情",
  "发型",
]
export const roles = [
  "姿势",
  "背景",
  "风格",
  "服装",
  "妆容",
  "发型",
  "光影",
  "构图",
  "色彩",
  "道具",
  "表情",
  "视角",
  "身体特征",
  "整体画面",
  "其他",
]
export const providers = [
  "Colab",
  "本地",
  "AMD 开放平台",
  "魔搭 ModelScope",
  "GPT",
  "Gemini",
  "手动",
]
export const defaults: Fields = {
  provider: "Colab",
  model: "Qwen/Qwen-Image-2.1",
  size: "896×1152",
  steps: "28",
  cfg: "4",
  count: "1",
  precision: "BF16",
}
export const presets: Item[] = ["棚拍", "外景", "GPT", "Gemini"].map(
  (name, i): Item => ({
    id: "default-" + i,
    kind: "preset",
    rev: 0,
    name: i < 2 ? "工作室 · " + name : name + " Image",
    photos: [],
    outputs: [],
    updated: 0,
    note: "",
    fields:
      i < 2
        ? {
            ...defaults,
            lora: (i ? "outdoor" : "studio") + "_qwen21",
            weight: "0.65",
            trigger: i ? "zw_outdoor_style" : "zw_studio_style",
          }
        : { provider: name, model: name + " Image", size: "3:4", count: "1" },
  })
)
export function blank(kind: Kind): Item {
  return {
    id: "",
    kind,
    rev: 0,
    name: "",
    photos: [],
    outputs: [],
    updated: 0,
    note: "",
    fields: kind === "preset" || kind === "recipe" ? { ...defaults } : {},
  }
}
export function url(src: string) {
  return src.startsWith("blob:")
    ? src
    : "/api/images?asset=" + encodeURIComponent(src)
}
export function withCharacterParams(fields: Fields, character?: Item): Fields {
  return {
    ...fields,
    characterParams:
      character?.fields["params." + fields.preset] ||
      character?.fields["params." + fields.provider] ||
      "",
  }
}
export function validate(item: Item) {
  if (!item.name?.trim()) return "请填写名称"
  if (
    (item.kind === "run" || item.kind === "recipe") &&
    item.fields.requiredRefs
      ?.split(",")
      .some(
        (src) => src && !item.photos.some((v) => !v.disabled && v.src === src)
      )
  )
    return "缺少必需参考图，请重新选择提示词或补齐图片"
  if (item.kind === "asset") {
    if (item.fields.type === "基础模型" && !item.fields.model?.trim())
      return "请填写模型标识"
    if (
      item.fields.type === "LoRA" &&
      (!item.fields.file || !item.fields.modelId || !item.fields.series)
    )
      return "请填写系列、基础模型和文件名"
    if (
      item.fields.type === "运行环境" &&
      !providers.includes(item.fields.provider)
    )
      return "请选择执行方式"
  }
  if (item.kind === "reference" && !item.photos.length) return "请添加参考图片"
  if (
    (item.kind === "run" || (item.kind === "prompt" && !item.photos.length)) &&
    !item.fields.prompt?.trim()
  )
    return "请填写提示词"
  if (["preset", "recipe", "run"].includes(item.kind)) {
    if (!item.fields.model?.trim() || !providers.includes(item.fields.provider))
      return "请填写模型与执行方式"
    if (!/^[1-9]\d?$/.test(item.fields.count)) return "生成数量应为 1 到 99"
  }
  return ""
}
export const partsOrder = ["模型前缀", "触发词", "角色", "提示词", "补充要求"]
export function renderPrompt(f: Fields) {
  const off = (f.inactiveParts || "").split("|")
  const prompt =
    f.prompt?.replace(
      /{{\s*([^{}]+?)\s*}}/g,
      (raw, key) =>
        (key === "角色" ? f.identity || f.characterName : f["var." + key]) ||
        (f["optional." + key] ? "" : raw)
    ) || ""
  const used = new Set(
    (off.includes("提示词") ? "" : prompt).split(/[,，\n]/).map((v) => v.trim())
  )
  const parts: Fields = {
    模型前缀: f.prefix,
    触发词: Array.from(
      new Set(
        (f.trigger || "")
          .split(/[,，]/)
          .map((v) => v.trim())
          .filter((v) => v && !used.has(v))
      )
    ).join(", "),
    角色: /{{\s*角色\s*}}/.test(f.prompt) ? "" : f.identity,
    提示词: prompt,
    补充要求: [
      f.suffix,
      f.consistency,
      f.cast,
      f.direction,
      f.preserve && "保留 " + f.preserve,
      f.modify && "修改 " + f.modify,
    ]
      .filter(Boolean)
      .join("\n"),
  }
  return (f.promptOrder ? f.promptOrder.split("|") : partsOrder)
    .filter((k) => !off.includes(k))
    .map((k) => parts[k])
    .filter(Boolean)
    .join("\n")
}
export function available(p: Photo) {
  return !p.removed && !p.use?.includes("排除")
}
export function defaultsFor(c: Item, preset = "") {
  const key = preset && c.fields["refs." + preset]
  const list = key?.split(",")
  return c.photos
    .filter(
      (p) =>
        available(p) &&
        (key
          ? list.includes(p.src)
          : p.use?.includes("身份") || p.use?.includes("体型"))
    )
    .sort((a, b) => Number(a.rank || 99) - Number(b.rank || 99))
}
export function relatedTo(i: Item, c: Item) {
  return (
    i.fields.character === c.id ||
    !!c.fields.merged?.split(",").includes(i.fields.character)
  )
}

export function characterSettings(f: Fields, c?: Item): Fields {
  const prev = f.characterNegative || ""
  const base =
    prev && f.negative?.endsWith(prev)
      ? f.negative.slice(0, -prev.length).replace(/, $/, "")
      : f.negative
  const negative = c?.fields["negative." + f.preset] || c?.fields.negative || ""
  return withCharacterParams(
    {
      ...f,
      identity: c?.fields["identity." + f.preset] || c?.fields.identity || "",
      negative: [base, negative].filter(Boolean).join(", "),
      characterNegative: negative,
    },
    c
  )
}

export const variableNames = (s = "") =>
  Array.from(
    new Set(Array.from(s.matchAll(/{{\s*([^{}]+?)\s*}}/g), (v) => v[1]))
  )
export function versionFields(f: Fields) {
  return Object.fromEntries(
    Object.keys(f)
      .sort()
      .filter(
        (k) =>
          ["prompt", "negative", "translation", "parts", "refGroup"].includes(
            k
          ) || /^(adapt|var|optional|options|type)\./.test(k)
      )
      .map((k) => [k, f[k]])
  )
}
export function promptVersion(i: Item) {
  return i.versions?.length || 1
}
export function promptSnapshot(i: Item) {
  return {
    ...versionFields(i.fields),
    _photos: JSON.stringify(i.photos.filter((p) => p.group || p.required)),
  }
}
export function recordVersion(item: Item, old?: Item) {
  const previous =
    !old && item.versions?.length
      ? item.versions
      : old?.versions?.length
        ? old.versions
        : old
          ? [
              {
                ...promptSnapshot(old),
                reason: "原始版本",
                date: String(old.updated),
              },
            ]
          : []
  const now = promptSnapshot(item)
  item.versions =
    (old && JSON.stringify(now) === JSON.stringify(promptSnapshot(old))) ||
    (!old &&
      previous.length &&
      JSON.stringify(now) ===
        JSON.stringify({
          ...versionFields(previous[previous.length - 1]),
          _photos: previous[previous.length - 1]._photos || "[]",
        }))
      ? previous
      : [
          ...previous,
          {
            ...now,
            reason: item.fields.reason || (!old ? "原始版本" : "更新内容"),
            date: String(Date.now()),
          },
        ]
  delete item.fields.reason
}
export function matchesPrompt(i: Item, p: Item) {
  return (
    i.fields.promptId === p.id ||
    !!p.fields.merged?.split(",").includes(i.fields.promptId)
  )
}
export const promptRefs = (i: Item, group = i.fields.refGroup) =>
  i.photos.filter((p) => p.group && p.group === group && !p.disabled)
export function referenceVariables(source: Fields, photos: Photo[]) {
  const f = { ...source }
  for (const k of Object.keys(f)) {
    if (!k.startsWith("filled.")) continue
    const variable = k.slice(7)
    if (f[variable] === f[k]) delete f[variable]
    delete f[k]
  }
  for (const p of photos) {
    if (p.disabled || p.removed) continue
    const k = "var." + (p.variable || p.role)
    const value = p.memo || (p.variable ? p.detail : "")
    if (value && !f[k]) {
      f[k] = value
      f["filled." + k] = value
    }
  }
  return f
}
export function applyPrompt(d: Item, p: Item): Item {
  const f = { ...d.fields },
    s = p.fields
  for (const k of Object.keys(f))
    if (/^(var|optional|options|type|filled)\./.test(k)) delete f[k]
  const key = "adapt." + f.model
  const parts = readParts(s)
  const pos = [
    s[key] || s.prompt,
    ...parts.filter((a) => !a.off && !a.negative).map((a) => a.text),
  ]
    .filter(Boolean)
    .join("\n")
  const neg = [
    s[key + ".negative"] ?? s.negative,
    ...parts.filter((a) => !a.off && a.negative).map((a) => a.text),
    f.characterNegative,
  ]
    .filter(Boolean)
    .join(", ")
  for (const [k, v] of Object.entries(s))
    if (/^(var|optional|options|type)\./.test(k)) f[k] = v
  const photos = d.photos.filter((v) => !v.promptOwner)
  for (const r of promptRefs(p)) {
    const existing = photos.findIndex(
      (v) =>
        v.src === r.src &&
        v.role === r.role &&
        (v.crop || "") === (r.crop || "")
    )
    if (existing < 0) photos.push({ ...r, promptOwner: p.id })
    else if (r.required)
      photos[existing] = {
        ...photos[existing],
        disabled: "",
        required: "1",
        promptOwner: p.id,
      }
  }
  return {
    ...d,
    photos,
    fields: {
      ...referenceVariables(f, photos),
      blocks: "",
      promptId: p.id,
      promptName: p.name,
      promptRev: String(promptVersion(p)),
      prompt: pos,
      negative: neg,
      promptGroup: s.refGroup || "",
      requiredRefs: promptRefs(p)
        .filter((v) => v.required)
        .map((v) => v.src)
        .join(","),
      adaptation: s[key] ? f.model : "通用原版",
      promptBase: pos,
      negativeBase: neg,
    },
  }
}
export function readParts(f: Fields): Fields[] {
  try {
    const a = JSON.parse(f.parts || "[]")
    return Array.isArray(a)
      ? a.filter(
          (p) => p && typeof p.text === "string" && typeof p.name === "string"
        )
      : []
  } catch {
    return []
  }
}

export const collections = ["active", "archive", "training", "trash"] as const
export type Collection = (typeof collections)[number]
export function collectionFor(page: string): Collection {
  return page === "archive" || page === "training" || page === "trash"
    ? page
    : "active"
}
export function inCollection(items: Item[], collection: Collection) {
  return items.filter((item) => (item.shelf || "active") === collection)
}
