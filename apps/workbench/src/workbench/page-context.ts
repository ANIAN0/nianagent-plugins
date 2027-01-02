export function decodeMoonContext(
  raw: string | string[] | undefined
): Record<string, unknown> | null {
  if (typeof raw !== "string" || !raw.trim()) return null
  try {
    const bytes = Uint8Array.from(
      atob(raw.replaceAll("-", "+").replaceAll("_", "/")),
      (char) => char.charCodeAt(0)
    )
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export function readPageContext() {
  if (typeof window === "undefined") return null
  const params = new URLSearchParams(window.location.search)
  return decodeMoonContext(params.get("moonContext") ?? undefined)
}

export function readProjectId(): string {
  const context = readPageContext()
  const id = context?.projectId ?? context?.workspaceId
  return typeof id === "string" ? id.trim() : ""
}
