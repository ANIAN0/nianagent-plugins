import type { ResourceRef } from "@moon/workbench-shared/resource-ref.mjs"

export type Destination = "social" | "creator" | "images"
export type Transfer = {
  target: Destination
  action: "compose" | "attach"
  projectId?: string
  payload: { title: string; body: string; tags: string[] }
  resources: ResourceRef[]
}
export type Receipt = Pick<Transfer, "target" | "action"> & { id: string }
export function pendingId() {
  return typeof window === "undefined"
    ? ""
    : new URLSearchParams(window.location.search).get("handoff") || ""
}
export async function localRequest<T>(
  endpoint: string,
  body: unknown,
  signal?: AbortSignal
): Promise<T> {
  const response = await fetch("/api/workbench/" + endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
    redirect: "error",
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || "交付请求失败")
  return data
}
export async function sendTransfer(data: Transfer) {
  const { id } = await localRequest<Receipt>("handoff", {
    op: "create",
    ...data,
  })
  const url = "/" + data.target + "?handoff=" + encodeURIComponent(id)
  return url
}
export function receive(target: Destination, signal?: AbortSignal) {
  const receipt: Receipt = {
    target,
    id: pendingId(),
    action: target === "social" ? "compose" : "attach",
  }
  return localRequest<Transfer & Receipt>(
    "handoff",
    { op: "read", ...receipt },
    signal
  )
}
export async function confirmTransfer({ id, target, action }: Receipt) {
  await localRequest("handoff", { op: "confirm", id, target, action })
  if (pendingId() === id) {
    const url = new URL(location.href)
    url.searchParams.delete("handoff")
    history.replaceState(history.state, "", url)
    window.dispatchEvent(new Event("handoff-confirmed"))
  }
}
