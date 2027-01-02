"use client"

import {
  createContext,
  useCallback,
  useContext,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type SetStateAction,
} from "react"

type Snapshot = {
  fields: Map<string, unknown>
  listeners: Set<() => void>
}

// One cache per mounted workbench. Keep only navigation state, never API
// responses, download proofs or unconfirmed operations.
class ViewMemory {
  private snapshots = new Map<string, Snapshot>()
  private positions = new Map<string, number>()

  read<T>(scope: string, field: string, fallback: T): T {
    const fields = this.snapshots.get(scope)?.fields
    return fields?.has(field) ? (fields.get(field) as T) : fallback
  }

  private touch(scope: string) {
    const entry: Snapshot = this.snapshots.get(scope) ?? {
      fields: new Map(),
      listeners: new Set(),
    }
    this.snapshots.delete(scope)
    this.snapshots.set(scope, entry)
    return entry
  }

  private trim() {
    for (const [key, entry] of this.snapshots) {
      if (this.snapshots.size <= 64) break
      if (!entry.listeners.size) this.snapshots.delete(key)
    }
  }

  subscribe(scope: string, notify: () => void) {
    const entry = this.touch(scope)
    entry.listeners.add(notify)
    this.trim()
    return () => {
      entry.listeners.delete(notify)
      this.trim()
    }
  }

  write(scope: string, field: string, value: unknown) {
    const entry = this.touch(scope)
    entry.fields.set(field, value)
    this.trim()
    entry.listeners.forEach((notify) => notify())
  }

  restore(key: string, node: HTMLElement) {
    node.scrollTop = this.positions.get(key) ?? 0
    const remember = () => {
      this.positions.delete(key)
      this.positions.set(key, node.scrollTop)
      if (this.positions.size > 128) {
        const first = this.positions.keys().next()
        if (!first.done) this.positions.delete(first.value)
      }
    }
    node.addEventListener("scroll", remember, { passive: true })
    return () => node.removeEventListener("scroll", remember)
  }
}

const Memory = createContext<ViewMemory | null>(null)

export function ViewStateProvider({ children }: { children: ReactNode }) {
  const [memory] = useState(() => new ViewMemory())
  return <Memory.Provider value={memory}>{children}</Memory.Provider>
}

function useMemory() {
  const memory = useContext(Memory)
  if (!memory) throw new Error("缺少 Social 视图上下文")
  return memory
}

export function viewKey(...parts: unknown[]) {
  return JSON.stringify(parts)
}

export function useViewState<T>(scope: string, field: string, initial: T) {
  const memory = useMemory()
  const [fallback] = useState(() => initial)
  const subscribe = useCallback(
    (notify: () => void) => memory.subscribe(scope, notify),
    [memory, scope]
  )
  const read = useCallback(
    () => memory.read(scope, field, fallback),
    [memory, scope, field, fallback]
  )
  const value = useSyncExternalStore(subscribe, read, () => fallback)
  // Async receipts always update the selection that initiated the request.
  const set = useCallback(
    (next: SetStateAction<T>) => {
      const current = read()
      const updated = typeof next === "function"
        ? (next as (previous: T) => T)(current)
        : next
      if (!Object.is(current, updated)) memory.write(scope, field, updated)
    },
    [memory, scope, field, read]
  )
  return [value, set] as const
}

export function useListScroll(key: string, ready: boolean) {
  const memory = useMemory()
  return useCallback(
    (node: HTMLDivElement | null) => {
      if (node && ready) return memory.restore(key, node)
    },
    [memory, key, ready]
  )
}
