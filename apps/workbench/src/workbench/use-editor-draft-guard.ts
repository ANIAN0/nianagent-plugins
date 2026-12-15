"use client"

import { useEffect } from "react"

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

export function buildLocalDraftKey(
  draftId: string,
  versionId: string | undefined,
  kind: "markdown" | "board"
) {
  return `moon-notes-draft:${kind}:${draftId}:${versionId ?? "initial"}`
}

export function readLocalDraft<T>(key: string): T | null {
  if (typeof window === "undefined") return null
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return null
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

export function writeLocalDraft<T>(key: string, value: T): void {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // 忽略容量或隐私模式限制
  }
}

export function clearLocalDraft(key: string): void {
  if (typeof window === "undefined") return
  try {
    window.localStorage.removeItem(key)
  } catch {
    // ignore
  }
}
