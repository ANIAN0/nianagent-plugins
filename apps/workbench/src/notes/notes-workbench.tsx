"use client"

import { useSyncExternalStore } from "react"
import { V2Workspace } from "./v2-workspace"

const subscribeLocation = (notify: () => void) => {
  window.addEventListener("hashchange", notify)
  return () => window.removeEventListener("hashchange", notify)
}
const getHash = () => window.location.hash

export function NotesWorkbench() {
  const location = useSyncExternalStore(subscribeLocation, getHash, () => "")

  return <V2Workspace key={location} />
}
