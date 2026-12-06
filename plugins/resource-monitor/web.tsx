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
type Overlay = {
  entryMode: "button" | "pet"
  activeCharacterId: string
  size: "sm" | "md" | "lg"
  opacity: number
  avoidFullscreen: boolean
  clipboardSource: "system" | "local"
  clipboardLimit: number
  muteSounds: boolean
  dnd: boolean
}
type Preferences = { overlay: Overlay }
const groups = new Map([["idle", "待机"], ["work", "工作"], ["feedback", "状态反馈"], ["status", "状态反馈"], ["interaction", "互动"]])
const errorText = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试。"

export default function createPlugin(sdk: PluginWebSDK): PluginWebModule {
  const { Alert, AlertDescription, Button, Input, Switch } = sdk.ui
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
          <span className="absolute inset-0 grid place-items-center text-xs text-muted-foreground">素材不可用</span>
        ) : (
          <span className="absolute inset-0 grid place-items-center text-xs text-muted-foreground">加载素材中</span>
        )}
      </div>
    )
  }

  function Feedback({ children }: { children: string }) {
    return <Alert><AlertDescription>{children}</AlertDescription></Alert>
  }

  function SettingsForm({ initial }: { initial: Overlay }) {
    const [value, setValue] = useState(initial)
    const [saved, setSaved] = useState(initial)
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState("")
    const changed = JSON.stringify(value) !== JSON.stringify(saved)
    const change = <Key extends keyof Overlay>(key: Key, item: Overlay[Key]) => {
      setMessage("")
      setValue((previous) => ({ ...previous, [key]: item }))
    }
    async function save() {
      setBusy(true)
      setMessage("")
      try {
        const { entryMode, size, opacity, avoidFullscreen, muteSounds, dnd, clipboardSource, clipboardLimit } = value
        const { overlay } = await sdk.call<Preferences>("prefsPatch", { entryMode, size, opacity, avoidFullscreen, muteSounds, dnd, clipboardSource, clipboardLimit })
        setValue(overlay)
        setSaved(overlay)
        setMessage("已保存设置。")
      } catch (error) {
        setMessage(errorText(error))
      } finally {
        setBusy(false)
      }
    }
    return (
      <div className="grid max-w-xl gap-5">
        <label className="grid gap-2 text-sm font-medium">
          常驻入口
          <select className="rounded-md border bg-background px-3 py-2 font-normal" value={value.entryMode} onChange={(event) => change("entryMode", event.target.value === "pet" ? "pet" : "button")}>
            <option value="button">Moon 按钮</option><option value="pet">桌宠</option>
          </select>
        </label>
        <label className="grid gap-2 text-sm font-medium">
          桌宠大小
          <select className="rounded-md border bg-background px-3 py-2 font-normal" value={value.size} onChange={(event) => change("size", event.target.value as Overlay["size"])}>
            <option value="sm">小</option><option value="md">中</option><option value="lg">大</option>
          </select>
        </label>
        <label className="grid gap-2 text-sm font-medium">
          透明度 {Math.round(value.opacity * 100)}%
          <input className="w-full accent-primary" type="range" min="0.2" max="1" step="0.05" value={value.opacity} onChange={(event) => change("opacity", Number(event.target.value))} />
        </label>
        {([["avoidFullscreen", "全屏避让"], ["muteSounds", "关闭桌宠音效"], ["dnd", "勿扰"]] as const).map(([key, label]) => (
          <label key={key} className="flex items-center justify-between border-t pt-3 text-sm">
            {label}
            <Switch checked={value[key]} onCheckedChange={(checked: boolean) => change(key, checked)} />
          </label>
        ))}
        <label className="grid gap-2 text-sm font-medium">
          剪贴板记录来源
          <select className="rounded-md border bg-background px-3 py-2 font-normal" value={value.clipboardSource ?? "system"}
            onChange={(event) => change("clipboardSource", event.target.value === "local" ? "local" : "system")}>
            <option value="system">Windows 历史优先</option>
            <option value="local">仅 Moon 本地记录</option>
          </select>
        </label>
        <label className="grid gap-2 text-sm font-medium">
          本地剪贴板条数上限 {value.clipboardLimit ?? 50}
          <input type="range" className="w-full accent-primary" min={10} max={100} step={5}
            value={value.clipboardLimit ?? 50} onChange={(event) => change("clipboardLimit", Number(event.target.value))} />
        </label>
        <div className="flex items-center gap-3">
          <Button disabled={!changed || busy} onClick={() => void save()}>{busy ? "正在保存…" : "保存设置"}</Button>
          <p role="status" className="text-sm text-muted-foreground">{message}</p>
        </div>
      </div>
    )
  }

  function SettingsPage() {
    const settings = useData(loadSettings)
    if (settings.error) return <div className="grid gap-3"><Feedback>{settings.error}</Feedback><Button variant="outline" onClick={settings.refresh}>重试</Button></div>
    if (!settings.value) return <p role="status">正在读取浮窗设置…</p>
    return <SettingsForm initial={settings.value.overlay} />
  }

  function UploadButton({ label, accept, disabled, upload }: {
    label: string; accept: string; disabled: boolean; upload: (file: File) => void
  }) {
    const input = useRef<HTMLInputElement>(null)
    return <>
      <Button size="sm" variant="outline" disabled={disabled} onClick={() => input.current?.click()}>{label}</Button>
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
    return <form className="grid gap-3 rounded-xl border p-4" onSubmit={async (event) => {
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
      <label className="grid gap-1 text-sm">角色 ID
        <Input value={id} required pattern="[a-z0-9][a-z0-9-]{0,63}" readOnly={!!pack && !copy}
          onChange={(event: ChangeEvent<HTMLInputElement>) => setId(event.target.value)} />
      </label>
      <label className="grid gap-1 text-sm">角色名称
        <Input value={name} required maxLength={80} onChange={(event: ChangeEvent<HTMLInputElement>) => setName(event.target.value)} />
      </label>
      {!pack && <div className="grid grid-cols-2 gap-3">
        <label className="grid gap-1 text-sm">画布宽度 <Input type="number" min={32} max={1536} value={width} onChange={(event: ChangeEvent<HTMLInputElement>) => setWidth(Number(event.target.value))} /></label>
        <label className="grid gap-1 text-sm">画布高度 <Input type="number" min={32} max={1536} value={height} onChange={(event: ChangeEvent<HTMLInputElement>) => setHeight(Number(event.target.value))} /></label>
      </div>}
      <label className="grid gap-1 text-sm">角色画风提示词
        <textarea className="min-h-24 resize-y rounded-md border bg-background px-3 py-2" value={stylePrompt} maxLength={4000} onChange={(event) => setStylePrompt(event.target.value)} />
      </label>
      {error && <Feedback>{error}</Feedback>}
      <div className="flex gap-2"><Button type="submit" disabled={busy}>保存角色</Button><Button type="button" variant="outline" onClick={close}>取消</Button></div>
    </form>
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
    return <>
      {url ? <img src={url} alt={`角色三视图 ${index + 1}`} className="h-36 w-full object-contain" />
        : <p role="status" className="text-sm text-muted-foreground">{failed ? "无法读取三视图" : "正在读取三视图…"}</p>}
      <Button size="sm" variant="outline" disabled={!url} onClick={() => {
        void copyImage(url).then(() => report("已复制三视图。"), (error) => report(errorText(error)))
      }}>复制基准图</Button>
    </>
  }

  function CharacterDetail({ pack, active, apply }: {
    pack: Pack; active: boolean; apply: () => Promise<void>
  }) {
    const [selected, setSelected] = useState<{ id: string; play: number }>()
    const selectedAction = pack.actions.find((action) => action.id === selected?.id)
    const [soundEnabled, setSoundEnabled] = useState(false)
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState("")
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
        await sdk.call("characterUploadAsset", {
          id: pack.id, kind, ...details, data, extension: file.name.split(".").pop()?.toLowerCase(),
        })
        silence()
        setMessage("素材已更新。")
      } catch (error) {
        setMessage(errorText(error))
      } finally { setBusy(false) }
    }
    async function copyPrompt(action: Action) {
      const frames = action.media.frames ?? 1
      const { width, height } = pack.naturalSize
      const prompt = [pack.stylePrompt, action.prompt || `生成「${action.name}」状态的角色素材。`,
        `保持角色三视图中的颜色、服饰、比例与落点。导出透明背景 PNG 或 WebP，无文字和水印。画布 ${width * frames}×${height} 像素。`,
        frames > 1 ? `由左至右排列 ${frames} 帧，每帧 ${width}×${height} 像素，保持锚点一致。` : "",
      ].filter(Boolean).join("\n\n")
      try {
        await navigator.clipboard.writeText(prompt)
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
    const byGroup = new Map<string, Action[]>()
    for (const action of pack.actions) {
      const group = groups.get(action.group) ?? action.group
      byGroup.set(group, [...(byGroup.get(group) ?? []), action])
    }
    return (
      <section className="grid min-w-0 gap-5">
        <div className="grid gap-4 rounded-xl border bg-muted/35 p-4 sm:grid-cols-[minmax(0,15rem)_1fr] sm:items-center">
          <div className="mx-auto w-full min-w-0 max-w-60">
            <Asset key={selected?.play ?? "preview"} pack={pack} media={selectedAction?.media ?? previewMedia} play={!!selected} />
          </div>
          <div className="grid min-w-0 gap-3">
            <h2 className="text-base font-semibold break-words">{pack.name}</h2>
            <p className="text-sm text-muted-foreground">{selectedAction?.name ?? "角色预览"}</p>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={soundEnabled} onCheckedChange={(on: boolean) => { silence(); setSoundEnabled(on) }} />
              预览音效
            </label>
            <div>
              <Button disabled={active || busy || pack.ready === false} onClick={() => void applySelection()}>{active ? "正在桌面使用" : busy ? "正在应用…" : "应用到浮窗"}</Button>
            </div>
            {pack.ready === false && <p className="text-sm text-muted-foreground">上传待机素材后可应用。</p>}
            {message && <p role="status" className="text-sm break-words">{message}</p>}
          </div>
        </div>
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold">三视图基准</h3>
          {!(pack.referenceSheets?.length) && <p className="text-sm text-muted-foreground">暂无基准图</p>}
          <div className="grid gap-2 sm:grid-cols-2">
            {pack.referenceSheets?.map((path, index) => <div key={path} className="grid gap-2 rounded-lg border p-2">
              <ReferenceImage id={pack.id} path={path} index={index} report={setMessage} />
              {!pack.builtin && <UploadButton label="替换基准图" accept=".png,.webp" disabled={busy}
                upload={(file) => void upload(file, "reference", { referenceIndex: index })} />}
            </div>)}
          </div>
          {!pack.builtin && (pack.referenceSheets?.length ?? 0) < 8 && <div>
            <UploadButton label="上传基准图" accept=".png,.webp" disabled={busy} upload={(file) => void upload(file, "reference")} />
          </div>}
        </section>
        {[...byGroup].map(([group, actions]) => (
          <section key={group} className="grid gap-2">
            <h3 className="text-sm font-semibold">{group}</h3>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(11rem,100%),1fr))] gap-2">
              {actions.map((action) => (
                <div key={action.id} className="grid content-start gap-2 rounded-lg border p-2">
                <button type="button" disabled={!action.available}
                  className="grid min-w-0 cursor-pointer content-start gap-2 rounded-lg border bg-background p-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-default disabled:opacity-60 aria-pressed:border-primary"
                  aria-pressed={selectedAction?.id === action.id} onClick={() => preview(action)}>
                  {action.available && <Asset pack={pack} media={action.media} />}
                  <span className="break-words text-sm">{action.name}</span>
                  {!action.available && <span className="text-xs text-muted-foreground">素材缺失</span>}
                </button>
                <Button size="sm" variant="outline" onClick={() => void copyPrompt(action)}>复制生图提示词</Button>
                {!pack.builtin && <>
                  <UploadButton label="上传替换素材" accept=".png,.webp" disabled={busy}
                    upload={(file) => void upload(file, "action", { actionId: action.id })} />
                  <UploadButton label="上传音效" accept=".wav" disabled={busy}
                    upload={(file) => void upload(file, "sound", { actionId: action.id })} />
                </>}
                </div>
              ))}
            </div>
          </section>
        ))}
      </section>
    )
  }

  function CharacterPage() {
    const data = useData(loadCharacters)
    const [selected, setSelected] = useState<string>()
    const [form, setForm] = useState<"new" | "copy" | "edit">()
    const refresh = data.refresh
    useEffect(() => sdk.onEvent?.("characters.updated", refresh), [refresh])
    const [preferences, setPreferences] = useState<Preferences>()
    useEffect(() => sdk.onEvent?.("prefs.updated", (payload) => {
      if (payload && typeof payload === "object" && "overlay" in payload)
        setPreferences(payload as Preferences)
    }), [])
    if (data.error) return <div className="grid gap-3"><Feedback>{data.error}</Feedback><Button variant="outline" onClick={data.refresh}>重试</Button></div>
    if (!data.value) return <p role="status">正在读取角色目录…</p>
    const { catalog, prefs } = data.value
    const current = (preferences ?? prefs).overlay
    const pack = catalog.packs.find((item) => item.id === selected) ??
      catalog.packs.find((item) => item.id === current.activeCharacterId) ?? catalog.packs[0]
    return (
      <div className="grid gap-4">
        {catalog.issues.length > 0 && <Feedback>{catalog.issues.map((item) => `${item.id}：${item.message}`).join("；")}</Feedback>}
        <div className="grid min-w-0 items-start gap-4 md:grid-cols-[minmax(8rem,11rem)_minmax(0,1fr)]">
          <nav className="grid gap-2" aria-label="角色列表">
            {catalog.packs.map((item) => (
              <Button key={item.id} variant={pack?.id === item.id ? "secondary" : "ghost"}
                className="h-auto min-h-9 justify-start whitespace-normal text-left break-words"
                aria-pressed={pack?.id === item.id} onClick={() => { setSelected(item.id); setForm(undefined) }}>
                {item.name}
              </Button>
            ))}
            <Button variant="outline" onClick={() => setForm("new")}>新建角色</Button>
            {pack && <Button variant="outline" onClick={() => setForm("copy")}>复制为自定义角色</Button>}
            {pack && !pack.builtin && <Button variant="outline" onClick={() => setForm("edit")}>编辑角色</Button>}
            <Button variant="outline" onClick={() => { setPreferences(undefined); data.refresh() }}>刷新角色</Button>
          </nav>
          {form ? <CharacterForm key={form + (pack?.id ?? "")} pack={form === "new" ? undefined : pack}
            copy={form === "copy"} close={() => setForm(undefined)} saved={(id) => {
              setSelected(id)
              setForm(undefined)
              data.refresh()
            }} /> : pack ? (
            <CharacterDetail key={pack.id} pack={pack} active={current.entryMode === "pet" && current.activeCharacterId === pack.id}
              apply={async () => { setPreferences(await sdk.call<Preferences>("characterApply", { id: pack.id })) }} />
          ) : <p role="status" className="text-sm text-muted-foreground">当前没有可用角色，桌面可继续使用 Moon 按钮。</p>}
        </div>
      </div>
    )
  }

  return { apiVersion: 1, id: "resource-monitor", pages: [
    { id: "pet-settings", component: SettingsPage },
    { id: "pet-characters", component: CharacterPage },
    { id: "pet-snippets", component: SnippetPage },
  ] }
}
