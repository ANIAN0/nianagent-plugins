import { readRegisteredProjects } from "@moon/workbench-shared/project-registry.mjs"
import { readWorkspaceDocument } from "@moon/workbench-shared/workspace-document.mjs"
import type { CreatorProjects } from "@/creator/model"
import { getSharedCore, workbenchDataRoot } from "../core"

async function registry(signal?: AbortSignal) {
  return readRegisteredProjects(
    getSharedCore().projectDataRoot ?? workbenchDataRoot(),
    readWorkspaceDocument,
    signal
  )
}

export async function listCreatorProjects(
  signal?: AbortSignal
): Promise<CreatorProjects> {
  try {
    const projects = await registry(signal)
    return {
      available: true,
      items: projects.map(
        (p: {
          id: string
          name: string
          metadata?: { label?: string }
          available: boolean
        }) => ({
          projectId: p.id,
          name: p.metadata?.label || p.name,
          available: p.available,
        })
      ),
    }
  } catch (error) {
    signal?.throwIfAborted()
    return {
      available: false,
      items: [],
      error: error instanceof Error ? error.message : "项目名录读取失败",
    }
  }
}

export async function legacyProjectId(id: string): Promise<string> {
  // Keep an unresolved reference visible and removable if the registry is offline.
  try {
    const projects = await registry()
    return (
      projects.find((p: { id: string }) => p.id === id)?.id ??
      projects.find((p: { aliases?: string[] }) => p.aliases?.includes(id))
        ?.id ??
      projects.find((p: { workspaceId?: string }) => p.workspaceId === id)
        ?.id ??
      id
    )
  } catch {
    return id
  }
}
