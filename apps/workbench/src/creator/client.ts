import type { CreatorProjects, Root } from "./model"

export function endpoint(
  command: string,
  root: Pick<Root, "rootId">,
  path: string
) {
  return (
    "/api/creator/" +
    command +
    "?" +
    new URLSearchParams({ rootId: root.rootId, path })
  )
}

export async function request<T>(
  command: string,
  root?: Pick<Root, "rootId">,
  path = "",
  data?: object
): Promise<T> {
  const url =
    root && !data ? endpoint(command, root, path) : "/api/creator/" + command
  const response = await fetch(url, {
    cache: "no-store",
    ...(data && {
      method: command === "rules" || command === "project" ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rootId: root?.rootId,
        ...(command !== "project" && { path }),
        ...data,
      }),
    }),
  })
  const result = await response.json().catch(() => {
    throw new Error("工作台响应异常，请刷新重试。")
  })
  if (!response.ok)
    throw Object.assign(new Error(result?.error || "操作失败，请重试。"), {
      status: response.status,
    })
  return result
}

export const listCreatorProjects = () => request<CreatorProjects>("projects")
export const bindCreatorProject = (root: Root, projectId: string | null) =>
  request<Root>("project", root, "", {
    projectId,
    expectedProjectId: root.projectId ?? null,
  })

export async function pickDirectory() {
  const result = await fetch("/api/plugins/creator-workbench/chooseDirectory", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  })
  const reply = await result.json()
  if (!result.ok || !reply?.result?.payload)
    throw new Error("请从 Moon 打开目录选择器，或直接输入本机绝对路径。")
  const { value } = JSON.parse(reply.result.payload)
  return value.cancelled ? "" : String(value.path)
}
export const message = (error: unknown) =>
  error instanceof Error ? error.message : "操作失败，请重试。"
