const normalizeSkillsApiPath = (path: string) => {
  if (path === "/api/skills" || path.startsWith("/api/skills/")) return path
  if (path.startsWith("/api/"))
    return `/api/skills/${path.slice("/api/".length)}`
  return path
}

export class SkillConflict extends Error {}
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json")
  }
  const res = await fetch(normalizeSkillsApiPath(path), {
    ...init,
    credentials: "same-origin",
    headers,
  })
  const data = await res.json().catch(() => ({}))
  if (res.status === 409)
    throw new SkillConflict(data.error || "请核对最新内容。")
  if (!res.ok) {
    throw new Error(
      (data as { error?: string }).error || `请求失败（${res.status}）`
    )
  }
  return data as T
}

export type SkillSummary = {
  id: string
  slug: string
  name: string
  description: string
  exportDir: string
  currentVersion: number
  revision: string
  draftRevision: number
  createdAt: string
  updatedAt: string
}

export type SkillBlock = {
  id: string
  skillId: string
  sortOrder: number
  heading: string
  content: string
  createdVersion: number
  createdAt: string
  updatedAt: string
}

export type SkillAsset = {
  id: string
  skillId: string
  relPath: string
  content: string
  updatedAt: string
}

export type SkillVersionSummary = {
  id: string
  skillId: string
  versionNumber: number
  summary: string
  createdBy: string
  createdAt: string
}

export type SkillRevision = {
  id: string
  skillId: string
  versionNumber: number
  action: string
  blockId: string | null
  actor: string
  reason: string
  beforeSnapshot: Record<string, unknown> | null
  afterSnapshot: Record<string, unknown> | null
  createdAt: string
}

export type SkillDetail = {
  skill: SkillSummary
  blocks: SkillBlock[]
  assets: SkillAsset[]
  versions: SkillVersionSummary[]
  compiledMd: string
  revisions: SkillRevision[]
}

export type BlockLineage = {
  blockId: string
  current: SkillBlock | null
  deleted: boolean
  createdAt: string
  createdVersion: number
  editCount: number
  revisions: SkillRevision[]
}

export type VersionCompare = {
  revision: string
  assetDiffs: {
    relPath: string
    from: string | null
    to: string | null
    status: "added" | "removed" | "modified" | "unchanged"
  }[]
  from: { versionNumber: number; label: string }
  to: { versionNumber: number; label: string }
  diffs: Array<{
    blockId: string
    status:
      | "added"
      | "removed"
      | "modified"
      | "moved"
      | "modified_and_moved"
      | "unchanged"
    from: (SkillBlock & { index: number }) | null
    to: (SkillBlock & { index: number }) | null
  }>
  revisions: SkillRevision[]
}

export type DraftInput = {
  slug: string
  name: string
  description: string
  reason: string
}

export async function createSkillDraft(payload: DraftInput) {
  try {
    const created = await api<SkillDetail>("/api/skills", {
      method: "POST",
      body: JSON.stringify(payload),
    })
    return { id: created.skill.id, created }
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    const { skills } = await api<{ skills: SkillSummary[] }>("/api/skills")
    const existing = skills.find(
      (item) => item.slug === payload.slug.toLowerCase()
    )
    if (!existing) throw error
    return { id: existing.id, created: undefined }
  }
}
