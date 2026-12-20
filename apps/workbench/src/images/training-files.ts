import { progress } from "./progress"
import { materialInfo, verifyArtifacts, experimentSummary } from "./materials"
import { archive } from "./archive"
import { strToU8, unzip } from "fflate"
import { url, blank, type Item, type Photo } from "./model"
import { operation } from "./client"
import { cropFile } from "./reference-model"
import { ids, yaml, type TrainingRequest } from "./training"
export function saveFile(name: string, file: Blob) {
  const a = document.createElement("a")
  a.href = URL.createObjectURL(file)
  a.download = name.replace(/[\\/:*?"<>|]/g, "_")
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
}
const hash = async (b: Uint8Array) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(b))),
    (x) => x.toString(16).padStart(2, "0")
  ).join("")
async function transform(photo: Photo) {
  const res = await fetch(url(photo.src))
  if (!res.ok) throw Error("无法读取 " + photo.detail)
  let b = await res.blob()
  if (photo.crop) b = await cropFile(b, photo.crop)
  if (!photo.mirror && !photo.resize) return b
  const bitmap = await createImageBitmap(b)
  const canvas = document.createElement("canvas"),
    scale = Math.min(
      1,
      (Number(photo.resize) || Infinity) / Math.max(bitmap.width, bitmap.height)
    )
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const ctx = canvas.getContext("2d")!
  if (photo.mirror) {
    ctx.translate(canvas.width, 0)
    ctx.scale(-1, 1)
  }
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (v) => (v ? resolve(v) : reject(Error("转换失败"))),
      "image/png"
    )
  )
}
const safePath = (name: string) =>
  !!name &&
  !name.includes("\\") &&
  !name.includes(":") &&
  !name.split("/").some((x) => !x || x === "." || x === "..")
