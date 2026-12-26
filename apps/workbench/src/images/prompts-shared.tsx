import { useState } from "react"
import { Camera, Copy, FileText, Star } from "lucide-react"
import { Button } from "@/ui/button"
import { Field, Picture } from "./controls"
import { Action, Tools } from "./gallery"
import type { Workspace } from "./workspace-types"
import {
  matchesPrompt,
  promptVersion,
  type Item,
  type Photo,
} from "./model"
import { actualModel, makeDraft, setFields } from "./prompt-tools"

export type W = Workspace & {
  visit: (id: string) => void
  id: string
  problem: string
  busy: boolean
}
export type Detail = W & { p: Item; runs: Item[] }
export const linked = (items: Item[], p: Item) =>
  items.filter((i) => i.kind === "run" && !i.shelf && matchesPrompt(i, p))
export const formal = (runs: Item[]) => runs.filter((r) => !r.shelf)
export const results = (runs: Item[]) => formal(runs).flatMap((r) => r.outputs)
export const sourcePhotos = (p: Item) =>
  p.photos.filter((x) => !x.group && x.role === "示例")
export const refs = (p: Item) => p.photos.filter((x) => x.group)
export const models = (items: Item[]) =>
  items.filter((i) => i.kind === "preset" && !i.shelf)
export const people = (items: Item[]) =>
  items.filter((i) => i.kind === "character" && !i.shelf)
export const version = (p: Item) => "v" + promptVersion(p)
export const verified = (p: Item, r: Item) =>
  !!p.fields["verified." + version(p) + "." + r.id] &&
  r.fields.promptId === p.id &&
  r.fields.promptRev === String(promptVersion(p))
export function state(p: Item, rs: Item[]) {
  if (!p.fields.prompt) return "待整理"
  if (formal(rs).some((r) => verified(p, r))) return "已验证"
  if (
    formal(rs).some(
      (r) =>
        r.outputs.length &&
        r.fields.promptRev === String(promptVersion(p)) &&
        r.fields.promptId === p.id
    )
  )
    return "已测试"
  return "待测试"
}
export const cover = (p: Item, r: Item[]) =>
  [...sourcePhotos(p), ...refs(p), ...results(r)].find(
    (x) => x.src === p.fields.cover
  ) ||
  results(r)[0] ||
  sourcePhotos(p)[0]
export const modelName = (i: Item) => actualModel(i.fields)
export function Nav({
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
export function Select({
  label,
  value,
  items,
  set,
  empty,
}: {
  label: string
  value: string
  items: Item[]
  set: (s: string) => void
  empty: string
}) {
  return (
    <select
      className="h-8 max-w-full truncate rounded-lg border bg-card px-2"
      aria-label={label}
      value={value}
      onChange={(e) => set(e.target.value)}
    >
      <option value="">{empty}</option>
      {items.map((i) => (
        <option key={i.id} value={i.id}>
          {i.name}
        </option>
      ))}
    </select>
  )
}
export function Favorite({ p, persist }: { p: Item; persist: Workspace["persist"] }) {
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label={p.fields.star ? "取消收藏" : "收藏提示词"}
      onClick={() =>
        persist([setFields(p, { star: p.fields.star ? "" : "1" })])
      }
    >
      <Star
        className={p.fields.star ? "text-amber-500" : ""}
        fill={p.fields.star ? "currentColor" : "none"}
      />
    </Button>
  )
}
export function Clipboard({ text }: { text: string }) {
  const [label, set] = useState("复制")
  return (
    <Action
      on={async () => {
        try {
          await navigator.clipboard.writeText(text)
          set("已复制")
        } catch {
          set("请手动复制")
        }
        setTimeout(() => set("复制"), 1800)
      }}
    >
      <Copy />
      {label}
    </Action>
  )
}
export function PromptPicture({ photo }: { photo?: Photo }) {
  return photo ? (
    <Picture photo={photo} className="object-cover object-top" />
  ) : (
    <FileText size={34} strokeWidth={1.4} />
  )
}
export function Diff({ a, b }: { a: string; b: string }) {
  let i = 0,
    j = 0
  while (i < a.length && a[i] === b[i]) i++
  while (
    j < Math.min(a.length, b.length) - i &&
    a[a.length - j - 1] === b[b.length - j - 1]
  )
    j++
  return (
    <p className="text-xs leading-5 wrap-anywhere whitespace-pre-wrap">
      {a.slice(0, i)}
      <del className="bg-red-400/20">{a.slice(i, a.length - j)}</del>
      <ins className="bg-green-500/20">{b.slice(i, b.length - j)}</ins>
      {j ? a.slice(-j) : ""}
    </p>
  )
}
export function Starters({
  p,
  items,
  start,
}: {
  p: Item
  items: Item[]
  start: W["start"]
}) {
  return (
    <Action
      disabled={!p.fields.prompt || !!p.fields.fragment}
      on={() => start(makeDraft(p, items))}
    >
      <Camera />
      创作
    </Action>
  )
}
