import { channel } from "node:diagnostics_channel"
import type { IncomingMessage, ServerResponse } from "node:http"

const state = process as NodeJS.Process & {
  moonWorkbenchWrites?: Map<ServerResponse, string>
  moonBackgroundWrites?: Map<string, number>
}

export function trackWorkbenchRequests() {
  if (state.moonWorkbenchWrites) return
  const writes = new Map<ServerResponse, string>()
  state.moonWorkbenchWrites = writes
  channel("http.server.request.start").subscribe((message) => {
    const { request, response } = message as {
      request: IncomingMessage
      response: ServerResponse
    }
    if (
      !request.url?.startsWith("/api/") ||
      ["GET", "HEAD", "OPTIONS"].includes(request.method ?? "")
    )
      return
    // Track the original route before Next rewrites it. Plugin RPC can itself
    // initiate a save, so it belongs to the global count only.
    const path = request.url.split("?")[0]
    // The Board client continuously renews this read-only POST long poll.
    if (path === "/api/board/changes") return
    writes.set(response, path)
    response.once("close", () => writes.delete(response))
  })
}

export function trackBackgroundWrite<T>(module: string, task: Promise<T>) {
  const writes = (state.moonBackgroundWrites ??= new Map<string, number>())
  writes.set(module, (writes.get(module) ?? 0) + 1)
  return task.finally(() => {
    const count = (writes.get(module) ?? 1) - 1
    if (count) writes.set(module, count)
    else writes.delete(module)
  })
}

export function activeWorkbenchWrites(modules: readonly {id: string}[], owner: (path: string) => {id: string} | undefined) {
  const requests = state.moonWorkbenchWrites
  if (!requests) return { activeWrites: null, moduleWrites: null }
  const moduleWrites = Object.fromEntries(modules.map(({ id }) => [id, 0]))
  let activeWrites = requests.size
  for (const path of requests.values()) {
    const module = owner(path)
    if (module) moduleWrites[module.id]++
  }
  for (const [id, count] of state.moonBackgroundWrites ?? []) {
    moduleWrites[id] = (moduleWrites[id] ?? 0) + count
    activeWrites += count
  }
  return { activeWrites, moduleWrites }
}