export async function downloadTraining(
  job: Item,
  base?: File,
  bundle?: ReturnType<typeof archive>
) {
  return progress("打包训练材料", async (signal, step) => {
    const { request: r, rev } = await operation<{
      request: TrainingRequest
      rev: number
    }>("prepareTraining", { ids: [job.id] }, signal)
    if (rev !== job.rev) throw Error("实验版本已变化，请刷新")
    const target = bundle ?? archive(),
      prefix = bundle ? job.id + "/" : ""
    const files: Record<string, Uint8Array> = {},
      manifest: Record<string, string> = {},
      rows = []
    const old = base ? JSON.parse(await base.text()) : null
    if (
      base &&
      (!old ||
        old.taskId !== r.taskId ||
        old.kind !== "training" ||
        old.schema_version !== "1.1" ||
        old.configId !== r.parameters.config ||
        old.datasets !== r.parameters.sets ||
        !Number.isSafeInteger(old.revision) ||
        old.revision > rev ||
        !old.files ||
        Array.isArray(old.files) ||
        !old.files["task.json"] ||
        !old.files["config/train.yaml"] ||
        Object.entries(old.files).some(
          ([p, h]) =>
            !safePath(p) || typeof h !== "string" || !/^[a-f0-9]{64}$/.test(h)
        ) ||
        old.digest !== (await hash(strToU8(JSON.stringify(old.files)))))
    )
      throw Error("请选择同一实验上次导出的 manifest.json")
    for (const group of [
      ...r.groups,
      { folder: "validation", photos: r.validation, repeat: 1 },
    ]) {
      for (const [index, p] of group.photos.entries()) {
        step(
          rows.length +
            1 +
            " / " +
            (r.groups.reduce((n, g) => n + g.photos.length, 0) +
              r.validation.length)
        )
        const b = await transform(p),
          key = group.folder + "/" + String(index + 1).padStart(4, "0"),
          path = key + "." + b.type.split("/")[1]
        const bytes = new Uint8Array(await b.arrayBuffer())
        manifest[path] = await hash(bytes)
        if (old?.files[path] !== manifest[path])
          target.add(prefix + path, bytes)
        files[key + ".txt"] = strToU8(p.caption || "")
        rows.push({ ...p, path, iterations: group.repeat })
      }
    }
    const text = (v: unknown) => strToU8(JSON.stringify(v, null, 2))
    files["task.json"] = text({
      ...r,
      groups: r.groups.map((g) => ({ ...g, photos: undefined })),
      validation: undefined,
      items: rows,
    })
    files["config/train.yaml"] = strToU8(r.config)
    files["config/original.yaml"] = strToU8(r.original)
    files["validation/prompts.txt"] = strToU8(r.parameters.prompts || "")
    files["README.txt"] = strToU8(
      [
        "从解压根目录运行训练框架，使用 config/train.yaml。",
        "请确认模型、算力、依赖和输出目录。自定义框架需按 task.json 映射数据路径和采样次数。",
        "增量包覆盖到原实验目录，按 manifest.json 的 removed 删除旧条目。",
        "导入时选择权重、sample_step步数_编号.jpg 及 run_manifest.json。",
        r.parameters.environment,
        r.parameters.instructions,
      ]
        .filter(Boolean)
        .join("\n")
    )
    files["training.json"] = text(materialInfo(job))
    for (const [path, b] of Object.entries(files)) {
      manifest[path] = await hash(b)
      if (old?.files[path] === manifest[path]) delete files[path]
    }
    const added = Object.keys(manifest).filter((k) => !old?.files[k])
    const changed = Object.keys(manifest).filter(
      (k) => old?.files[k] && old.files[k] !== manifest[k]
    )
    const removed = Object.keys(old?.files || {}).filter((k) => !manifest[k])
    if (
      old &&
      !window.confirm(
        "增量包新增 " +
          added.length +
          " 项，修改 " +
          changed.length +
          " 项，移除 " +
          removed.length +
          " 项。继续？"
      )
    )
      throw Error("已取消")
    files["manifest.json"] = text({
      revision: rev,
      baseRevision: old?.revision,
      baseDigest: old?.digest,
      digest: await hash(strToU8(JSON.stringify(manifest))),
      added,
      changed,
      ...materialInfo(job),
      files: manifest,
      removed: Object.keys(old?.files || {}).filter((k) => !manifest[k]),
    })
    step("整理清单")
    for (const [key, value] of Object.entries(files))
      target.add(prefix + key, value)
    if (bundle) return 0
    signal.throwIfAborted()
    const result = target.finish()
    saveFile(job.name + (base ? "-增量" : "") + ".zip", result)
    return result.size
  })
}
export async function unpack(input: File[]) {
  return progress("读取导入材料", async (signal, step) => {
    const files: File[] = []
    let size = 0,
      count = 0
    for (const [index, f] of input.entries()) {
      step(index + 1 + " / " + input.length)
      if (!/\.zip$/i.test(f.name)) {
        files.push(f)
        continue
      }
      if (f.size > 384 * 1024 ** 2) throw Error("大包请先解压，直接选取目录")
      const buffer = new Uint8Array(await f.arrayBuffer())
      const names = new Set<string>()
      const entries = await new Promise<Record<string, Uint8Array>>(
        (resolve, reject) => {
          const stop = unzip(
            buffer,
            {
              filter: (e) => {
                if (e.name.endsWith("/")) return false
                if (!safePath(e.name) || names.has(e.name))
                  throw Error("文件路径无效或重复：" + e.name)
                names.add(e.name)
                if (
                  (size += e.originalSize) > 512 * 1024 ** 2 ||
                  ++count > 10000
                )
                  throw Error("解压内容过大，请拆分")
                return true
              },
            },
            (err, data) => (err ? reject(err) : resolve(data))
          )
          signal.addEventListener(
            "abort",
            () => {
              stop()
              reject(Error("已取消"))
            },
            { once: true }
          )
        }
      )
      for (const [path, b] of Object.entries(entries))
        files.push(
          new File([new Uint8Array(b)], "bundle-" + index + "/" + path)
        )
    }
    signal.throwIfAborted()
    return files
  })
}
const name = (f: File) => (f.webkitRelativePath || f.name).split("/").at(-1)!
export async function readDataset(files: File[]) {
  const list = await unpack(files),
    key = (f: File) =>
      (f.webkitRelativePath || f.name).replace(/\.[^.]+$/, "").toLowerCase()
  const txt = new Map(
    list.filter((i) => /\.txt$/i.test(i.name)).map((i) => [key(i), i])
  )
  const photos: Photo[] = []
  const pathOf = (i: File) => i.webkitRelativePath || i.name
  const tasks = list.filter((i) => name(i) === "task.json")
  if (tasks.length > 1) throw Error("含多个实验，请按实验目录分开导入")
  const manifest = tasks[0]
  const rows: Photo[] = []
  if (manifest) {
    const doc = JSON.parse(await manifest.text())
    const root = pathOf(manifest).slice(0, -"task.json".length)
    const at = (path: string) => {
      if (!safePath(path)) throw Error("无效清单路径")
      const found = list.filter((i) => pathOf(i) === root + path)
      if (found.length !== 1) throw Error("文件缺失或重复：" + path)
      return found[0]
    }
    const checks = list.some((i) => pathOf(i) === root + "manifest.json")
      ? JSON.parse(await at("manifest.json").text())
      : null
    const sums = checks?.files
    if (checks) {
      if (
        !sums ||
        checks.taskId !== doc.taskId ||
        checks.kind !== "training" ||
        checks.baseDigest ||
        !sums["task.json"] ||
        !sums["config/train.yaml"] ||
        (checks.digest &&
          checks.digest !== (await hash(strToU8(JSON.stringify(sums)))))
      )
        throw Error("请使用同一实验完整训练包")
      for (const [path, value] of Object.entries(sums)) {
        const file = at(path)
        if ((await hash(new Uint8Array(await file.arrayBuffer()))) !== value)
          throw Error(
            "文件校验失败：" +
              path +
              "。如需导入修改后的标注，请仅选择图片和 TXT"
          )
      }
    }
    if (Array.isArray(doc.items)) {
      for (const row of doc.items) {
        if (!row.path || !row.src) continue
        const stored = at(row.path)
        if (
          sums &&
          (!sums[row.path] || !sums[row.path.replace(/\.[^.]+$/, ".txt")])
        )
          throw Error("图片或标注未列入清单：" + row.path)
        const fileKey = key(stored)
        const caption = (await txt.get(fileKey)?.text()) ?? row.caption ?? ""
        rows.push({
          src: URL.createObjectURL(stored),
          detail: row.detail || name(stored),
          origin: "",
          role: row.role || "素材",
          caption,
          repeat: row.repeat || "1",
          split: row.path.startsWith("validation/") ? "验证" : "训练",
        })
        txt.delete(fileKey)
      }
      if (rows.length) return { photos: rows, unmatched: 0 }
    }
  }
  for (const f of list.filter((i) => /\.(jpg|png|jpeg|webp)$/i.test(i.name))) {
    const caption = (await txt.get(key(f))?.text())?.trim() || ""
    txt.delete(key(f))
    photos.push({
      src: URL.createObjectURL(f),
      detail: name(f),
      origin: "",
      role: "素材",
      caption,
    })
  }
  if (!photos.length) throw Error("未找到图片")
  return { photos, unmatched: txt.size }
}
export async function recover(
  job: Item,
  config: Item,
  all: Item[],
  input: File[],
  path: string
) {
  const f = job.fields,
    files = await unpack(input),
    v = yaml(config.fields.yaml)
  const weights = ids(f.weights),
    samples = ids(f.samples),
    changes: Item[] = [],
    warnings: string[] = []
  const tasks = files.filter((i) => name(i) === "task.json")
  if (tasks.length > 1) throw Error("请选择单次实验的结果")
  const manifest = tasks[0]
  if (manifest && JSON.parse(await manifest.text()).taskId !== job.id)
    throw Error("实验编号不一致")
  const reports = files.filter((x) =>
    ["run_manifest.json", "result.json"].includes(name(x))
  )
  if (reports.length > 1) throw Error("请选择单次实验的结果")
  const report = reports[0]
  const m = report ? JSON.parse(await report.text()) : undefined
  if (m) {
    const id = m.recordId || m.taskId
    if (id && id !== job.id) throw Error("结果清单不属于当前实验")
    if (
      (m.task_type && !/train/i.test(m.task_type)) ||
      (m.kind && m.kind !== "training")
    )
      throw Error("请选择训练清单")
    if (
      m.base_model &&
      v.model.name_or_path &&
      !String(m.base_model).includes(String(v.model.name_or_path)) &&
      !String(m.base_model).includes(f.modelPath || "未指定")
    )
      throw Error("清单底模与训练配置不一致")
    await verifyArtifacts(
      files,
      m,
      (report.webkitRelativePath || report.name).replace(/[^/]+$/, "")
    )
    warnings.push(
      (id ? "实验编号匹配" : "历史清单，请核对实验") +
        " · " +
        experimentSummary(m)
    )
    if (m.params?.steps && Number(m.params.steps) !== Number(v.train.steps))
      warnings.push("实际步数与配置不一致")
  } else warnings.push("无外部清单，请核对归属")

  const model = all.find((i) => i.id === f.modelId)
  if (!model) throw Error("底模已失效")
  const prompts = f.prompts?.split("\n").filter((p) => p.trim()) || []
  for (const file of files) {
    const fileName = name(file)
    if (
      m?.artifacts &&
      !m.artifacts.some(
        (a: { path: string }) =>
          (file.webkitRelativePath || file.name) ===
          (report.webkitRelativePath || report.name).replace(/[^/]+$/, "") +
            a.path
      )
    )
      continue
    if (/\.ya?ml$/i.test(fileName)) {
      const actual = yaml(await file.text())
      if (
        actual.model.name_or_path &&
        ![f.modelPath, v.model.name_or_path].includes(actual.model.name_or_path)
      )
        throw Error("回收配置的训练底模与当前实验不一致")
      if (actual.train.steps && actual.train.steps !== v.train.steps)
        warnings.push("回收配置与计划步数不同，请核实")
    }
    if (/\.safetensors$/i.test(fileName)) {
      if (file.size < 10) throw Error("权重文件过短：" + fileName)
      const n = Number(
        new DataView(await file.slice(0, 8).arrayBuffer()).getBigUint64(0, true)
      )
      if (!n || n > 16777216 || n + 8 > file.size)
        throw Error("权重头无效 " + fileName)
      const header = JSON.parse(await file.slice(8, n + 8).text())
      const meta = header.__metadata__ || {}
      const data = Object.entries(header)
        .filter(([k]) => k !== "__metadata__")
        .map(([, x]) => x as { data_offsets: number[] })
      let end = 0
      for (const t of data.sort(
        (a, b) => (a?.data_offsets?.[0] ?? 0) - (b?.data_offsets?.[0] ?? 0)
      )) {
        const pair = t?.data_offsets
        if (
          !Array.isArray(pair) ||
          pair.length !== 2 ||
          !pair.every(Number.isSafeInteger) ||
          pair[0] !== end ||
          pair[1] < pair[0] ||
          pair[1] > file.size - 8 - n
        )
          throw Error("权重数据范围无效：" + fileName)
        end = pair[1]
      }
      if (!data.length || end !== file.size - 8 - n)
        throw Error("权重文件不完整：" + fileName)
      const info = JSON.parse(meta.training_info || "{}")
      const step = String(
        info.step ??
          meta.ss_steps ??
          fileName.match(/_(\d+)\.safetensors/i)?.[1] ??
          ""
      )
      if (!step || !Number.isSafeInteger(+step) || Number(step) <= 0)
        throw Error("权重未记录步数，请使用文件名末尾 _步数.safetensors")
      if (file.size > 512 * 1024 ** 2)
        throw Error("超大权重请在模型与预设中按路径登记后关联")
      const digest = await hash(new Uint8Array(await file.arrayBuffer()))
      const found = [...all, ...changes].find(
        (i) => i.fields.type === "LoRA" && i.fields.hash === digest
      )
      if (found && found.fields.modelId !== f.modelId)
        throw Error("权重与任务底模不一致")
      const item = found || {
        ...blank("asset"),
        id: crypto.randomUUID(),
        name: job.name + " · " + Number(step) + " 步",
        fields: {
          type: "LoRA",
          file: fileName,
          series: job.name,
          checkpoint: String(+step),
          modelId: f.modelId,
          model: model.fields.model,
          trainModel: String(v.model.name_or_path || ""),
          hash: digest,
          epoch: String(info.epoch ?? ""),
          bytes: String(file.size),
          path: path ? path.replace(/[\\/]$/, "") + "/" + fileName : "",
          trigger: f.trigger || "",
          job: job.id,
        },
      }
      if (!found) changes.push(item)
      else if (!weights.includes(found.id))
        warnings.push("复用已登记权重 " + found.name)
      if (!weights.includes(item.id)) weights.push(item.id)
    }
    const sampleMatch = fileName.match(
      /(?:sample_)?step(\d+)_(\d+)\.(?:jpe?g|png|webp)$/i
    )
    if (sampleMatch) {
      const checkpoint = String(+sampleMatch[1]),
        sampleIndex = String(+sampleMatch[2]),
        prompt = prompts[+sampleIndex]
      if (!prompt) {
        warnings.push("无对应验证用词 " + fileName)
        continue
      }
      const digest = await hash(new Uint8Array(await file.arrayBuffer()))
      const old = all.find(
        (i) =>
          samples.includes(i.id) &&
          i.fields.checkpoint === checkpoint &&
          i.fields.sampleIndex === sampleIndex
      )
      if (old?.outputs[0]?.src) {
        const [previous] = await operation<{ hash: string }[]>("fingerprints", {
          ids: [old.outputs[0].src],
        })
        if (previous.hash === digest) continue
      }
      if (
        old ||
        changes.some(
          (i) =>
            i.kind === "run" &&
            i.fields.checkpoint === checkpoint &&
            i.fields.sampleIndex === sampleIndex
        )
      )
        throw Error("相同步数和样本已有其他预览，请新建实验")
      const sample: Item = {
        ...blank("run"),
        shelf: "training",
        id: crypto.randomUUID(),
        name: job.name + " · " + checkpoint + " 步 · " + sampleIndex,
        fields: {
          job: job.id,
          provider: "手动",
          model: String(v.model.name_or_path || model.name),
          modelId: f.modelId,
          count: "1",
          stage: "训练预览",
          prompt,
          checkpoint,
          sampleIndex,
          baseSeed: f.seed || "",
          negative: String(v.sample.neg || ""),
          steps: String(v.sample.sample_steps || ""),
          cfg: String(v.sample.guidance_scale || ""),
        },
        outputs: [
          {
            src: URL.createObjectURL(file),
            role: "训练预览",
            detail: fileName,
            origin: job.id,
          },
        ],
      }
      changes.push(sample)
      samples.push(sample.id)
    }
  }
  for (const asset of changes.filter((i) => i.kind === "asset")) {
    const runs = [...changes, ...all].filter((i) => samples.includes(i.id))
    asset.fields.training = runs
      .filter((i) => i.fields.checkpoint === asset.fields.checkpoint)
      .map((i) => i.id)
      .join(",")
    asset.fields.baselines = runs
      .filter((i) => i.fields.checkpoint === "0")
      .map((i) => i.id)
      .join(",")
  }
  if (
    !changes.length &&
    (!m || experimentSummary(m) === f.experimentSummary) &&
    weights.length === ids(f.weights).length
  )
    throw Error(
      "没有新增结果。已跳过重复项，请核对预览文件名和验证用词。" +
        warnings.join(" ")
    )
  const complete = [...changes, ...all].some(
    (i) =>
      weights.includes(i.id) && i.fields.checkpoint === String(v.train.steps)
  )
  return {
    changes: [
      ...changes,
      {
        ...job,
        fields: {
          ...f,
          ...(m
            ? {
                externalId: String(m.run_id || f.externalId || ""),
                experimentSummary: experimentSummary(m),
                elapsed: m.metrics?.elapsed_min
                  ? m.metrics.elapsed_min + " 分钟"
                  : f.elapsed || "",
              }
            : {}),
          weights: weights.join(","),
          samples: samples.join(","),
          state: complete ? "已回收" : "部分回收",
        },
      },
    ],
    warnings,
  }
}

export async function exportExperiments(jobs: Item[]) {
  const bundle = archive()
  for (const job of jobs) await downloadTraining(job, undefined, bundle)
  saveFile("训练材料-" + jobs.length + ".zip", bundle.finish())
}
