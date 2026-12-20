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

export { sessionPath } from "./session-path"
export async function downloadSessions(
  ids: string[],
  signal: AbortSignal,
  progress: (text: string) => void
) {
  const name = "会话选集.md"
  const picker = (
    window as Window & {
      showSaveFilePicker?: (options: {
        suggestedName: string
      }) => Promise<FileSystemFileHandle>
    }
  ).showSaveFilePicker
  const file = picker
    ? await picker.call(window, { suggestedName: name })
    : null
  const out = await file?.createWritable()
  const parts: BlobPart[] = []
  try {
    for (const [i, id] of ids.entries()) {
      signal.throwIfAborted()
      progress("正在导出 " + (i + 1) + " / " + ids.length)
      try {
        const response = await fetch(
          localUrl(
            "/api/sessions/library",
            new URLSearchParams({ id, export: "md", mode: "focus" })
          ),
          { signal, cache: "no-store" }
        )
        if (!response.ok)
          throw new Error((await response.json()).error || "读取失败")
        const separator = i ? "\n\n---\n\n" : ""
        if (out && response.body) {
          await out.write(separator)
          await response.body.pipeTo(out, {
            preventClose: true,
            preventAbort: true,
            signal,
          })
        } else {
          const blob = await response.blob()
          if (out) {
            await out.write(separator)
            await out.write(blob)
          } else parts.push(separator, blob)
        }
      } catch (e) {
        signal.throwIfAborted()
        throw new Error("会话 " + id + " 导出失败，" + String(e))
      }
    }
    signal.throwIfAborted()
    if (out) await out.close()
    else {
      const url = URL.createObjectURL(
        new Blob(parts, { type: "text/markdown;charset=utf-8" })
      )
      const link = document.createElement("a")
      link.href = url
      link.download = name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
    }
  } catch (e) {
    await out?.abort().catch(() => {})
    throw e
  }
}
