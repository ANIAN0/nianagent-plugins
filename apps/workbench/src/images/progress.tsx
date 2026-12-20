import { createPortal } from "react-dom"
import { useSyncExternalStore } from "react"
import { Button } from "@/ui/button"
const jobs = new Map<AbortController, string>()
let view: [AbortController, string][] = []
const listeners = new Set<() => void>()
function update() {
  view = [...jobs]
  for (const cb of listeners) cb()
}
export async function progress<T>(
  label: string,
  action: (signal: AbortSignal, step: (text: string) => void) => Promise<T>
) {
  const c = new AbortController()
  function step(text: string) {
    c.signal.throwIfAborted()
    jobs.set(c, label + " " + text)
    update()
  }
  step("")
  try {
    return await action(c.signal, step)
  } catch (e) {
    if (c.signal.aborted) throw new Error("已停止，已完成的操作保留")
    throw e
  } finally {
    jobs.delete(c)
    update()
  }
}
export function Progress() {
  const active = useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    },
    () => view,
    () => view
  )
  if (!active.length || typeof document === "undefined") return null
  const target =
    Array.from(document.querySelectorAll('[role="dialog"]')).at(-1) ||
    document.body
  return createPortal(
    <aside
      role="status"
      className="fixed bottom-3 left-3 z-[9999] max-w-[calc(100vw-2rem)] rounded-lg border bg-popover p-2 wrap-anywhere shadow-lg"
    >
      {active.map(([c, text], i) => (
        <div key={i} className="flex items-center gap-2">
          {text}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => c.abort()}
          >
            停止
          </Button>
        </div>
      ))}
    </aside>,
    target
  )
}
