"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { cn } from "cn"
import { ArrowRight, RefreshCw } from "lucide-react"
import { Button, buttonVariants } from "@/ui/button"
import { useWorkbenchTheme } from "@/ui/workbench-shell"

export default function WorkbenchRootPage() {
  useWorkbenchTheme()
  const [modules, setModules] = useState<{ id: string; title: string }[]>()
  const [error, setError] = useState(false)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    fetch("/api/modules", { signal: controller.signal, cache: "no-store" })
      .then(response => {
        if (!response.ok) throw new Error()
        return response.json()
      })
      .then(items => { if (!controller.signal.aborted) setModules(items) })
      .catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [revision])

  const loading = !modules && !error

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-5 p-4 sm:p-8">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Moon 工作台</h1>
        <Button
          variant="ghost"
          size="sm"
          disabled={loading}
          onClick={() => {
            setError(false)
            setModules(undefined)
            setRevision(value => value + 1)
          }}
        >
          <RefreshCw aria-hidden className={loading ? "motion-safe:animate-spin" : ""} />
          {error ? "重试" : "刷新"}
        </Button>
      </header>
      <nav aria-label="工作台模块" aria-busy={loading} className="grid gap-2 sm:grid-cols-2 sm:gap-3">
        {modules?.map(({ id, title }) => (
          <Link
            key={id}
            href={`/${id}`}
            prefetch={false}
            className={cn(buttonVariants({ variant: "outline" }), "h-auto min-h-12 min-w-0 justify-between px-4 py-3 whitespace-normal")}
          >
            <span className="wrap-anywhere">{title}</span>
            <ArrowRight aria-hidden className="shrink-0 text-muted-foreground" />
          </Link>
        ))}
      </nav>
      {!modules?.length && (
        <p role="status" className="text-sm text-muted-foreground">
          {error ? "无法读取工作台模块。" : loading ? "正在读取模块…" : "当前没有启用工作台模块。"}
        </p>
      )}
    </main>
  )
}
