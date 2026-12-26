import { matches } from "./generation"
import type { Fields, Item, Photo } from "./model"
import type { Workspace } from "./workspace-types"

export type Props = Workspace & {
  id: string
  visit: (id: string) => void
  problem: string
  busy: boolean
  pack: (list: Item[], results: boolean) => void
}
export type W = Props & {
  act: (mode: string, list: Item[], clear?: () => void) => void
  status: Fields
  check: (list: Item[]) => void
}
export const views = ["生成预设", "基础模型", "LoRA 与扩展", "运行环境", "效果对比"]
export const runs = (items: Item[]) =>
  items.filter((i) => i.kind === "run" && !i.shelf)
export const history = (items: Item[], r: Item) =>
  runs(items).filter((i) => matches(i.fields, r))
export const results = (list: Item[]) =>
  list.flatMap((item) => item.outputs.map((photo) => ({ item, photo })))
export const score = (i: Item, p: Photo) => Number(i.meta?.["score." + p.src] || 0)
export function stats(list: Item[]) {
  const photos = results(list),
    scores = photos.map((t) => score(t.item, t.photo)).filter(Boolean)
  return {
    photos,
    avg: scores.length
      ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1)
      : "",
    n: scores.length,
  }
}
export const changed = (i: Item, patch: Fields) => ({
  ...i,
  fields: { ...i.fields, ...patch },
})
export const summary = (f: Fields) =>
  [
    f.model,
    f.checkpoint && f.checkpoint + " 步",
    f.weight && "权重 " + f.weight,
    f.seed && "Seed " + f.seed,
  ]
    .filter(Boolean)
    .join(" · ")
export const clone = (r: Item) => ({
  ...r,
  id: "",
  rev: 0,
  versions: undefined,
  name: r.name + " · 副本",
  fields: { ...r.fields, star: "" },
})
export const link = (r: Item) => {
  location.hash = r.kind + "/" + r.id
}
export const owned = (r: Item) => !r.id.startsWith("default-")
export const frames = (r: Item, items: Item[]) => {
  const list = results(history(items, r))
  return list.sort(
    (a, b) =>
      Number(b.photo.src === r.fields.cover) -
      Number(a.photo.src === r.fields.cover)
  )
}
export function download(list: Item[]) {
  const blob = new Blob(
    [
      JSON.stringify(
        {
          version: 1,
          presets: list.map((i) => ({
            name: i.name,
            fields: i.fields,
            note: i.note,
          })),
        },
        null,
        2
      ),
    ],
    { type: "application/json" }
  )
  const a = document.createElement("a")
  a.href = URL.createObjectURL(blob)
  a.download = "生成预设.json"
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 3000)
}
