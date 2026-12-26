import { useEffect, useRef, useState } from "react"
import type { PluginWebSDK } from "@moon/plugin-sdk"
import { createSharedPrimitives, errorText, useData } from "./shared"
import type { Overlay, Preferences } from "./types"

export function createSettingsPage(sdk: PluginWebSDK) {
  const { Button, Switch } = sdk.ui
  const { loadSettings, Feedback, Segmented, SettingsRow } = createSharedPrimitives(sdk)

  function SettingsForm({ initial }: { initial: Overlay }) {
    const [value, setValue] = useState(initial)
    const [error, setError] = useState("")

    useEffect(() => {
      return sdk.onEvent?.("prefs.updated", (payload) => {
        if (payload && typeof payload === "object" && "overlay" in payload) {
          setValue((payload as Preferences).overlay)
        }
      })
    }, [])

    const [saving, setSaving] = useState(false)
    const savingRef = useRef(false)
    async function patch(partial: Partial<Overlay>) {
      if (savingRef.current) return
      savingRef.current = true
      setSaving(true)
      setError("")
      try {
        const { overlay } = await sdk.call<Preferences>("prefsPatch", partial)
        setValue(overlay)
      } catch (reason) {
        setError(errorText(reason))
      } finally {
        savingRef.current = false
        setSaving(false)
      }
    }

    const dockMode: "free" | "edge" = value.position?.dockMode === "edge" ? "edge" : "free"

    return (
      <fieldset disabled={saving} className="grid w-full min-w-0 gap-5">
        {error && <Feedback>{error}</Feedback>}

        <section className="grid gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">外观与停放</h3>
          <div className="divide-y rounded-xl border bg-card">
            <SettingsRow label="浮窗形态">
              <Segmented
                value={value.entryMode}
                options={[
                  { value: "pet", label: "桌宠" },
                  { value: "button", label: "仅胶囊" },
                ]}
                onChange={(entryMode) => void patch({ entryMode })}
              />
            </SettingsRow>
            <SettingsRow label="停放方式">
              <Segmented
                value={dockMode}
                options={[
                  { value: "free", label: "自由停放" },
                  { value: "edge", label: "贴边吸附" },
                ]}
                onChange={(nextMode) =>
                  void patch({
                    position: {
                      monitorId: value.position?.monitorId ?? "",
                      anchorX: value.position?.anchorX ?? 0,
                      anchorY: value.position?.anchorY ?? 0,
                      dockSide: value.position?.dockSide ?? "right",
                      dockMode: nextMode,
                    },
                  })
                }
              />
            </SettingsRow>
            <SettingsRow label="桌宠大小">
              <Segmented
                value={value.size}
                options={[
                  { value: "sm", label: "小" },
                  { value: "md", label: "中" },
                  { value: "lg", label: "大" },
                ]}
                onChange={(size) => void patch({ size })}
              />
            </SettingsRow>
            <SettingsRow label="不透明度">
              <input
                aria-label="不透明度"
                className="w-32 accent-primary"
                type="range"
                min="0.2"
                max="1"
                step="0.05"
                value={value.opacity}
                onChange={(event) => void patch({ opacity: Number(event.target.value) })}
              />
              <span className="w-10 text-right text-xs text-muted-foreground tabular-nums">
                {Math.round(value.opacity * 100)}%
              </span>
            </SettingsRow>
          </div>
        </section>

        <section className="grid gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">互动与提醒</h3>
          <div className="divide-y rounded-xl border bg-card">
            <SettingsRow label="全屏时自动隐藏">
              <Switch
                checked={value.avoidFullscreen}
                onCheckedChange={(avoidFullscreen: boolean) => void patch({ avoidFullscreen })}
              />
            </SettingsRow>
            <SettingsRow label="打字句子气泡（全局）">
              <Switch
                checked={Boolean(value.typingBubble)}
                onCheckedChange={(typingBubble: boolean) => void patch({ typingBubble })}
              />
            </SettingsRow>
            <SettingsRow label="关闭浮窗气泡">
              <Switch
                checked={Boolean(value.muteBubbles)}
                onCheckedChange={(muteBubbles: boolean) => void patch({ muteBubbles })}
              />
            </SettingsRow>
            <SettingsRow label="关闭桌宠音效">
              <Switch
                checked={value.muteSounds}
                onCheckedChange={(muteSounds: boolean) => void patch({ muteSounds })}
              />
            </SettingsRow>
            <SettingsRow label="勿扰模式">
              <Switch
                checked={value.dnd}
                onCheckedChange={(dnd: boolean) => void patch({ dnd })}
              />
            </SettingsRow>
          </div>
        </section>

        <section className="grid gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">剪贴板</h3>
          <div className="divide-y rounded-xl border bg-card">
            <SettingsRow label="记录来源">
              <Segmented
                value={value.clipboardSource ?? "system"}
                options={[
                  { value: "system", label: "Windows 历史" },
                  { value: "local", label: "Moon 本地" },
                ]}
                onChange={(clipboardSource) => void patch({ clipboardSource })}
              />
            </SettingsRow>
            <SettingsRow label="本地保留上限">
              <input
                aria-label="本地保留上限"
                className="w-32 accent-primary"
                type="range"
                min={10}
                max={100}
                step={5}
                value={value.clipboardLimit ?? 50}
                onChange={(event) => void patch({ clipboardLimit: Number(event.target.value) })}
              />
              <span className="w-10 text-right text-xs text-muted-foreground tabular-nums">
                {value.clipboardLimit ?? 50} 条
              </span>
            </SettingsRow>
          </div>
        </section>
      </fieldset>
    )
  }

  return function SettingsPage() {
    const settings = useData(loadSettings)
    if (settings.error) {
      return (
        <div className="grid gap-3">
          <Feedback>{settings.error}</Feedback>
          <div>
            <Button size="sm" variant="outline" className="h-8" onClick={settings.refresh}>
              重试
            </Button>
          </div>
        </div>
      )
    }
    if (!settings.value) {
      return (
        <p role="status" className="text-sm text-muted-foreground">
          正在读取设置…
        </p>
      )
    }
    return <SettingsForm initial={settings.value.overlay} />
  }
}
