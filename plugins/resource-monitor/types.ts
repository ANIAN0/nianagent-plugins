export type Media = {
  src: string
  kind: "image" | "strip"
  frames?: number
  fps?: number
  loop?: boolean
}

export type Action = {
  id: string
  name: string
  group: string
  media: Media
  sound?: string
  prompt?: string
  available: boolean
}

export type Pack = {
  id: string
  name: string
  preview: string
  builtin: boolean
  ready: boolean
  stylePrompt: string
  referenceSheets: string[]
  naturalSize: { width: number; height: number }
  actions: Action[]
  stateMap: Record<string, string[]>
}

export type Catalog = {
  packs: Pack[]
  issues: { id: string; message: string }[]
}

export type Position = {
  monitorId: string
  anchorX: number
  anchorY: number
  dockSide: "left" | "right"
  dockMode: "edge" | "free"
}

export type Overlay = {
  entryMode: "button" | "pet"
  activeCharacterId: string
  position?: Position
  size: "sm" | "md" | "lg"
  opacity: number
  avoidFullscreen: boolean
  clipboardSource: "system" | "local"
  clipboardLimit: number
  muteBubbles: boolean
  muteSounds: boolean
  typingBubble: boolean
  dnd: boolean
}

export type Preferences = { overlay: Overlay }
