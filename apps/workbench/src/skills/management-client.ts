export async function callManagement<T>(
  operation: string,
  input: object = {},
  signal?: AbortSignal
): Promise<T> {
  const response = await fetch(
    "/api/skill-management/" + encodeURIComponent(operation),
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
      signal,
      cache: "no-store",
    }
  )
  const result = await response.json()
  if (!response.ok)
    throw Object.assign(new Error(result.error || "技能库请求失败。"), {
      code: result.code,
    })
  return result.value
}

export async function openLocalPath(path: string): Promise<void> {
  const response = await fetch("/api/skill-management/open-path", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path }),
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(result.error || "无法打开目录。")
  if (result.value?.fallback)
    window.alert("目标目录不存在或不可用，已打开父目录：" + result.value.opened)
}

export async function pickLocalSource(
  kind: "folder" | "archive"
): Promise<string | null> {
  const response = await fetch("/api/skill-management/local-pick", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind }),
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(result.error || "无法打开选择器。")
  return result.value?.path ?? null
}
