"use client"

import "./workspace.css"
import { useEffect, type ReactNode } from "react"

export default function SkillLayout({ children }: { children: ReactNode }) {
  useEffect(() => {
    try {
      const dark = localStorage.getItem("moon-notes-theme") === "dark"
      document.documentElement.classList.toggle("dark", dark)
      document.documentElement.classList.toggle("light", !dark)
    } catch {
      // Use the default theme when storage is unavailable.
    }
  }, [])
  return children
}
