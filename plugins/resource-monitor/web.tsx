import { useCallback, useEffect, useRef, useState, type ChangeEvent, type CSSProperties } from "react"
import type { PluginWebModule, PluginWebSDK } from "@moon/plugin-sdk"
import { createSnippetPage } from "./snippet-page"
import "./scope.css"

type Media = { src: string; kind: "image" | "strip"; frames?: number; fps?: number; loop?: boolean }
type Action = { id: string; name: string; group: string; media: Media; sound?: string; prompt?: string; available: boolean }
type Pack = {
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
type Catalog = { packs: Pack[]; issues: { id: string; message: string }[] }
type Position = {
  monitorId: string
  anchorX: number
  anchorY: number
  dockSide: "left" | "right"
  dockMode: "edge" | "free"
}
type Overlay = {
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
type Preferences = { overlay: Overlay }

const standardGroups = [
  { id: "idle", label: "待机" },
  { id: "work", label: "工作" },
  { id: "feedback", label: "状态反馈" },
  { id: "interaction", label: "互动" },
] as const
const groupAliases = new Map([["status", "feedback"]])
const errorText = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试。"

export default function createPlugin(sdk: PluginWebSDK): PluginWebModule {
  const {
    Alert,
    AlertDescription,
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Switch,
    Textarea,
  } = sdk.ui
  const SnippetPage = createSnippetPage(sdk)

  function useData<T>(load: (signal: AbortSignal) => Promise<T>) {
    const [version, setVersion] = useState(0)
    const [result, setResult] = useState<{ value?: T; error?: string }>({})
    useEffect(() => {
      const controller = new AbortController()
      void load(controller.signal).then(
        (value) => { if (!controller.signal.aborted) setResult({ value }) },
        (error) => { if (!controller.signal.aborted) setResult({ error: errorText(error) }) },
      )
      return () => controller.abort()
    }, [load, version])
    const refresh = useCallback(() => setVersion((number) => number + 1), [])
    return { ...result, refresh }
  }

  const loadSettings = (signal: AbortSignal) =>
    sdk.call<Preferences>("prefsGet", {}, undefined, signal)
  const loadCharacters = async (signal: AbortSignal) => {
    const [catalog, prefs] = await Promise.all([
      sdk.call<Catalog>("characterList", {}, undefined, signal),
      loadSettings(signal),
    ])
    return { catalog, prefs }
  }
  const getMedia = async (id: string, path: string, signal: AbortSignal) =>
    (await sdk.call<{ url: string }>("characterMedia", { id, path }, undefined, signal)).url

  function Asset({ pack, media, play }: { pack: Pack; media: Media; play?: boolean }) {
    const [result, setResult] = useState<{ path: string; url?: string }>({ path: "" })
    const [broken, setBroken] = useState(false)
    useEffect(() => {
      const controller = new AbortController()
      void getMedia(pack.id, media.src, controller.signal).then(
        (url) => { if (!controller.signal.aborted) setResult({ path: media.src, url }) },
        () => { if (!controller.signal.aborted) setResult({ path: media.src }) },
      )
      return () => controller.abort()
    }, [pack.id, media.src])
    const frames = media.frames ?? 1
    const steps = media.loop === false ? frames - 1 : frames
    const geometry = { aspectRatio: pack.naturalSize.width / pack.naturalSize.height }
    return (
      <div className="relative w-full overflow-hidden" style={geometry} aria-hidden="true">
        {result.path === media.src && result.url && !broken ? (
          <img
            data-playing={play && frames > 1 ? "" : undefined}
            className="moon-pet-preview-strip block h-full max-w-none"
            alt=""
            draggable={false}
            src={result.url}
            onError={() => setBroken(true)}
            style={{
              width: `${frames * 100}%`,
              "--pet-strip-steps": Math.max(1, steps),
              "--pet-strip-end": `-${100 * steps / frames}%`,
              "--pet-strip-duration": `${steps / (media.fps ?? 1)}s`,
              "--pet-strip-repeat": media.loop === false ? "1" : "infinite",
            } as CSSProperties}
          />
        ) : result.path === media.src ? (
          <span className="absolute inset-0 grid place-items-center text-xs text-muted-foreground">不可用</span>
        ) : (
          <span className="absolute inset-0 grid place-items-center text-xs text-muted-foreground">加载中</span>
        )}
      </div>
    )
  }

  function Feedback({ children }: { children: string }) {
    return <Alert><AlertDescription>{children}</AlertDescription></Alert>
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

  function SettingsRow({ label, children }: { label: string; children: React.ReactNode }) {
    return (
      <div className="flex min-h-12 items-center justify-between gap-4 px-4 py-2.5">
        <span className="text-sm font-medium text-foreground">{label}</span>
        <div className="flex shrink-0 items-center gap-3">{children}</div>
      </div>
    )
  }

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

  function SettingsPage() {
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
    if (!settings.value) return <p role="status" className="text-sm text-muted-foreground">正在读取设置…</p>
    return <SettingsForm initial={settings.value.overlay} />
  }

  function UploadButton({ label, accept, disabled, upload }: {
    label: string; accept: string; disabled: boolean; upload: (file: File) => void
  }) {
    const input = useRef<HTMLInputElement>(null)
    return <>
      <Button size="sm" variant="outline" className="h-7 px-2.5 text-xs" disabled={disabled} onClick={() => input.current?.click()}>
        {label}
      </Button>
      <input ref={input} type="file" accept={accept} className="hidden" onChange={(event) => {
        const file = event.target.files?.[0]
        event.target.value = ""
        if (file) upload(file)
      }} />
    </>
  }

  function CharacterForm({ pack, copy, close, saved }: {
    pack?: Pack; copy: boolean; close: () => void; saved: (id: string) => void
  }) {
    const [id, setId] = useState(pack ? copy ? pack.id.slice(0, 59) + "-copy" : pack.id : "")
    const [name, setName] = useState(pack ? copy ? pack.name.slice(0, 77) + "副本" : pack.name : "")
    const [stylePrompt, setStylePrompt] = useState(pack?.stylePrompt ?? "")
    const [width, setWidth] = useState(512)
    const [height, setHeight] = useState(512)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState("")
    return (
      <form className="grid max-w-xl gap-4 rounded-xl border bg-card p-4" onSubmit={async (event) => {
        event.preventDefault()
        setBusy(true)
        setError("")
        try {
          await sdk.call("characterSave", {
            id, name: name.trim(), stylePrompt, mode: pack && !copy ? "edit" : "create",
            ...(copy && pack && { copyFrom: pack.id }),
            ...(!pack && { naturalSize: { width, height } }),
          })
          saved(id)
        } catch (e) {
          setError(errorText(e))
        } finally {
          setBusy(false)
        }
      }}>
        <h3 className="text-sm font-semibold">{copy ? "复制角色" : pack ? "编辑角色" : "新建角色"}</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1.5 text-xs font-medium">
            角色 ID
            <Input className="h-8 text-sm" value={id} required pattern="[a-z0-9][a-z0-9-]{0,63}" readOnly={!!pack && !copy}
              onChange={(event: ChangeEvent<HTMLInputElement>) => setId(event.target.value)} />
          </label>
          <label className="grid gap-1.5 text-xs font-medium">
            角色名称
            <Input className="h-8 text-sm" value={name} required maxLength={80}
              onChange={(event: ChangeEvent<HTMLInputElement>) => setName(event.target.value)} />
          </label>
        </div>
        {!pack && (
          <div className="grid grid-cols-2 gap-3">
            <label className="grid gap-1.5 text-xs font-medium">
              画布宽度
              <Input className="h-8 text-sm" type="number" min={32} max={1536} value={width}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setWidth(Number(event.target.value))} />
            </label>
            <label className="grid gap-1.5 text-xs font-medium">
              画布高度
              <Input className="h-8 text-sm" type="number" min={32} max={1536} value={height}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setHeight(Number(event.target.value))} />
            </label>
          </div>
        )}
        <label className="grid gap-1.5 text-xs font-medium">
          角色画风提示词
          <Textarea
            className="min-h-24 resize-y font-normal"
            value={stylePrompt}
            maxLength={4000}
            onChange={(event) => setStylePrompt(event.target.value)}
          />
        </label>
        {error && <Feedback>{error}</Feedback>}
        <div className="flex gap-2">
          <Button size="sm" className="h-8" type="submit" disabled={busy}>保存</Button>
          <Button size="sm" className="h-8" type="button" variant="outline" onClick={close}>取消</Button>
        </div>
      </form>
    )
  }

  async function copyImage(url: string) {
    const png = async () => {
      const bitmap = await createImageBitmap(await (await fetch(url)).blob())
      try {
        const canvas = document.createElement("canvas")
        canvas.width = bitmap.width
        canvas.height = bitmap.height
        const context = canvas.getContext("2d")
        if (!context) throw new Error("无法读取三视图。")
        context.drawImage(bitmap, 0, 0)
        return await new Promise<Blob>((resolve, reject) => canvas.toBlob(
          (result) => result ? resolve(result) : reject(new Error("无法转换三视图。")), "image/png",
        ))
      } finally { bitmap.close() }
    }
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png() })])
  }

  function ReferenceImage({ id, path, index, report }: {
    id: string; path: string; index: number; report: (message: string) => void
  }) {
    const [url, setUrl] = useState("")
    const [failed, setFailed] = useState(false)
    useEffect(() => {
      const controller = new AbortController()
      void getMedia(id, path, controller.signal).then(setUrl, () => {
        if (!controller.signal.aborted) setFailed(true)
      })
      return () => controller.abort()
    }, [id, path])
    return (
      <>
        <div className="grid h-28 place-items-center overflow-hidden rounded-lg bg-muted/35 p-1">
          {url ? (
            <img src={url} alt={`三视图 ${index + 1}`} className="h-full w-full object-contain" />
          ) : (
            <span className="text-xs text-muted-foreground">{failed ? "读取失败" : "加载中…"}</span>
          )}
        </div>
        <Button size="sm" variant="outline" className="h-7 px-2.5 text-xs" disabled={!url} onClick={() => {
          void copyImage(url).then(() => report("已复制三视图。"), (error) => report(errorText(error)))
        }}>
          复制
        </Button>
      </>
    )
  }

  function CharacterDetail({ pack, active, apply }: {
    pack: Pack; active: boolean; apply: () => Promise<void>
  }) {
    const [selected, setSelected] = useState<{ id: string; play: number }>()
    const selectedAction = pack.actions.find((action) => action.id === selected?.id)
    const [soundEnabled, setSoundEnabled] = useState(false)
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState("")
    const [promptPreview, setPromptPreview] = useState<{ title: string; text: string }>()
    const [promptOpen, setPromptOpen] = useState(false)
    const playing = useRef<{ audio?: HTMLAudioElement; controller?: AbortController }>({})
    function silence() {
      playing.current.controller?.abort()
      playing.current.audio?.pause()
      playing.current = {}
    }
    useEffect(() => silence, [])

    function preview(action: Action) {
      setSelected({ id: action.id, play: (selected?.play ?? 0) + 1 })
      silence()
      setMessage("")
      if (soundEnabled && action.sound) {
        const controller = new AbortController()
        playing.current.controller = controller
        void getMedia(pack.id, action.sound, controller.signal).then(async (url) => {
          if (controller.signal.aborted) return
          const audio = new Audio(url)
          playing.current.audio = audio
          await audio.play()
        }).catch(() => { if (!controller.signal.aborted) setMessage("无法播放该动作的音效。") })
      }
    }
    async function upload(file: File, kind: "reference" | "action" | "sound", details: { actionId?: string; referenceIndex?: number } = {}) {
      setBusy(true)
      setMessage("")
      try {
        if (file.size > 2 * 1024 * 1024) throw new Error("素材最大支持 2 MiB。")
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "")
          reader.onerror = () => reject(reader.error)
          reader.readAsDataURL(file)
        })
        const result = await sdk.call<{warning?: string}>("characterUploadAsset", {
          id: pack.id, kind, ...details, data, extension: file.name.split(".").pop()?.toLowerCase(),
        })
        silence()
        setMessage(result.warning ?? "素材已更新。")
      } catch (error) {
        setMessage(errorText(error))
      } finally { setBusy(false) }
    }
    function buildPrompt(action: Action) {
      const frames = action.media.frames ?? 1
      const { width, height } = pack.naturalSize
      return [pack.stylePrompt, action.prompt || `生成「${action.name}」状态的角色素材。`,
        `保持角色三视图中的颜色、服饰、比例与落点。导出透明背景 PNG 或 WebP，无文字和水印。画布 ${width * frames}×${height} 像素。`,
        frames > 1 ? `由左至右排列 ${frames} 帧，每帧 ${width}×${height} 像素，保持锚点一致。` : "",
      ].filter(Boolean).join("\n\n")
    }
    async function copyPromptText(text: string) {
      try {
        await navigator.clipboard.writeText(text)
        setMessage("已复制生图提示词。")
      } catch (error) { setMessage(errorText(error)) }
    }
    const applySelection = async () => {
      setBusy(true)
      setMessage("")
      try {
        await apply()
        setMessage("已应用到桌面浮窗。")
      } catch (error) {
        setMessage(errorText(error))
      } finally {
        setBusy(false)
      }
    }
    const previewMedia = pack.actions.find((action) => action.media.src === pack.preview)?.media ??
      { kind: "image" as const, src: pack.preview }
    const byGroup = new Map<string, Action[]>(
      standardGroups.map(({ id }) => [id, []])
    )
    for (const action of pack.actions) {
      const key = groupAliases.get(action.group) ?? action.group
      byGroup.set(key, [...(byGroup.get(key) ?? []), action])
    }
    const groupLabels = new Map<string, string>(
      standardGroups.map(({ id, label }) => [id, label])
    )
    return (
      <section className="grid min-w-0 gap-6">
        <div className="flex flex-col gap-4 rounded-xl border bg-card p-4 sm:flex-row sm:items-center">
          <div className="grid size-32 shrink-0 place-items-center overflow-hidden rounded-lg border bg-muted/35 p-2">
            <Asset key={selected?.play ?? "preview"} pack={pack} media={selectedAction?.media ?? previewMedia} play={!!selected} />
          </div>
          <div className="grid min-w-0 flex-1 gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-base font-semibold break-words">{pack.name}</h2>
              {active && (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                  <span className="size-1.5 rounded-full bg-current" />
                  使用中
                </span>
              )}
              {selectedAction && (
                <span className="text-xs text-muted-foreground">· {selectedAction.name}</span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-4">
              {!active && (
                <Button size="sm" className="h-8" disabled={busy || pack.ready === false} onClick={() => void applySelection()}>
                  {busy ? "应用中…" : "应用到浮窗"}
                </Button>
              )}
              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                <Switch checked={soundEnabled} onCheckedChange={(on: boolean) => { silence(); setSoundEnabled(on) }} />
                预览音效
              </label>
            </div>
            {pack.ready === false && <p className="text-xs text-muted-foreground">上传待机素材后可应用。</p>}
            {message && <p role="status" className="text-xs text-muted-foreground break-words">{message}</p>}
          </div>
        </div>

        <section className="grid gap-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-medium text-muted-foreground">三视图基准</h3>
            {!pack.builtin && (pack.referenceSheets?.length ?? 0) < 8 && (
              <UploadButton label="上传基准图" accept=".png,.webp" disabled={busy} upload={(file) => void upload(file, "reference")} />
            )}
          </div>
          {pack.referenceSheets?.length ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {pack.referenceSheets.map((path, index) => (
                <div key={path} className="grid gap-2 rounded-xl border bg-card p-2.5">
                  <ReferenceImage id={pack.id} path={path} index={index} report={setMessage} />
                  {!pack.builtin && (
                    <UploadButton label="替换" accept=".png,.webp" disabled={busy}
                      upload={(file) => void upload(file, "reference", { referenceIndex: index })} />
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="rounded-xl border border-dashed py-6 text-center text-xs text-muted-foreground">暂无基准图</p>
          )}
        </section>

        {[...byGroup].map(([groupId, actions]) => (
          <section key={groupId} className="grid gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">{groupLabels.get(groupId) ?? groupId}</h3>
            {actions.length === 0 ? (
              <p className="rounded-xl border border-dashed py-5 text-center text-xs text-muted-foreground">该状态组暂无动作素材</p>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(min(10.5rem,100%),1fr))] gap-3">
                {actions.map((action) => (
                  <div key={action.id} className="flex flex-col gap-2 rounded-xl border bg-card p-2.5">
                    <button
                      type="button"
                      disabled={!action.available}
                      className={`grid cursor-pointer place-items-center gap-2 rounded-lg border bg-muted/30 p-2 text-left transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-default disabled:opacity-50 ${
                        selectedAction?.id === action.id ? "border-primary bg-muted/50" : "border-transparent"
                      }`}
                      aria-pressed={selectedAction?.id === action.id}
                      onClick={() => preview(action)}
                    >
                      {action.available ? (
                        <div className="w-full max-w-24">
                          <Asset pack={pack} media={action.media} />
                        </div>
                      ) : (
                        <div className="grid h-20 w-full place-items-center text-xs text-muted-foreground">缺失</div>
                      )}
                    </button>
                    <span className="truncate text-xs font-medium">{action.name}</span>
                    <div className="mt-auto flex flex-wrap gap-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        onClick={() => {
                          setPromptPreview({ title: action.name, text: buildPrompt(action) })
                          setPromptOpen(true)
                        }}
                      >
                        提示词
                      </Button>
                      {!pack.builtin && (
                        <>
                          <UploadButton label="换图" accept=".png,.webp" disabled={busy}
                            upload={(file) => void upload(file, "action", { actionId: action.id })} />
                          <UploadButton label="音效" accept=".wav" disabled={busy}
                            upload={(file) => void upload(file, "sound", { actionId: action.id })} />
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        ))}

        <Dialog open={promptOpen} onOpenChange={setPromptOpen}>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>生图提示词 · {promptPreview?.title}</DialogTitle>
            </DialogHeader>
            <pre className="max-h-80 overflow-y-auto rounded-lg border bg-muted/40 p-3 font-sans text-xs leading-relaxed whitespace-pre-wrap text-foreground select-all">
              {promptPreview?.text}
            </pre>
            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => setPromptOpen(false)}>关闭</Button>
              <Button
                size="sm"
                onClick={() => {
                  if (!promptPreview) return
                  void copyPromptText(promptPreview.text)
                  setPromptOpen(false)
                }}
              >
                复制提示词
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </section>
    )
  }

  function CharacterPage() {
    const data = useData(loadCharacters)
    const [selected, setSelected] = useState<string>()
    const [form, setForm] = useState<"new" | "copy" | "edit">()
    const refresh = data.refresh
    const [warning, setWarning] = useState("")
    useEffect(() => sdk.onEvent?.("characters.updated", (payload) => {
      setWarning(payload && typeof payload === "object" && "warning" in payload &&
        typeof payload.warning === "string" ? payload.warning : "")
      refresh()
    }), [refresh])
    const [preferences, setPreferences] = useState<Preferences>()
    useEffect(() => sdk.onEvent?.("prefs.updated", (payload) => {
      if (payload && typeof payload === "object" && "overlay" in payload)
        setPreferences(payload as Preferences)
    }), [])

    if (data.error) {
      return (
        <div className="grid gap-3">
          <Feedback>{data.error}</Feedback>
          <div><Button size="sm" variant="outline" className="h-8" onClick={data.refresh}>重试</Button></div>
        </div>
      )
    }
    if (!data.value) return <p role="status" className="text-sm text-muted-foreground">正在读取角色…</p>
    const { catalog, prefs } = data.value
    const current = (preferences ?? prefs).overlay
    const pack = catalog.packs.find((item) => item.id === selected) ??
      catalog.packs.find((item) => item.id === current.activeCharacterId) ?? catalog.packs[0]

    return (
      <div className="grid min-w-0 gap-5">
        {warning && <Feedback>{warning}</Feedback>}
        {catalog.issues.length > 0 && <Feedback>{catalog.issues.map((item) => `${item.id}：${item.message}`).join("；")}</Feedback>}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex min-h-8 flex-wrap items-center gap-1 rounded-lg border bg-muted/50 p-0.5" role="tablist" aria-label="角色列表">
            {catalog.packs.map((item) => {
              const isSelected = pack?.id === item.id && !form
              const isUsing = current.entryMode === "pet" && current.activeCharacterId === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => { setSelected(item.id); setForm(undefined) }}
                  className={`inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors ${
                    isSelected ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {isUsing && <span className="size-1.5 rounded-full bg-emerald-500" />}
                  <span>{item.name}</span>
                </button>
              )
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" className="h-8" onClick={() => setForm("new")}>新建</Button>
            {pack && <Button size="sm" variant="outline" className="h-8" onClick={() => setForm("copy")}>复制</Button>}
            {pack && !pack.builtin && <Button size="sm" variant="outline" className="h-8" onClick={() => setForm("edit")}>编辑</Button>}
            <Button size="sm" variant="outline" className="h-8" onClick={() => { setPreferences(undefined); data.refresh() }}>刷新</Button>
          </div>
        </div>

        {form ? (
          <CharacterForm
            key={form + (pack?.id ?? "")}
            pack={form === "new" ? undefined : pack}
            copy={form === "copy"}
            close={() => setForm(undefined)}
            saved={(id) => {
              setSelected(id)
              setForm(undefined)
              data.refresh()
            }}
          />
        ) : pack ? (
          <CharacterDetail
            key={pack.id}
            pack={pack}
            active={current.entryMode === "pet" && current.activeCharacterId === pack.id}
            apply={async () => { setPreferences(await sdk.call<Preferences>("characterApply", { id: pack.id })); setWarning("") }}
          />
        ) : (
          <p role="status" className="rounded-xl border border-dashed py-8 text-center text-sm text-muted-foreground">
            暂无可用角色
          </p>
        )}
      </div>
    )
  }

  return {
    apiVersion: 1,
    id: "resource-monitor",
    pages: [
      { id: "pet-settings", component: SettingsPage },
      { id: "pet-characters", component: CharacterPage },
      { id: "pet-snippets", component: SnippetPage },
    ],
  }
}
