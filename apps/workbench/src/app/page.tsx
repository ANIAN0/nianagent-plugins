"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { Button } from "@/ui/button"

export default function WorkbenchRootPage() {
  const [modules, setModules] = useState<{ id: string; title: string }[]>()
  const [error, setError] = useState(false)
  useEffect(() => {
    if (window.location.hash.startsWith("#v2")) {
      window.location.replace(
        `/notes${window.location.search}${window.location.hash}`
      )
      return
    }
    const controller = new AbortController()
    fetch("/api/modules", { signal: controller.signal, cache: "no-store" })
      .then(response => {
        if (!response.ok) throw new Error()
        return response.json()
      })
      .then(setModules)
      .catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [])

  return (
    <main className="mx-auto flex w-full max-w-lg flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">Moon 工作台</h1>
      <nav aria-label="工作台模块" className="flex flex-wrap gap-3">
        {modules?.map(({ id, title }) => (
          <Button key={id} variant="outline" render={<Link href={`/${id}`} prefetch={false} />}>
            {title}
          </Button>
        ))}
        {error ? "无法读取模块，请刷新重试。" :
          !modules ? "正在读取模块…" : !modules.length ? "当前没有启用工作台模块。" : null}
      </nav>
    </main>
  )
}
