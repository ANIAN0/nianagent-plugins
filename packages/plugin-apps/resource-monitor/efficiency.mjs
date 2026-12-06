import { randomUUID } from "node:crypto"

const maxRows = 500
const maxStaged = 50
const file = "efficiency-texts.json"

export const textLimit = 16_384
const string = (maxLength) => ({ type: "string", maxLength })
const object = (properties, required = Object.keys(properties)) =>
  ({ type: "object", properties, required, additionalProperties: false })
const array = (items, maxItems) => ({ type: "array", items, maxItems })
const boolean = { type: "boolean" }
const id = string(36)
const snippetFields = {
  title: string(100), text: string(textLimit), group: string(64),
  tags: array(string(32), 12), pinned: boolean,
}
const snippet = object({ id, ...snippetFields, updatedAt: string(40) })
const clipboardItem = object({ id, text: string(textLimit) })
const staged = object({ id, text: string(textLimit), source: { type: "string", enum: ["staged"] }, createdAt: string(40) })
function operation(title, input, output, example, readOnly = false) {
  return {
    title, input, output, documentationOutput: output, example, readOnly,
    module: "桌面浮窗", remote: false, effect: readOnly ? "只读本地数据。" : "只更改本地数据。",
    condition: "桌面浮窗插件已启用。", errors: "文本为空、超过限制、记录不存在或本地数据不可用。",
  }
}
export const efficiencyOperations = {
  clipboardLocalList: operation("读取 Moon 本地剪贴板记录", object({}), object({ items: array(clipboardItem, 100) }), {}, true),
  clipboardLocalClear: operation("清空 Moon 本地剪贴板记录", object({}), object({ value: boolean }), {}),
  snippetList: operation("读取常用文本", object({ query: string(200), group: string(64) }, []),
    object({ items: array(snippet, maxRows), groups: array(string(64), maxRows) }), {}, true),
  snippetSave: operation("保存常用文本", object({ id, ...snippetFields }, ["title", "text", "group", "tags", "pinned"]),
    snippet, { title: "复习", text: "列出三个要点", group: "学习", tags: [], pinned: false }),
  snippetDelete: operation("删除常用文本", object({ id }), object({ value: boolean }), { id: "00000000-0000-0000-0000-000000000000" }),
  stagedList: operation("读取暂存草稿", object({}), object({ items: array(staged, maxStaged) }), {}, true),
  stagedAdd: operation("暂存草稿到浮窗", object({ text: string(textLimit) }), staged, { text: "草稿" }),
  stagedClear: operation("清空暂存草稿", object({}), object({ value: boolean }), {}),
}

function requireText(text) {
  if (!text.trim() || text.includes("\0")) throw new Error("请输入有效的非空文本。")
  return text
}

export async function createLocalSnippetProvider(host) {
  let data = await host.storage.readJson(file, { version: 1, snippets: [], staged: [] })
  if (data?.version !== 1 || !Array.isArray(data.snippets) || !Array.isArray(data.staged))
    throw new Error("浮窗本地文本数据格式无效。")
  let queue = Promise.resolve()
  function change(stream, update) {
    const pending = queue.then(async () => {
      host.scope.signal.throwIfAborted()
      const { next, result } = update(data)
      await host.storage.writeJson(file, next)
      data = next
      host.emit(stream, null)
      return result
    })
    queue = pending.catch(() => {})
    return pending
  }
  return {
    snippetList({ query = "", group }) {
      const terms = query.toLowerCase().trim().split(/\s+/u).filter(Boolean)
      const items = data.snippets.filter((item) => {
        if (group !== undefined && item.group !== group) return false
        const text = [item.title, item.text, item.group, ...item.tags].join("\n").toLowerCase()
        return terms.every((term) => text.includes(term))
      }).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt))
      return { items, groups: [...new Set(data.snippets.map((item) => item.group))].sort() }
    },
    snippetSave({ id, title, text, group, tags, pinned }) {
      return change("snippet.invalidated", (current) => {
        if (id && !current.snippets.some((item) => item.id === id)) throw new Error("常用文本已删除。")
        if (!id && current.snippets.length >= maxRows) throw new Error("常用文本已达 500 条。")
        const result = {
          id: id ?? randomUUID(), title: requireText(title.trim()), text: requireText(text),
          group: group.trim(), tags: [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))],
          pinned, updatedAt: new Date().toISOString(),
        }
        const snippets = [result, ...current.snippets.filter((item) => item.id !== id)]
        if (snippets.reduce((size, item) => size + item.text.length, 0) > 260_000)
          throw new Error("常用文本库已达正文总容量，请先清理旧条目。")
        return { next: { ...current, snippets }, result }
      })
    },
    snippetDelete({ id }) {
      return change("snippet.invalidated", (current) => ({
        next: { ...current, snippets: current.snippets.filter((item) => item.id !== id) },
        result: { value: current.snippets.some((item) => item.id === id) },
      }))
    },
    stagedList: () => ({ items: data.staged }),
    stagedAdd({ text }) {
      return change("staged.invalidated", (current) => {
        const result = { id: randomUUID(), text: requireText(text), source: "staged", createdAt: new Date().toISOString() }
        const staged = [result, ...current.staged.filter((item) => item.text !== text)].slice(0, maxStaged)
        let size = 0
        const keep = staged.findIndex((item) => (size += item.text.length) > 128_000)
        if (keep !== -1) staged.splice(keep)
        return { next: { ...current, staged }, result }
      })
    },
    stagedClear: () => change("staged.invalidated", (current) => ({
      next: { ...current, staged: [] }, result: { value: true },
    })),
  }
}

export function createClipboardProvider(host, getLimit) {
  const entries = []
  function trim() {
    entries.length = Math.min(entries.length, getLimit())
  }
  return {
    capture(text) {
      if (typeof text !== "string" || !text.trim() || text.length > textLimit || text.includes("\0")) return
      if (entries[0]?.text === text) return
      const duplicate = entries.findIndex((item) => item.text === text)
      if (duplicate !== -1) entries.splice(duplicate, 1)
      entries.unshift({ id: randomUUID(), text })
      trim()
      host.emit("clipboard.invalidated", null)
    },
    operations: {
      clipboardLocalList() {
        trim()
        return { items: entries.slice() }
      },
      clipboardLocalClear() {
        entries.length = 0
        host.emit("clipboard.invalidated", null)
        return { value: true }
      },
    },
  }
}
