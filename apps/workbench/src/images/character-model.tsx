import { byTime, field } from "./creation"
import { Picture } from "./controls"
import type { Tile } from "./gallery"
import { apply } from "./studio-apply"
import type { Workspace } from "./workspace-types"
import {
  blank,
  defaultsFor,
  photoTags,
  relatedTo,
  renderPrompt,
  type Fields,
  type Item,
  type Photo,
} from "./model"

export type DetailProps = Workspace & { c: Item; back: () => void }
export const selectionKey = (v: Tile[]) => JSON.stringify(v.map((t) => t.id))

export async function digest(file: File) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await file.arrayBuffer())
    ),
    (b) => b.toString(16).padStart(2, "0")
  ).join("")
}

export const statusTone: Record<string, string> = {
  待执行: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
  已导出: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  待选片: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  部分完成: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  已完成: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  失败: "bg-destructive/15 text-destructive",
}
export const isImageFile = (f: File) =>
  /^image\/(jpeg|png|webp)$/.test(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name || "")
export function isDefaultRef(p: Photo) {
  return Boolean(p.use?.includes("身份") || p.use?.includes("体型"))
}
export function resequenceDefaults(photos: Photo[], orderedSrcs: string[]): Photo[] {
  const rankMap = new Map(orderedSrcs.map((src, i) => [src, String(i + 1)]))
  return photos.map((p) => {
    const rank = rankMap.get(p.src)
    if (rank) {
      return {
        ...p,
        use: isDefaultRef(p) ? p.use : "身份",
        rank,
      }
    }
    if (isDefaultRef(p)) {
      const cleanedUse = (p.use || "")
        .split(/[,，、\s]+/)
        .filter((t) => t && t !== "身份" && t !== "体型")
        .join(",")
      return { ...p, use: cleanedUse, rank: "" }
    }
    return p
  })
}
export function setDefaultRefs(c: Item, srcs: string[], enabled: boolean): Item {
  const current = defaultsFor(c).map((p) => p.src)
  const target = new Set(srcs)
  const nextOrder = enabled
    ? [...current, ...srcs.filter((s) => !current.includes(s))]
    : current.filter((s) => !target.has(s))
  return { ...c, photos: resequenceDefaults(c.photos, nextOrder) }
}
export function setBaselineRef(c: Item, src: string): Item {
  const current = defaultsFor(c).map((p) => p.src)
  const nextOrder = [src, ...current.filter((s) => s !== src)]
  return { ...c, photos: resequenceDefaults(c.photos, nextOrder) }
}
export function moveDefaultRef(c: Item, src: string, delta: -1 | 1): Item {
  const current = defaultsFor(c).map((p) => p.src)
  const idx = current.indexOf(src)
  const target = idx + delta
  if (idx < 0 || target < 0 || target >= current.length) return c
  const nextOrder = [...current]
  const [moved] = nextOrder.splice(idx, 1)
  nextOrder.splice(target, 0, moved)
  return { ...c, photos: resequenceDefaults(c.photos, nextOrder) }
}
export const unique = (a: string[]) => Array.from(new Set(a.filter(Boolean)))
export const split = (s = "") =>
  s
    .split(/[,，]/)
    .map((v) => v.trim())
    .filter(Boolean)
export const live = (c: Item) => c.photos.filter((p) => !p.removed)
export const history = (items: Item[], c: Item) =>
  items.filter((i) => i.kind === "run" && !i.shelf && relatedTo(i, c))
export const cover = (c: Item) =>
  c.outputs[0] ||
  live(c).find((p) => p.src === c.fields.cover) ||
  defaultsFor(c)[0] ||
  live(c)[0]
export const fresh = (item: Item, fields: Fields) => ({
  ...item,
  fields: { ...item.fields, ...fields },
})
export const titleOf = (i: Item) =>
  [
    i.fields.model || i.fields.presetName || i.fields.provider || "未记录模型",
    i.fields.seed && "Seed " + i.fields.seed,
  ]
    .filter(Boolean)
    .join(" · ")
export const promptOf = (i: Item) =>
  (i.fields.resolved || renderPrompt(i.fields)).trim()
export function creationKey(i: Item) {
  const inputs = i.photos
    .filter((p) => !p.disabled)
    .map((p) => JSON.stringify([p.src, p.crop || ""]))
    .sort()
  const prompt = promptOf(i)
  const negative = (i.fields.negative || "").trim()
  return JSON.stringify([
    inputs,
    prompt,
    negative,
    !inputs.length && !prompt && !negative ? i.id : "",
  ])
}
export function creations(runs: Item[]) {
  const groups = new Map<string, Item[]>()
  for (const run of [...runs].sort((a, b) => byTime(b) - byTime(a))) {
    const key = creationKey(run)
    const group = groups.get(key)
    if (group) group.push(run)
    else groups.set(key, [run])
  }
  return [...groups.values()].map((attempts) => {
    const first = attempts[0]
    const outputs = attempts.flatMap((i) => i.outputs)
    const tags = unique(attempts.flatMap((i) => split(i.meta?.creationTags)))
    return {
      id: first.id,
      attempts,
      tags,
      badge: tags.join(" · "),
      photo: outputs[0] || first.photos.find((p) => !p.disabled),
      title: field(first, "scene") || first.fields.promptName || first.name,
      info: attempts.length + " 次尝试 · " + outputs.length + " 个成片",
      search: [
        promptOf(first),
        first.fields.negative,
        ...attempts.flatMap((i) => [i.name, titleOf(i)]),
      ].join(" "),
    }
  })
}
export function build(c: Item, items: Item[], preset?: Item, prompt?: Item) {
  const model =
    preset ||
    items.find(
      (i) => i.id === c.fields.recommended && i.kind === "preset" && !i.shelf
    )
  let d = blank("recipe")
  if (model) d = apply(d, model, items)
  d = apply(d, c, items)
  if (prompt) d = apply(d, prompt, items)
  return d
}
export function Tabs({
  names,
  value,
  set,
}: {
  names: string[]
  value: string
  set: (v: string) => void
}) {
  return (
    <div className="ig-tabs">
      {names.map((n) => (
        <button key={n} aria-pressed={value === n} onClick={() => set(n)}>
          {n}
        </button>
      ))}
    </div>
  )
}
export function thumb(p?: Photo) {
  return (
    <div className="size-16 shrink-0 overflow-hidden rounded-lg bg-muted">
      {p && <Picture photo={p} className="object-cover object-top" />}
    </div>
  )
}
export function addCharacterSettings(c: Item, outputs: Photo[]): Item {
  const ids = new Set(outputs.map((p) => p.src))
  return {
    ...c,
    photos: photoSet([
      ...outputs.map((p) => ({ ...p, role: "设定图" })),
      ...c.photos.map((p) =>
        ids.has(p.src)
          ? { ...p, role: "设定图", removed: "", tags: photoTags(p).join(",") }
          : p
      ),
    ]),
  }
}
export function photoSet(list: Photo[]) {
  return Array.from(new Map(list.map((p) => [p.src, p])).values())
}
