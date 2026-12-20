import { watch } from "node:fs"
import type { Root } from "@/creator/model"
import { checked, invalidate } from "./files"

// Change events contain no paths or file contents. Re-read through the normal root gate.
const active = new Map<
  string,
  {
    listeners: Set<() => void>
    closed: Set<() => void>
    stop: () => void
    close: () => void
  }
>()
export async function events(root: Root, signal: AbortSignal) {
  let group = active.get(root.rootId)
  if (!group) {
    const path = await checked(root, "")
    group = active.get(root.rootId)
    if (!group) {
      const watcher = watch(path, { recursive: true, persistent: false })
      const listeners = new Set<() => void>()
      const closed = new Set<() => void>()
      let timer: ReturnType<typeof setTimeout>
      const close = () => {
        clearTimeout(timer)
        watcher.close()
        active.delete(root.rootId)
      }
      group = {
        listeners,
        close,
        stop: () => {
          for (const cb of [...closed]) cb()
        },
        closed,
      }
      const current = group
      watcher.on("change", () => {
        invalidate()
        clearTimeout(timer)
        timer = setTimeout(() => {
          invalidate()
          for (const cb of listeners) cb()
        }, 350)
      })
      watcher.on("error", current.stop)
      active.set(root.rootId, current)
    }
  }
  const pool = group
  let dispose: () => void = () => {}
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder()
      let closed = false
      const send = (event: string) => {
        if (!closed) controller.enqueue(encoder.encode(event + "\n\n"))
      }
      const heartbeat = setInterval(() => send(": keepalive"), 25000)
      dispose = () => {
        if (closed) return
        closed = true
        pool.listeners.delete(refresh)
        pool.closed.delete(stop)
        if (!pool.listeners.size) pool.close()
        clearInterval(heartbeat)
        signal.removeEventListener("abort", stop)
      }
      function stop() {
        if (closed) return
        dispose()
        controller.close()
      }
      const refresh = () => send("data: changed")
      pool.listeners.add(refresh)
      pool.closed.add(stop)
      signal.addEventListener("abort", stop, { once: true })
      if (signal.aborted) stop()
      else send(": watching")
    },
    cancel() {
      dispose()
    },
  })
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-store, no-transform",
    },
  })
}
