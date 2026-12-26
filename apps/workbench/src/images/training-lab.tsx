"use client"

import type { Item, Photo } from "./model"
import type { Workspace } from "./workspace-types"
import { Training } from "./training-page"

export type TrainingLabProps = Workspace & {
  catalog: Item[]
  focus: string
  problem: string
  busy: boolean
  incoming: Photo[]
  consume: () => void
}

export default function TrainingLab(props: TrainingLabProps) {
  return (
    <main className="ig-page">
      <Training {...props} />
    </main>
  )
}
