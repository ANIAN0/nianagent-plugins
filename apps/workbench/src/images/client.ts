import { progress } from "./progress"
import { checksum, materialInfo } from "./materials"
export { webPrompt } from "./generation"
import { execution } from "./generation"
import { cropFile, inputGuide } from "./reference-model"
import { archive } from "./archive"
import { strToU8 } from "fflate"
import { type Collection, url, type Item, type Photo } from "./model"

export async function operation<T>(
  name: string,
  input: unknown = {},
  signal?: AbortSignal
): Promise<T> {
  const res = await fetch("/api/images/" + name, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data)
    throw Object.assign(new Error(data?.error || "无法访问影像工作台"), {
      invalidIds: data?.invalidIds,
    })
  return data.value
}
export async function request(
  init: RequestInit,
  scope: Collection,
  history?: string[],
  partial?: (page: { items: Item[]; counts: Record<string, number> }) => void
) {
  type Page = {
    items: Item[]
    counts: Record<string, number>
    revision: unknown
    next: number | null
  }
  const next = (offset: number) =>
    operation<Page>(
      "list",
      { scope, offset, history },
      init.signal ?? undefined
    )
  const result = await next(0)
  if (result.next !== null) partial?.({ ...result, items: [...result.items] })
  while (result.next !== null) {
    const more = await next(result.next)
    if (JSON.stringify(result.revision) !== JSON.stringify(more.revision))
      throw Error("加载期间资料库发生变化，请重新加载")
    result.items.push(...more.items)
    result.next = more.next
  }
  result.items = [...new Map(result.items.map((i) => [i.id, i])).values()]
  return result
}
const ids = new WeakMap<Item, string>()
function stableId(item: Item) {
  const id = item.id || ids.get(item) || crypto.randomUUID()
  ids.set(item, id)
  return id
}
export function storedDraft(item: Item, mapping: Record<string, string>) {
  const fields = { ...item.fields }
  for (const k of [
    "cover",
    "requiredRefs",
    "validationRefs",
    "preferredImage",
    "sourceImage",
  ]) {
    if (fields[k])
      fields[k] = fields[k]
        .split(",")
        .map((x) => mapping[x] || x)
        .join(",")
  }
  return {
    ...item,
    fields,
    photos: storedPhotos(item.photos, mapping),
    outputs: storedPhotos(item.outputs, mapping),
  }
}
export function storedPhotos(photos: Photo[], mapping: Record<string, string>) {
  return photos.map((p) => (mapping[p.src] ? { ...p, src: mapping[p.src] } : p))
}
type Receipt = { items: Item[]; mapping: Record<string, string> }
class BatchTooLarge extends Error {}
async function writeBatch(items: Item[], signal: AbortSignal) {
  const form = new FormData()
  let bytes = 0
  for (const item of items) {
    if (item.photos.length + item.outputs.length > 500)
      throw Error(item.name + " 超过单条 500 张图片，请拆分")
    const raw = JSON.stringify({
      ...item,
      id: stableId(item),
      versions: !item.rev && item.kind === "prompt" ? item.versions : undefined,
    })
    if (raw.length > 500000) throw Error(item.name + " 记录过大，请拆分导入")
    bytes += new Blob([raw]).size
    if (bytes > 63 * 1024 * 1024)
      throw new BatchTooLarge("本批记录过大，请分批保存")
    form.append("item", raw)
    for (const p of [...item.photos, ...item.outputs]) {
      if (!p.src.startsWith("blob:") || form.has(p.src)) continue
      const file = await (await fetch(p.src, { signal })).blob()
      bytes += file.size
      if (bytes > 63 * 1024 * 1024)
        throw new BatchTooLarge("本批上传超过 63 MiB，请分批保存")
      form.set(p.src, file, "photo")
    }
  }
  signal.throwIfAborted()
  if (![...form.keys()].some((k) => k !== "item"))
    return operation<Receipt>("batchUpdate", {
      items: form.getAll("item").map((r) => JSON.parse(String(r))),
    })
  const res = await fetch("/api/images", { method: "PATCH", body: form })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data)
    throw Error(data?.error || "上传失败，请检查图片大小和媒体目录")
  return data as Receipt
}
export async function saveMany(
  items: Item[],
  mapped?: (map: Record<string, string>) => void
) {
  if (!items.length) throw Error("没有可保存的记录")
  const independent = items.every(
    (i) => !i.rev && ["prompt", "reference", "run"].includes(i.kind) && !i.shelf
  )
  if (items.length > 200 && !independent)
    throw Error("关联操作最多 200 条，请缩小选择范围")
  const size = independent ? 200 : items.length
  return progress("保存", async (signal, step) => {
    const saved: Item[] = []
    async function send(start: number, end: number): Promise<void> {
      step(start + 1 + "–" + end + " / " + items.length)
      let receipt: Receipt
      try {
        receipt = await writeBatch(items.slice(start, end), signal)
      } catch (e) {
        if (!(e instanceof BatchTooLarge) || !independent || end - start < 2)
          throw e
        const mid = Math.floor((start + end) / 2)
        await send(start, mid)
        await send(mid, end)
        return
      }
      saved.push(...receipt.items)
      mapped?.(receipt.mapping || {})
      localStorageSafeNotify()
    }
    try {
      for (let i = 0; i < items.length; i += size) {
        await send(i, Math.min(items.length, i + size))
      }
    } catch (e) {
      if (saved.length)
        throw Error(
          "已保存 " + saved.length + " 条，保留原选择重试可续传。" + String(e)
        )
      throw e
    }
    return saved
  })
}
export function localStorageSafeNotify() {
  try {
    localStorage.setItem("iw-updated", crypto.randomUUID())
  } catch {}
}
export async function save(
  item: Item,
  mapped?: (map: Record<string, string>) => void
) {
  return (await saveMany([item], mapped))[0]
}
export async function checkWeights(ids: string[]) {
  return progress("检查权重", async (signal, step) => {
    const rows: { id: string; status: string }[] = []
    for (let i = 0; i < ids.length; i += 16) {
      step(i + 1 + "–" + Math.min(ids.length, i + 16) + " / " + ids.length)
      rows.push(
        ...(await operation<{ id: string; status: string }[]>(
          "checkWeights",
          { ids: ids.slice(i, i + 16) },
          signal
        ))
      )
    }
    return rows
  })
}

