import { useEffect, useRef, useState } from "react"
import type { Item } from "./model"
import { statusOf } from "./creation"

function changedInputs(a: Item, b: Item) {
  return JSON.stringify(a.fields) !== JSON.stringify(b.fields) ||
    JSON.stringify(a.photos) !== JSON.stringify(b.photos)
}

function changedMeta(a: Item, b: Item) {
  const link = (item: Item) => item.meta?.conversation ?? item.fields.conversation ?? ""
  return a.name !== b.name || link(a) !== link(b)
}

// Only keep a snapshot while editing. Clean sessions follow the latest revision.
export function useStudioSession(allRuns: Item[], draft: Item, draftTick: number) {
  const hasInitialDraft = Boolean(
    draft.name.trim() || draft.photos.length || draft.fields.prompt?.trim()
  )

  const [activeRunId, selectRun] = useState<string | null>(() => {
    const [key, hashId] =
      typeof window !== "undefined"
        ? window.location.hash.slice(1).split("/")
        : ["", ""]
    if (key === "studio" && hashId) return hashId
    if (hasInitialDraft) return null
    const pending = allRuns.find((r) =>
      ["待执行", "已导出", "待选片"].includes(statusOf(r))
    )
    return (pending || allRuns[0])?.id ?? null
  })

  const [edit, setEdit] = useState<{ base: Item; value: Item } | null>(null)
  const latest = allRuns.find((r) => r.id === activeRunId)
  const base = edit?.base ?? latest ?? null
  const runDraft = edit?.value ?? base
  const inputsDirty = !!edit && changedInputs(edit.base, edit.value)
  const metaDirty = !!edit && changedMeta(edit.base, edit.value)
  const dirty = inputsDirty || metaDirty
  const conflict = dirty && (base?.rev !== latest?.rev || base?.updated !== latest?.updated)
  const activeRun = dirty ? base : latest ?? null
  function setRunDraft(value: Item | null) {
    setEdit(base && value && (changedInputs(base, value) || changedMeta(base, value))
      ? { base, value } : null)
  }
  function resetSession(id: string | null) {
    setEdit(null)
    selectRun(id)
  }
  function switchRun(id: string | null) {
    if (id && id === activeRunId) return true
    if (dirty && !window.confirm("放弃当前任务未保存的修改？")) return false
    resetSession(id)
    return true
  }
  // Workbench guards hash changes and navigation via data-image-edited.
  const prevDraftTick = useRef(draftTick)
  useEffect(() => {
    if (draftTick !== prevDraftTick.current) {
      prevDraftTick.current = draftTick
      resetSession(null)
    }
  }, [draftTick])

  useEffect(() => {
    if (typeof window === "undefined") return
    const currentHash = window.location.hash
    if (currentHash && !currentHash.startsWith("#studio")) return
    const targetHash = activeRunId ? `#studio/${activeRunId}` : "#studio"
    if (currentHash !== targetHash) {
      window.history.replaceState(
        null,
        "",
        window.location.pathname + window.location.search + targetHash
      )
    }
  }, [activeRunId])

  useEffect(() => {
    if (typeof window === "undefined") return
    const onHash = () => {
      const [key, hashId] = window.location.hash.slice(1).split("/")
      if (key === "studio") {
        const nextId = hashId || null
        if (nextId !== activeRunId) resetSession(nextId)
      }
    }
    window.addEventListener("hashchange", onHash)
    return () => window.removeEventListener("hashchange", onHash)
  }, [activeRunId])

  return {
    activeRun, activeRunId, runDraft: dirty ? runDraft : activeRun,
    setRunDraft, switchRun, resetSession, inputsDirty, metaDirty, conflict,
  }
}
