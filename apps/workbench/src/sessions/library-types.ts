export type LibraryView = "all" | "starred" | "hidden"
export interface LibraryItem {
  id: string
  title: string
  alias: string
  source: string
  project: string
  updated: string
  turns: number
  starred: number
  hidden: number
  preview: string
  revision?: string
  hit: number | null
  partial: number
}
export interface TranscriptMessage {
  ordinal: number
  turn: number
  role: string
  text: string
  timestamp: string
  clipped: number
  pinned: number
  tools?: { name: string; status: string }[]
  activity: number
}
export interface TranscriptPage {
  stale?: boolean
  staleRefreshing?: boolean
  relocated?: number
  missingHit?: boolean
  session: LibraryItem
  messages: TranscriptMessage[]
  next: number | null
  prompts: { ordinal: number; label: string }[]
  pins: number[]
  matches: number[]
  revision: string
  partialReason: string
}
export type LibraryEdit =
  | { field: "alias"; value: string }
  | { field: "starred" | "hidden"; value: boolean }
  | { field: "pin"; ordinal: number; value: boolean; revision: string }
