import { load, dump, JSON_SCHEMA } from "js-yaml"
import { blank, type Item, type Fields, type Photo } from "./model"

export const tabs = [
  "训练项目",
  "训练数据集",
  "训练配置",
  "训练实验",
  "训练评估",
  "训练产物",
]
export const platforms = [
  "本地",
  "Colab",
  "AMD 开放平台",
  "魔搭 ModelScope",
  "远程服务器",
  "第三方网页",
  "自定义",
]
export const types = ["项目", "数据集", "配置", "任务", "评估"]
export const states = [
  "草稿",
  "已导出",
  "运行中",
  "待回收",
  "部分回收",
  "已回收",
  "已评估",
  "失败",
  "取消",
]
export const splits = ["训练", "验证", "排除"]
export const make = (type: string, name = "", fields: Fields = {}): Item => ({
  ...blank("training"),
  id: crypto.randomUUID(),
  shelf: "training",
  name,
  fields: { ...fields, type },
})
export const unique = (a: string[]) => [...new Set(a.filter(Boolean))]
export const ids = (s = "") => unique(s.split(","))
export const split = (p: Photo) => p.split || "训练"
export const dataPhotos = (d: Item) =>
  d.photos.filter((p) => split(p) === "训练")
export const isVersion = (i: Item) => !!i.fields.version
export const trainList = (a: Item[], t: string) =>
  a.filter((i) => i.kind === "training" && i.fields.type === t)
export const versionName = (i: Item) =>
  i.name + (isVersion(i) ? " · v" + i.fields.version : "")
export const jobSets = (job: Item, a: Item[]) =>
  ids(job.fields.sets)
    .map((id) => a.find((i) => i.id === id))
    .filter((i): i is Item => !!i)
