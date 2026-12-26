import type { Item, Photo } from "./model"

export type Workspace = {
  train?: (photos: Photo[]) => void
  items: Item[]
  open: (i: Item) => void
  openInStudio?: (runId: string) => void
  start: (i: Item) => void
  applyItem: (i: Item, p?: Photo) => void
  persist: (items: Item[], done?: () => void) => void
}

export type RegisteredProject = {
  projectId: string
  aliases: string[]
  name: string
  available: boolean
  label?: string
}

export type ProjectDirectory = {
  available: boolean
  items: RegisteredProject[]
  error?: string
}

export function resolveProjectId(id: string, projects: RegisteredProject[]) {
  return projects.find((p) => p.projectId === id)?.projectId
    ?? projects.find((p) => p.aliases.includes(id))?.projectId
    ?? id
}
