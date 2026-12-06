import { channel } from "node:diagnostics_channel"
import type { IncomingMessage, ServerResponse } from "node:http"

const state = process as NodeJS.Process & { moonWorkbenchWrites?: Set<ServerResponse> }

export function trackWorkbenchRequests() {
  if (state.moonWorkbenchWrites) return
  const writes = new Set<ServerResponse>()
  state.moonWorkbenchWrites = writes
  channel("http.server.request.start").subscribe(message => {
    const { request, response } = message as { request: IncomingMessage; response: ServerResponse }
    if (!request.url?.startsWith("/api/") || ["GET", "HEAD", "OPTIONS"].includes(request.method ?? "")) return
    writes.add(response)
    response.once("close", () => writes.delete(response))
  })
}

export function activeWorkbenchWrites() {
  return state.moonWorkbenchWrites?.size ?? null
}
