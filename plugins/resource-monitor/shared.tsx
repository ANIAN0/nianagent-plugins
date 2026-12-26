import { useCallback, useEffect, useState, type ReactNode } from "react"
import type { PluginWebSDK } from "@moon/plugin-sdk"
import type { Preferences } from "./types"

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "操作失败，请重试。"

export function useData<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [version, setVersion] = useState(0)
  const [result, setResult] = useState<{ value?: T; error?: string }>({})
  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setResult({ value })
      },
      (error) => {
        if (!controller.signal.aborted) setResult({ error: errorText(error) })
      }
    )
    return () => controller.abort()
  }, [load, version])
  const refresh = useCallback(() => setVersion((number) => number + 1), [])
  return { ...result, refresh }
}

export function createSharedPrimitives(sdk: PluginWebSDK) {
  const { Alert, AlertDescription } = sdk.ui

  const loadSettings = (signal: AbortSignal) =>
    sdk.call<Preferences>("prefsGet", {}, undefined, signal)

  const getMedia = async (id: string, path: string, signal: AbortSignal) =>
    (await sdk.call<{ url: string }>("characterMedia", { id, path }, undefined, signal)).url

  function Feedback({ children }: { children: string }) {
    return (
      <Alert>
        <AlertDescription>{children}</AlertDescription>
      </Alert>
    )
  }

  function Segmented<T extends string>({
    value,
    options,
    disabled,
    onChange,
  }: {
    value: T
    options: readonly { value: T; label: string }[]
    disabled?: boolean
    onChange: (next: T) => void
  }) {
    return (
      <div className="inline-flex h-8 shrink-0 items-center rounded-lg border bg-muted/50 p-0.5">
        {options.map((option) => {
          const active = value === option.value
          return (
            <button
              key={option.value}
              type="button"
              disabled={disabled}
              aria-pressed={active}
              onClick={() => onChange(option.value)}
              className={`h-full cursor-pointer rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                active
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {option.label}
            </button>
          )
        })}
      </div>
    )
  }

  function SettingsRow({ label, children }: { label: string; children: ReactNode }) {
    return (
      <div className="flex min-h-12 items-center justify-between gap-4 px-4 py-2.5">
        <span className="text-sm font-medium text-foreground">{label}</span>
        <div className="flex shrink-0 items-center gap-3">{children}</div>
      </div>
    )
  }

  return {
    loadSettings,
    getMedia,
    Feedback,
    Segmented,
    SettingsRow,
  }
}
