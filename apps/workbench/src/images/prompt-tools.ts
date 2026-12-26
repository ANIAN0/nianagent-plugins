import {
  blank,
  type Item,
  type Fields,
  versionFields,
  renderPrompt,
} from "./model"
import { apply } from "./studio-apply"
import { unzipSync, strFromU8 } from "fflate"
export const split = (v = "") =>
  v
    .split(/[,，]/)
    .map((x) => x.trim())
    .filter(Boolean)
export const unique = (v: string[]) => Array.from(new Set(v.filter(Boolean)))
export const setFields = (p: Item, f: Fields) => ({
  ...p,
  fields: { ...p.fields, ...f },
})
export const normalize = (v = "") => v.toLowerCase().replace(/\s+/g, "").trim()
export function similar(a: string, b: string) {
  const words = (s: string) =>
    new Set(s.toLowerCase().match(/[a-z0-9]+|[\u4e00-\u9fff]/g) || [])
  const x = words(a),
    y = words(b)
  return x.size && y.size
    ? (2 * [...x].filter((w) => y.has(w)).length) / (x.size + y.size)
    : 0
}
export const versionAt = (p: Item, n: number) => {
  const f = { ...p.fields }
  for (const k of Object.keys(versionFields(f))) delete f[k]
  return {
    ...p,
    photos: p.versions?.[n - 1]?._photos
      ? [
          ...p.photos.filter((x) => !x.group && !x.required),
          ...JSON.parse(p.versions[n - 1]._photos),
        ]
      : p.photos,
    fields: { ...f, ...versionFields(p.versions?.[n - 1] || p.fields) },
    versions: p.versions?.slice(0, n),
  }
}
export function makeDraft(p: Item, items: Item[], c?: Item, m?: Item) {
  const preferred = items.find(
    (i) =>
      !i.shelf &&
      i.kind === "preset" &&
      i.id === (p.fields.recommended || c?.fields.recommended)
  )
  let d = blank("recipe")
  if (m || preferred) d = apply(d, (m || preferred)!, items)
  if (c) d = apply(d, c, items)
  d = apply(d, p, items)
  return { ...d, name: [p.name, c?.name].filter(Boolean).join(" · ") }
}
export function actualModel(f: Fields) {
  if (!f.presetName) return f.model
  if (!f.weight) return f.presetName
  const parts = f.presetName.split(" · ")
  if (parts.length > 1 && Number.isFinite(Number(parts.at(-1)))) parts.pop()
  return [...parts, "权重 " + Number(f.weight).toFixed(2)].join(" · ")
}
export function makeRun(
  d: Item,
  batch: string,
  count: string,
  seed: string,
  weight: string
) {
  const fields: Fields = { ...d.fields, batch, count, stage: "批量生成" }
  if (seed) fields.seed = seed
  if (weight) {
    fields.baseWeight = fields.weight || ""
    fields.weight = weight
  }
  fields.resolved = renderPrompt(fields)
  return {
    ...d,
    kind: "run" as const,
    name: [d.name, actualModel(fields)].filter(Boolean).join(" · "),
    fields,
  }
}
export function exportPrompts(list: Item[]) {
  const link = document.createElement("a")
  link.href = URL.createObjectURL(
    new Blob(
      [
        JSON.stringify(
          list.map((i) => ({
            schema: "moon-image-prompt-1",
            name: i.name,
            fields: i.fields,
            ...i.fields,
            note: i.note,
            versions: i.versions,
            assets: i.photos,
          })),
          null,
          2
        ),
      ],
      { type: "application/json" }
    )
  )
  link.download = "提示词-" + list.length + ".json"
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
function csv(text: string) {
  const rows: string[][] = []
  let row: string[] = [],
    value = "",
    quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        value += c
        i++
      } else quoted = !quoted
    } else if (!quoted && (c === "," || c === "\n")) {
      row.push(value)
      value = ""
      if (c === "\n") {
        rows.push(row)
        row = []
      }
    } else if (c !== "\r") value += c
  }
  if (quoted) throw Error("CSV 引号未闭合")
  if (value || row.length) rows.push([...row, value])
  return rows
}
function excel(bytes: Uint8Array) {
  let size = 0
  const entries = unzipSync(bytes, {
    filter: (v) => {
      if (!/^xl\/(sharedStrings|worksheets\/sheet1)\.xml$/.test(v.name))
        return false
      size += v.originalSize
      if (size > 16000000) throw Error("工作表过大")
      return true
    },
  })
  const xml = (name: string) =>
    new DOMParser().parseFromString(
      entries[name] ? strFromU8(entries[name]) : "<empty/>",
      "application/xml"
    )
  const strings = Array.from(
    xml("xl/sharedStrings.xml").querySelectorAll("si"),
    (n) => n.textContent || ""
  )
  return Array.from(
    xml("xl/worksheets/sheet1.xml").querySelectorAll("row"),
    (r) => {
      const values: string[] = []
      for (const cell of r.querySelectorAll("c")) {
        const col = (cell.getAttribute("r") || "").replace(/\d/g, "")
        const index =
          [...col].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1
        const value =
          cell.querySelector("v")?.textContent ||
          cell.querySelector("is")?.textContent ||
          ""
        if (index >= 0 && index < 256)
          values[index] =
            cell.getAttribute("t") === "s"
              ? strings[Number(value)] || ""
              : value
      }
      return values
    }
  )
}
function metadata(bytes: Uint8Array) {
  const data = new DataView(bytes.buffer)
  if (data.byteLength < 8 || data.getUint32(0) !== 0x89504e47) return ""
  for (let i = 8; i + 12 <= bytes.length;) {
    const n = data.getUint32(i)
    if (i + 12 + n > bytes.length) break
    if (data.getUint32(i + 4) === 0x74455874) {
      const text = strFromU8(bytes.slice(i + 8, i + 8 + n))
      if (text.startsWith("parameters\0")) return text.slice(11)
    }
    i += 12 + n
  }
  return ""
}
export async function importFiles(files: File[], blob: (file: File) => string) {
  const list: Item[] = [],
    images: File[] = []
  const stem = (f: File) =>
    (f.webkitRelativePath || f.name).replace(/\.[^.]+$/, "")
  const locations = new Map<string, Item>()
  const ambiguous = new Set<string>()
  function add(name: string, r: Fields, key = "") {
    const p = blank("prompt")
    p.fields = {
      ...Object.fromEntries(
        Object.entries(r).filter(([, v]) => typeof v === "string")
      ),
      prompt: r.prompt || r["提示词"] || r["正向提示词"] || "",
      negative: r.negative || r["负面提示词"] || "",
      tags: r.tags || r["标签"] || "",
      source: r.source || r["来源"] || name,
      model: r.model || r["模型"] || "",
    }
    p.name = r.name || r["名称"] || p.fields.prompt.slice(0, 32) || name
    p.note = r.note || r["备注"] || ""
    if (key) {
      if (locations.has(key)) ambiguous.add(key)
      locations.set(key, p)
    }
    list.push(p)
    return p
  }
  for (const file of files) {
    const k = stem(file),
      name = k.split("/").pop()!
    if (/^image\/(jpeg|png|webp)$/.test(file.type)) {
      images.push(file)
      continue
    }
    if (/\.(csv|xlsx)$/i.test(file.name)) {
      const [headers, ...rows] = /csv$/i.test(file.name)
        ? csv(await file.text())
        : excel(new Uint8Array(await file.arrayBuffer()))
      if (
        !headers?.some((v) =>
          ["prompt", "提示词", "正向提示词"].includes(v.trim())
        )
      )
        throw Error("表头需要包含 prompt 或 提示词")
      for (const row of rows)
        if (row.some(Boolean))
          add(
            name,
            Object.fromEntries(
              headers.flatMap((v, i) => [[v.trim(), row[i] || ""]])
            )
          )
    } else if (/\.json$/i.test(file.name) && name !== "params") {
      const raw = JSON.parse(await file.text())
      for (const row of Array.isArray(raw) ? raw : [raw]) {
        if (row?.schema === "moon-image-prompt-1") {
          const p = add(name, row.fields, k)
          p.name = row.name
          p.note = row.note
          p.fields = row.fields
          p.photos = row.assets ?? []
          p.versions = row.versions
          if (
            !Array.isArray(p.photos) ||
            (p.versions && !Array.isArray(p.versions))
          )
            throw Error("提示词备份格式错误：" + name)
        } else add(name, typeof row === "string" ? { prompt: row } : row, k)
      }
    } else if (/\.(md|txt)$/i.test(file.name) && name !== "negative") {
      const text = await file.text()
      const path = name === "prompt" ? k.replace(/\/?prompt$/, "") : k
      add(
        name === "prompt" ? path.split("/").pop() || name : name,
        {
          name: name === "prompt" ? path.split("/").pop() || name : name,
          prompt: text.trim(),
          source: file.webkitRelativePath || file.name,
        },
        path
      )
    }
  }
  for (const file of files) {
    const key = stem(file),
      p = locations.get(key.split("/").slice(0, -1).join("/"))
    if (!p) continue
    if (/(^|\/)negative\.txt$/i.test(file.webkitRelativePath || file.name))
      p.fields.negative = (await file.text()).trim()
    if (/(^|\/)params\.json$/i.test(file.webkitRelativePath || file.name))
      p.note = await file.text()
  }
  for (const file of images) {
    const key = stem(file),
      folder = key.split("/").slice(0, -1).join("/")
    if (
      ambiguous.has(key) ||
      ambiguous.has(folder) ||
      (!locations.has(key) &&
        !locations.has(folder) &&
        list.filter((i) => i.name === key.split("/").pop()).length > 1)
    )
      throw Error("示例图匹配到多个提示词，请分开导入：" + file.name)
    let p =
      locations.get(key) ||
      locations.get(folder) ||
      list.find((i) => i.name === key.split("/").pop())
    if (!p) {
      const text =
        file.type === "image/png"
          ? metadata(new Uint8Array(await file.arrayBuffer()))
          : ""
      const [prompt, negative] = text.split(/\nNegative prompt: /)
      p = add(file.name, {
        name: file.name,
        prompt: prompt.split("\nSteps:")[0],
        negative: negative?.split("\nSteps:")[0] || "",
        note: text,
      })
    }
    p.photos.push({
      role: "示例",
      origin: "",
      detail: file.name,
      src: blob(file),
    })
  }
  return list
}
