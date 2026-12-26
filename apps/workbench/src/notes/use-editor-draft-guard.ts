"use client"

import { useCallback, useEffect, useState, useRef } from "react"

/** 编辑态未保存离开提醒：阻止误关或刷新标签页丢失内容。 */
export function useBeforeUnloadGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", onBeforeUnload)
    return () => window.removeEventListener("beforeunload", onBeforeUnload)
  }, [dirty])
}

let writer = ""
export function buildLocalDraftKey(id: string, kind: "markdown" | "board") {
  return "moon-notes-draft:" + kind + ":" + id + ":"
}

export type Backup<T> = {
  content: T
  summary: string
  revision: string
  updatedAt: number
}
export function useBackup<T>(
  prefix: string,
  revision: string,
  dirty: boolean,
  content: T,
  summary: string,
  deletedExternally = false
) {
  const [key] = useState(() => prefix + (writer ||= crypto.randomUUID()))
  const [saved, setSaved] = useState<boolean | null>(null)
  const [copies, setCopies] = useState(() => {
    const list: { key: string; data: Backup<T> }[] = []
    try {
      for (const name of Object.keys(localStorage)) {
        if (!name.startsWith(prefix)) continue
        try {
          const data = JSON.parse(localStorage.getItem(name) ?? "null")
          if (
            typeof data?.summary !== "string" ||
            typeof data.revision !== "string" ||
            !Number.isFinite(data.updatedAt)
          )
            continue
          if (
            typeof content === "string"
              ? typeof data.content !== "string"
              : !Array.isArray(data.content?.nodes) ||
                !Array.isArray(data.content?.edges)
          )
            continue
          list.push({ key: name, data })
        } catch {
          continue
        }
      }
    } catch {}
    return list.sort((a, b) => b.data.updatedAt - a.data.updatedAt)
  })
  const candidate = copies[0]
  const adopted = useRef<typeof candidate | undefined>(undefined)
  const remove = useCallback((copy: typeof candidate) => {
    try {
      if (
        copy &&
        JSON.parse(localStorage.getItem(copy.key) ?? "null")?.updatedAt ===
          copy.data.updatedAt
      )
        localStorage.removeItem(copy.key)
    } catch {
      setSaved(false)
    }
  }, [])
  function choose(restore: boolean) {
    if (restore) {
      adopted.current = candidate
      setCopies([])
    } else {
      remove(candidate)
      setCopies((items) => items.slice(1))
    }
  }
  useEffect(() => {
    if (candidate || deletedExternally) return
    try {
      if (!dirty) {
        localStorage.removeItem(key)
        queueMicrotask(() => setSaved(null))
        return
      }
      localStorage.setItem(
        key,
        JSON.stringify({ content, summary, revision, updatedAt: Date.now() })
      )
      if (adopted.current && adopted.current.key !== key)
        remove(adopted.current)
      adopted.current = undefined
      queueMicrotask(() => setSaved(true))
    } catch {
      queueMicrotask(() => setSaved(false))
    }
  }, [key, candidate, revision, dirty, content, summary, deletedExternally, remove])
  return {
    candidate: candidate?.data,
    choose,
    status:
      deletedExternally ? "" :
      saved === false
        ? "本地暂存失败，请勿关闭页面"
        : saved
          ? "已暂存到本地，尚未保存工作稿"
          : "",
  }
}
export function clearDraftBackups(id: string) {
  const markdown = buildLocalDraftKey(id, "markdown")
  const board = buildLocalDraftKey(id, "board")
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(markdown) || key.startsWith(board))
        localStorage.removeItem(key)
    }
    return true
  } catch {
    return false
  }
}

export function clearBackup(id: string, kind: "markdown" | "board") {
  try {
    localStorage.removeItem(buildLocalDraftKey(id, kind) + writer)
  } catch {}
}

export function useSessionDraft<T>(name: string, empty: T) {
  const [state, set] = useState<T>(() => {
    try {
      const saved = sessionStorage.getItem(name)
      if (saved) return JSON.parse(saved)
    } catch {
      // SSR 或浏览器禁用存储时继续使用内存草稿。
    }
    return empty
  })
  const [failed, fail] = useState(false)
  useEffect(() => {
    try {
      sessionStorage.setItem(name, JSON.stringify(state))
      queueMicrotask(() => fail(false))
    } catch {
      queueMicrotask(() => fail(true))
    }
  }, [name, state])
  return [state, set, failed] as const
}
