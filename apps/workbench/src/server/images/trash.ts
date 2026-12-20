import type { DatabaseSync } from "node:sqlite"
import { Problem } from "./media"
import { labels, type Item } from "@/images/model"
export function trash(
  db: DatabaseSync,
  targets: unknown,
  commit: boolean,
  clear: boolean
) {
  if (
    !Array.isArray(targets) ||
    !targets.length ||
    targets.some(
      (x) => !x || typeof x.id !== "string" || !Number.isSafeInteger(x.rev)
    )
  )
    throw new Problem("请选择回收站记录")
  db.exec(commit ? "BEGIN IMMEDIATE" : "BEGIN")
  try {
    const ids = new Set<string>(targets.map((t) => t.id))
    const rows = db.prepare("SELECT id,data,scope FROM records").all()
    const chosen = rows.filter((r) => ids.has(String(r.id)))
    const versions = new Map(targets.map((t) => [t.id, t.rev]))
    if (
      chosen.length !== targets.length ||
      chosen.some(
        (r) =>
          r.scope !== "trash" ||
          JSON.parse(String(r.data)).rev !== versions.get(r.id)
      ) ||
      (clear && rows.some((r) => r.scope === "trash" && !ids.has(String(r.id))))
    )
      throw new Problem("回收站已变化，请刷新后重新选择", 409)
    const detached = chosen.flatMap((row) =>
      db
        .prepare("SELECT asset FROM links WHERE owner=?")
        .all(row.id)
        .map((x) => String(x.asset))
    )
    const blocks: string[] = []
    const names = new Map(
      chosen.map((r) => [String(r.id), JSON.parse(String(r.data)).name])
    )
    for (const row of rows) {
      if (ids.has(String(row.id))) continue
      const data = String(row.data)
      const owner = JSON.parse(data) as Item
      const refs = new Set<string>()
      const collect = (value: unknown, key = "") => {
        if (Array.isArray(value)) {
          for (const x of value) collect(x, key)
          return
        }
        if (value && typeof value === "object") {
          for (const [k, v] of Object.entries(value)) collect(v, k)
          return
        }
        if (typeof value !== "string") return
        if (
          ["_fields", "_photos", "stack", "parts", "policy", "layers"].includes(
            key
          )
        ) {
          try {
            collect(JSON.parse(value))
          } catch {}
        }
        if (
          /^(id|origin|parent|parents|project|job|character|characters|promptId|promptOwner|recipe|preset|modelId|runtimeId|refs|merged|weights|samples|initial|config|sets|setId|validationRefs|lastRun|sourceId|assetId|promptIds|referenceId|dataSet|fragmentId|linked|people|models|presets|prompts)$/.test(
            key
          )
        )
          for (const id of value.split(/[,，\n]/)) refs.add(id.trim())
        if (/^(params|repeat|adapt)\./.test(key))
          refs.add(key.slice(key.indexOf(".") + 1))
      }
      collect(owner.fields)
      collect(owner.meta)
      collect(owner.photos)
      collect(owner.outputs)
      collect(owner.versions)
      const found = chosen.find((c) => refs.has(String(c.id)))
      if (!found) continue
      blocks.push(
        names.get(String(found.id)) +
          " ← " +
          labels[owner.kind] +
          " · " +
          owner.name
      )
    }
    if (commit) {
      if (blocks.length)
        throw new Problem(
          "其他记录仍在引用，未删除任何内容。" + blocks.slice(0, 4).join("、"),
          409
        )
      const links = db.prepare("DELETE FROM links WHERE owner=?"),
        entries = db.prepare("DELETE FROM entries WHERE id=?")
      for (const id of ids) {
        links.run(id)
        entries.run(id)
        db.prepare("DELETE FROM image_receipts WHERE id=?").run(id)
      }
    }
    db.exec("COMMIT")
    return { blocks, detached, deleted: commit ? ids.size : 0 }
  } catch (e) {
    db.exec("ROLLBACK")
    throw e
  }
}