export async function download(item: Item) {
  return exportTasks([item])
}
export async function exportTasks(
  items: Item[],
  results = false,
  webOnly = false
) {
  if (
    !results &&
    !webOnly &&
    items.some((i) => i.kind === "run") &&
    !window.confirm(
      "完整任务包包含提示词、图片来源、模型路径和运行参数。交给第三方前请核对内容。继续导出？"
    )
  )
    throw Error("已取消导出")
  return progress("生成 ZIP", async (signal, step) => {
    const bundle = archive()
    let size = 0,
      total = items.reduce(
        (n, x) => n + (results ? x.outputs : x.photos).length,
        0
      ),
      done = 0
    for (const [index, item] of items.entries()) {
      const files: Record<string, Uint8Array> = {}
      const prefix =
        items.length === 1 ? "" : String(index + 1).padStart(3, "0") + "/"
      const inputs: (Photo & { assetId: string; sha256: string })[] = []
      for (const p of results ? item.outputs : item.photos) {
        step(++done + " / " + total + " · " + item.name.slice(0, 26))
        const res = await fetch(url(p.src), { signal })
        if (!res.ok) throw new Error("参考图读取失败，请检查后重试")
        const original = await res.blob()
        const file = p.crop ? await cropFile(original, p.crop) : original
        size += file.size
        const path =
          (results ? "outputs/" : "inputs/") +
          String(inputs.length + 1).padStart(3, "0") +
          "." +
          file.type.split("/")[1]
        const bytes = new Uint8Array(await file.arrayBuffer())
        const sha256 = await checksum(bytes)
        bundle.add(prefix + path, bytes)
        inputs.push({ ...p, src: path, assetId: p.src, sha256 })
      }
      if (!results)
        files[prefix + "prompt.txt"] = strToU8(execution(item).prompt)
      if (webOnly) {
        bundle.add(prefix + "prompt.txt", files[prefix + "prompt.txt"])
        continue
      }
      files[prefix + "task.json"] = strToU8(
        JSON.stringify(
          {
            version: 1,
            id: item.id,
            name: item.name,
            ...item.fields,
            current: {
              project: item.meta?.project ?? item.fields.project,
              scene: item.meta?.scene ?? item.fields.scene,
            },
            ...(!results
              ? {
                  execution: execution({ ...item, photos: inputs }),
                  inputGuide: inputGuide(item.photos),
                }
              : {}),
            [results ? "outputs" : "inputs"]: inputs,
          },
          null,
          2
        )
      )
      if (!results) {
        files[prefix + "generation.json"] = strToU8(
          JSON.stringify(materialInfo(item), null, 2)
        )
        files[prefix + "negative.txt"] = strToU8(item.fields.negative || "")
        const entries = Object.entries(files).filter(([k]) =>
          k.startsWith(prefix)
        )
        const digests = await Promise.all(
          entries.map(async ([k, v]) => [
            k.slice(prefix.length),
            await checksum(v),
          ])
        )
        files[prefix + "manifest.json"] = strToU8(
          JSON.stringify(
            {
              ...materialInfo(item),
              files: {
                ...Object.fromEntries(digests),
                ...Object.fromEntries(inputs.map((i) => [i.src, i.sha256])),
              },
            },
            null,
            2
          )
        )
      }
      for (const [key, v] of Object.entries(files)) bundle.add(key, v)
    }
    step("完成打包 " + Math.ceil(size / 1024 ** 2) + " MiB")
    const a = document.createElement("a")
    a.href = URL.createObjectURL(bundle.finish())
    a.download =
      (items.length === 1 ? items[0].name : results ? "批量成片" : "批量任务")
        .replace(/[\\/:*?"<>|]/g, "_")
        .slice(0, 80) + ".zip"
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 30000)
  })
}
