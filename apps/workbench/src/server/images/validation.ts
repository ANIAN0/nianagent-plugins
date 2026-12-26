import { cropArea } from "@/images/reference-model"
import { createHash } from "node:crypto"
import { labels, validate, type Item } from "@/images/model"
import { Problem } from "./media"
export const limit = 64 * 1024 * 1024
const hash = /^[a-f0-9]{64}$/
export function parse(form: FormData): Item {
  try {
    const raw = form.get("item")
    if (typeof raw !== "string" || raw.length > 500000)
      throw new Problem("记录过大或缺少数据")
    const item: Item = JSON.parse(raw)
    const { kind, name, fields, photos, outputs, note } = item
    if (
      !Object.hasOwn(labels, kind) ||
      ![undefined, "", "archive", "training", "trash"].includes(item.shelf) ||
      (item.shelf === "training" &&
        !["training", "run", "prompt", "reference"].includes(kind)) ||
      (kind === "training" &&
        item.shelf !== "training" &&
        !(
          item.shelf === "trash" &&
          item.previousShelf === "training" &&
          item.fields?.type === "任务"
        )) ||
      ![undefined, "", "archive", "training"].includes(item.previousShelf) ||
      (item.meta !== undefined &&
        (!item.meta ||
          typeof item.meta !== "object" ||
          Array.isArray(item.meta) ||
          !Object.values(item.meta).every((v) => typeof v === "string"))) ||
      typeof kind !== "string" ||
      typeof name !== "string" ||
      typeof note !== "string" ||
      !fields ||
      typeof fields !== "object" ||
      Array.isArray(fields) ||
      !Object.values(fields).every((v) => typeof v === "string") ||
      !Array.isArray(photos) ||
      !Array.isArray(outputs) ||
      photos.length + outputs.length > 500 ||
      ![...photos, ...outputs].every((p) =>
        [
          ...Object.values(p),
          p.src,
          p.role,
          p.detail,
          p.origin,
          p.age ?? "",
          p.angle ?? "",
          p.look ?? "",
        ].every((v) => typeof v === "string")
      )
    )
      throw new Problem("记录格式错误，单条最多 500 张图片")
    if ([...photos, ...outputs].some((p) => p.crop && !cropArea(p.crop)))
      throw new Problem("局部素材的裁剪坐标无效")
    if (
      kind === "reference" &&
      fields.referenceType === "set" &&
      !photos.some((p) => !p.disabled)
    )
      throw new Problem("组合中至少启用一张图片")
    if (
      kind === "preset" ||
      kind === "asset" ||
      kind === "run" ||
      kind === "recipe"
    ) {
      for (const k of ["stack", "capabilities", "policy"]) {
        if (!fields[k]) continue
        const value = JSON.parse(fields[k])
        const map = (x: unknown) =>
          !!x &&
          typeof x === "object" &&
          !Array.isArray(x) &&
          Object.values(x).every((v) => typeof v === "string")
        const valid =
          k === "stack"
            ? Array.isArray(value) && value.every(map)
            : k === "capabilities"
              ? map(value)
              : value &&
                typeof value === "object" &&
                !Array.isArray(value) &&
                Object.values(value).every(map)
        if (!valid) throw new Problem("模型配置格式无效")
      }
    }
    const issue = validate(item)
    if (issue) throw new Problem(issue)
    return item
  } catch (e) {
    if (e instanceof Problem) throw e
    throw new Problem("无法解析记录")
  }
}

function checkVideo(item: Item, photo: Item["photos"][number]) {
  if (photo.crop) throw new Problem("视频不能用于局部裁剪")
  if (item.kind === "training" || item.shelf === "training")
    throw new Problem("图片训练数据集不能包含视频")
}

// Check registered assets even when callers omit the display hint.
export function checkStoredVideos(item: Item, video: (id: string) => boolean) {
  for (const group of [item?.photos, item?.outputs]) {
    if (!Array.isArray(group)) continue
    for (const p of group) {
      if (!p?.crop && item.kind !== "training" && item.shelf !== "training") continue
      if (p?.mediaType === "video" || (hash.test(p?.src) && video(p.src)))
        checkVideo(item, p)
    }
  }
}

const mp4Brands = new Set(["isom", "iso2", "mp41", "mp42", "M4V ", "avc1", "dash"])

