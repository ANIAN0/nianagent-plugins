import {
  referenceVariables,
  blank,
  roles,
  type Item,
  type Photo,
  type Fields,
} from "./model"
export const kinds = ["待整理", ...roles]
export const unique = (a: string[]) => Array.from(new Set(a.filter(Boolean)))
export const words = (s = "") => unique(s.split(/[,，\n]/).map((v) => v.trim()))
export const group = (i: Item) => i.fields.referenceType === "set"
export const purpose = (p: Photo) => (p.role === "原图" ? "待整理" : p.role)
export const keyOf = (p: Photo) => JSON.stringify([p.src, p.role, p.crop || ""])
export const linked = (i: Item, other: Item) =>
  other.photos.some(
    (p) =>
      p.origin === i.id ||
      p.setId === i.id ||
      (!group(i) && i.photos.some((v) => v.src === p.src))
  )
export const used = (i: Item, items: Item[]) =>
  items
    .filter((x) => !x.shelf && x.kind === "run" && linked(i, x))
    .sort((a, b) => b.updated - a.updated)
export const isIdentity = (x: Item) =>
  !x.fields.referenceType &&
  x.fields.tags?.includes("人物原图") &&
  x.photos.some((p) => p.role === "原图") &&
  !x.fields.tags.includes("待分类")
export const identityOwner = (x: Item, items: Item[]) =>
  items.find(
    (c) =>
      c.kind === "character" &&
      !c.shelf &&
      c.photos.some((p) => !p.removed && x.photos.some((q) => p.src === q.src))
  )
export const references = (items: Item[]) =>
  items.filter(
    (x) =>
      x.kind === "reference" &&
      !x.shelf &&
      (!isIdentity(x) || identityOwner(x, items))
  )
export const recommended = (r: Item, c: Item) =>
  words(r.fields.characters).includes(c.id)
export const withFields = (i: Item, f: Fields) => ({
  ...i,
  fields: { ...i.fields, ...f },
})
export const inputPhotos = (i: Item) =>
  i.photos
    .filter((p) => !p.disabled && !p.removed)
    .map((p) => ({
      ...p,
      origin: group(i) ? p.origin : i.id,
      setId: group(i) ? i.id || p.setId : undefined,
      role: !isIdentity(i) && purpose(p) === "待整理" ? "整体画面" : p.role,
    }))
export function mergePhotos(a: Photo[], b: Photo[]) {
  const seen = new Set(a.map(keyOf))
  return [
    ...a,
    ...b.filter((p) => {
      if (seen.has(keyOf(p))) return false
      seen.add(keyOf(p))
      return true
    }),
  ]
}
export function makeSet(list: Item[], name = "") {
  return {
    ...blank("reference"),
    name,
    fields: { referenceType: "set" },
    photos: list.reduce(
      (ps, r) => mergePhotos(ps, inputPhotos(r)),
      [] as Photo[]
    ),
  }
}
export function addReference(d: Item, r: Item) {
  const photos = mergePhotos(d.photos, inputPhotos(r))
  const fields = referenceVariables(d.fields, photos)
  return { ...d, photos, fields }
}
export const inputGuide = (photos: Photo[]) =>
  photos
    .filter((p) => !p.disabled)
    .map((p, i) =>
      [
        String(i + 1) + " · " + p.role,
        p.person,
        p.region,
        p.memo,
        p.keep && "保留" + p.keep,
        p.ignore && "忽略" + p.ignore,
        p.strength && "参考强度 " + p.strength,
        p.phase,
        p.required && "必选",
      ]
        .filter(Boolean)
        .join(" · ")
    )
    .join("\n")
export function cropArea(value?: string) {
  if (!value) return null
  const coords = value.split(",").map(Number)
  const [x, y, w, h] = coords
  if (
    coords.length !== 4 ||
    !coords.every(Number.isFinite) ||
    x < 0 ||
    y < 0 ||
    w < 0.005 ||
    h < 0.005 ||
    x + w > 1.00001 ||
    y + h > 1.00001
  )
    return null
  return { x, y, w, h }
}
export async function cropFile(blob: Blob, crop: string) {
  const area = cropArea(crop)
  if (!area) throw new Error("裁剪范围无效，请重新选择")
  const bitmap = await createImageBitmap(blob, {
    imageOrientation: "from-image",
  })
  try {
    const canvas = document.createElement("canvas")
    canvas.width = Math.max(1, Math.round(bitmap.width * area.w))
    canvas.height = Math.max(1, Math.round(bitmap.height * area.h))
    const ctx = canvas.getContext("2d")
    if (!ctx) throw new Error("无法创建局部素材")
    ctx.drawImage(
      bitmap,
      area.x * bitmap.width,
      area.y * bitmap.height,
      area.w * bitmap.width,
      area.h * bitmap.height,
      0,
      0,
      canvas.width,
      canvas.height
    )
    return await new Promise<Blob>((ok, no) =>
      canvas.toBlob((b) => (b ? ok(b) : no(new Error("裁剪失败"))), "image/png")
    )
  } finally {
    bitmap.close()
  }
}
