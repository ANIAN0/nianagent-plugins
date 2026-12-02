export function localUrl(path: string, params?: URLSearchParams) {
  const expected = new URLSearchParams(window.location.search).get(
    "workbenchPid"
  )
  const url = new URL(path, window.location.origin)
  if (params) url.search = params.toString()
  if (expected !== null) url.searchParams.set("workbenchPid", expected)
  return url.pathname + url.search
}

export async function readJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: "no-store" })
  const body = await response.json()
  if (!response.ok)
    throw new Error(body.error || `读取失败（${response.status}）`)
  return body
}

export function displayTime(value: string) {
  const date = new Date(value)
  return Number.isFinite(+date)
    ? date.toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "时间未知"
}

export const sourceLabels: Record<string, string> = {
  moon: "Moon",
  codex: "Codex",
  antigravity: "Antigravity",
}

// Codex can prepend attachment or chat references to the user's Markdown.
export function requestParts(text: string) {
  const framed =
    /^(?:## Referenced chats with Codex:|# Files pasted by the user:|# Context from my IDE setup:|# AGENTS\.md instructions|<environment_context>)/i.test(
      text.trimStart()
    )
  if (!framed) return { context: "", request: text }
  const marker = /^#{1,2} My request(?: for Codex)?:[ \t]*\r?$/im.exec(text)
  if (!marker) return { context: text, request: "" }
  return {
    context: text.slice(0, marker.index).trim(),
    request: text.slice(marker.index + marker[0].length).trim(),
  }
}

const dayFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "long",
  day: "numeric",
})
export function archiveDay(value: string) {
  const date = new Date(value)
  return Number.isFinite(+date) ? dayFormat.format(date) : "日期未知"
}