function videoMime(bytes: Buffer) {
  if (bytes.length < 12) return ""
  if (bytes.toString("latin1", 4, 8) === "ftyp") {
    const size = bytes.readUInt32BE()
    if (size < 16 || size > bytes.length) return ""
    const brand = bytes.toString("latin1", 8, 12)
    return brand === "qt  " ? "video/quicktime" : mp4Brands.has(brand) ? "video/mp4" : ""
  }
  if (bytes.readUInt32BE() !== 0x1a45dfa3) return ""
  // Inspect only the EBML header, walking element boundaries up to DocType.
  let pos = 4
  function vint(id = false) {
    const width = Math.clz32(bytes[pos]) - 23
    if (width > (id ? 4 : 8) || pos + width > bytes.length) return -1
    let n = bytes[pos++] & (id ? 255 : 255 >> width)
    for (let j = 1; j < width; j++) n = n * 256 + bytes[pos++]
    return n
  }
  const length = vint()
  const end = pos + length
  if (length < 0 || end > bytes.length || length > 4096) return ""
  while (pos < end) {
    const id = vint(true)
    const size = vint()
    if (id < 0 || size < 0 || pos + size > end) return ""
    if (id === 0x4282)
      return bytes.toString("latin1", pos, pos + size) === "webm" ? "video/webm" : ""
    pos += size
  }
  return ""
}

const videoHashes = new WeakMap<Map<string, string>, Set<string>>()

export async function prepareFiles(
  item: Item,
  form: FormData,
  prepared: Map<string, string>
) {
  const files = new Map<string, { bytes: Buffer; mime: string }>()
  let total = 0
  for (const p of [...item.photos, ...item.outputs]) {
    if (hash.test(p.src)) continue
    const known = prepared.get(p.src)
    if (known) {
      if (videoHashes.get(prepared)?.has(known)) {
        checkVideo(item, p)
        p.mediaType = "video"
      }
      replaceRef(item, p.src, known)
      p.src = known
      continue
    }
    const file = form.get(p.src)
    if (!(file instanceof File) || !p.src.startsWith("blob:"))
      throw new Problem("缺少上传图片")
    total += file.size
    if (total > limit) throw new Problem("单次上传不能超过 64 MB", 413)
    const bytes = Buffer.from(await file.arrayBuffer())
    const head = bytes.subarray(0, 12).toString("hex")
    const mime = head.startsWith("ffd8ff")
      ? "image/jpeg"
      : head.startsWith("89504e470d0a1a0a")
        ? "image/png"
        : /^52494646.{8}57454250/.test(head)
          ? "image/webp"
          : videoMime(bytes)
    if (!mime) throw new Problem("请选择 JPEG、PNG、WebP 图片或 MP4、WebM、MOV 视频")
    if (mime.startsWith("video/")) {
      checkVideo(item, p)
      p.mediaType = "video"
    } else if (p.mediaType === "video") throw new Problem("素材类型与文件不符")
    const temp = p.src
    p.src = createHash("sha256").update(bytes).digest("hex")
    if (p.mediaType === "video") {
      if (!videoHashes.has(prepared)) videoHashes.set(prepared, new Set())
      videoHashes.get(prepared)!.add(p.src)
    }
    prepared.set(temp, p.src)
    replaceRef(item, temp, p.src)
    files.set(p.src, { bytes, mime })
  }
  return files
}

export function checkRun(old: Item, next: Item) {
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b)
  if (!same(old.fields, next.fields) || !same(old.photos, next.photos))
    throw new Problem("已保存的任务输入不可覆盖")
}

export function replaceRef(item: Item, from: string, to: string) {
  if (from === to) return
  for (const key of [
    "cover",
    "requiredRefs",
    "validationRefs",
    "preferredImage",
    "sourceImage",
  ]) {
    if (item.fields[key])
      item.fields[key] = item.fields[key]
        .split(",")
        .map((x) => (x === from ? to : x))
        .join(",")
  }
  if (item.meta)
    for (const k of Object.keys(item.meta)) {
      if (k.endsWith("." + from)) {
        item.meta[k.slice(0, -from.length) + to] = item.meta[k]
        delete item.meta[k]
      }
    }
}