export function quality(photos: Photo[], trigger = "") {
  const train = new Set(
    photos.filter((p) => split(p) === "训练").map((p) => p.src)
  )
  const seen = new Set<string>()
  return photos.map((p) => {
    const key = p.src + "#" + (p.crop || "")
    const duplicate = seen.has(key)
    if (split(p) !== "排除") seen.add(key)
    const count = trigger && p.caption ? p.caption.split(trigger).length - 1 : 0
    return split(p) === "排除"
      ? []
      : [
          duplicate ? "重复素材" : "",
          p.resize && (!/^\d+$/.test(p.resize) || Number(p.resize) < 1)
            ? "长边上限无效"
            : "",
          split(p) === "验证" && train.has(p.src) ? "训练验证重叠" : "",
          !p.caption?.trim() ? "缺少标注" : "",
          trigger && !count ? "缺触发词" : count > 1 ? "触发词重复" : "",
          !/^[1-9]\d?$/.test(p.repeat || "1") ? "重复次数无效" : "",
          /{{.+?}}/.test(p.caption || "") ? "变量未填" : "",
        ].filter(Boolean)
  })
}
type Block = Record<string, unknown>
const map = (v: unknown): Block =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Block) : {}
export function yaml(text: string) {
  if (!text || text.length > 150000 || /(?:^|\s)[&*][\w-]+/m.test(text))
    throw Error("请使用完整 YAML，暂不支持锚点与别名")
  const doc = map(load(text, { schema: JSON_SCHEMA })),
    config = map(doc.config)
  const proc = map(Array.isArray(config.process) ? config.process[0] : null)
  if (!Object.keys(doc).length) throw Error("配置需要 YAML 对象")
  return {
    doc,
    config,
    proc,
    model: map(proc.model),
    train: map(proc.train),
    sample: map(proc.sample),
    network: map(proc.network),
    save: map(proc.save),
  }
}
export const stringify = (doc: unknown) => dump(doc, { lineWidth: -1 })
export function checkConfig(f: Fields) {
  try {
    const v = yaml(f.yaml)
    if (f.framework === "AI Toolkit") {
      if (
        !v.model.name_or_path ||
        !Array.isArray(v.proc.datasets) ||
        !v.proc.datasets.length
      )
        return "请检查底模路径和数据集配置"
      for (const value of [
        v.train.steps,
        v.train.batch_size,
        v.network.linear,
        v.network.linear_alpha,
        v.save.save_every,
        v.sample.sample_every,
      ]) {
        if (
          value != null &&
          (!Number.isSafeInteger(Number(value)) || Number(value) < 1)
        )
          return "步数、间隔、批量和 LoRA 参数必须为正整数"
      }
      if (!v.train.steps || !(Number(v.train.lr) > 0))
        return "请检查训练步数和学习率"
    }
    return ""
  } catch (e) {
    return e instanceof Error ? e.message : "配置解析失败"
  }
}
export function checkTraining(i: Item, all: Item[]) {
  const f = i.fields,
    find = (key: string, type: string) =>
      all.find((x) => x.id === key && x.fields.type === type)
  if (!types.includes(f.type)) return "未知训练类型"
  if (
    f.version &&
    (!["配置", "数据集"].includes(f.type) ||
      !f.parent ||
      !/^\d+$/.test(f.version))
  )
    return "无效快照"
  if (f.type === "数据集") {
    if (i.photos.some((p) => !splits.includes(split(p)))) return "无效素材分组"
    if (f.version) {
      if (!dataPhotos(i).length) return "至少需要一张训练图"
      const issue = quality(i.photos, f.trigger)
        .flat()
        .find((x) => !["缺少标注", "缺触发词"].includes(x))
      if (issue) return issue
    }
  }
  if (f.type === "配置" && f.version)
    return !f.modelId || !f.framework ? "请选择底模和训练框架" : checkConfig(f)
  if (f.type === "任务") {
    if (
      !find(f.project, "项目") ||
      !find(f.config, "配置")?.fields.version ||
      !f.platform ||
      !states.includes(f.state)
    )
      return "请检查实验项目、配置版本及平台"
    const sets = jobSets(i, all)
    if (
      !sets.length ||
      sets.length !== ids(f.sets).length ||
      sets.some(
        (x) =>
          x.fields.type !== "数据集" ||
          !isVersion(x) ||
          !/^[1-9]\d?$/.test(f["repeat." + x.id] || "1")
      )
    )
      return "请选择有效的数据集版本，重复次数为 1–99"
    if (
      quality(sets.flatMap((d) => d.photos))
        .flat()
        .some((v) => ["重复素材", "训练验证重叠"].includes(v))
    )
      return "不同数据集存在重复素材或验证泄漏"
    if (
      i.photos.some((p) =>
        sets.some((d) => dataPhotos(d).some((x) => x.src === p.src))
      )
    )
      return "验证图片同时出现在训练集，请移除重叠原图"
    const config = find(f.config, "配置")!
    if (config.fields.modelId !== f.modelId) return "实验底模与配置不一致"
    if (f.mode === "断点续训" && !f.resume?.trim())
      return "请填写完整训练状态目录"
    if (f.mode === "权重起训" && (!f.initial || !f.initialPath?.trim()))
      return "请选择起训权重并填写平台路径"
  }
  if (f.type === "评估" && !find(f.job, "任务")) return "请选择训练实验"
  return ""
}
export function prepare(job: Item, all: Item[]) {
  const f = job.fields,
    config = all.find((i) => i.id === f.config)!,
    sets = jobSets(job, all)
  const v = yaml(config.fields.yaml)
  const groups = sets.flatMap((d) =>
    unique(dataPhotos(d).map((p) => p.repeat || "1")).map((repeat) => ({
      folder: "dataset/" + d.id + "-" + repeat,
      version: d.id,
      name: versionName(d),
      repeat: Number(repeat) * Number(f["repeat." + d.id] || 1),
      photos: dataPhotos(d).filter((p) => (p.repeat || "1") === repeat),
    }))
  )
  if (config.fields.framework === "AI Toolkit") {
    const originals = v.proc.datasets as Block[]
    v.proc.datasets = groups.map((g) => ({
      ...(originals[sets.findIndex((d) => d.id === g.version)] || originals[0]),
      folder_path: g.folder,
      num_repeats: g.repeat,
      caption_ext: "txt",
    }))
    v.proc.training_folder = f.output || "outputs"
    if (!v.proc.sample && (f.seed || f.prompts?.trim()))
      v.proc.sample = v.sample
    if (f.prompts?.trim())
      v.sample.prompts = f.prompts
        .trim()
        .split("\n")
        .filter((p) => p.trim())
    if (f.seed) v.sample.seed = Number(f.seed)
    if (f.device) v.proc.device = f.device
    if (f.modelPath) v.model.name_or_path = f.modelPath
    if (f.mode === "权重起训" && f.initialPath) {
      v.proc.network = v.network
      v.network.pretrained_lora_path = f.initialPath
    }
    if (f.mode === "断点续训") v.proc.training_folder = f.resume
    const actual = yaml(stringify(v.doc))
    if (
      (f.mode === "权重起训" &&
        actual.network.pretrained_lora_path !== f.initialPath) ||
      (f.mode === "断点续训" && actual.proc.training_folder !== f.resume) ||
      (f.modelPath && actual.model.name_or_path !== f.modelPath) ||
      JSON.stringify(actual.proc.datasets) !== JSON.stringify(v.proc.datasets)
    )
      throw Error("导出配置与实验设置不一致，请核对配置版本")
  }
  return {
    version: 1 as const,
    taskId: job.id,
    name: job.name,
    parameters: Object.fromEntries(
      Object.entries(f).filter(
        ([k]) =>
          ![
            "log",
            "history",
            "externalId",
            "progress",
            "elapsed",
            "reason",
            "weights",
            "samples",
            "state",
            "archived",
          ].includes(k)
      )
    ),
    platform: f.platform,
    framework: config.fields.framework,
    config:
      config.fields.framework === "AI Toolkit"
        ? stringify(v.doc)
        : config.fields.yaml,
    original: config.fields.yaml,
    groups,
    validation: [
      ...sets.flatMap((d) => d.photos.filter((p) => split(p) === "验证")),
      ...job.photos,
    ],
  }
}
export type TrainingRequest = ReturnType<typeof prepare>
