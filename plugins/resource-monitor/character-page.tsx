import { useEffect, useRef, useState, type ChangeEvent } from "react"
import type { PluginWebSDK } from "@moon/plugin-sdk"
import { createCharacterAssets } from "./character-assets"
import { createSharedPrimitives, errorText, useData } from "./shared"
import type { Action, Catalog, Pack, Preferences } from "./types"

const standardGroups = [
  { id: "idle", label: "待机" },
  { id: "work", label: "工作" },
  { id: "feedback", label: "状态反馈" },
  { id: "interaction", label: "互动" },
] as const
const groupAliases = new Map([["status", "feedback"]])

export function createCharacterPage(sdk: PluginWebSDK) {
  const {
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
  const { loadSettings, getMedia, Feedback } = createSharedPrimitives(sdk)
  const { Asset, UploadButton, ReferenceImage } = createCharacterAssets(sdk)

  const loadCharacters = async (signal: AbortSignal) => {
    const [catalog, prefs] = await Promise.all([
      sdk.call<Catalog>("characterList", {}, undefined, signal),
      loadSettings(signal),
    ])
    return { catalog, prefs }
  }

  function CharacterForm({
    pack,
    copy,
    close,
    saved,
  }: {
    pack?: Pack
    copy: boolean
    close: () => void
    saved: (id: string) => void
  }) {
    const [id, setId] = useState(pack ? (copy ? pack.id.slice(0, 59) + "-copy" : pack.id) : "")
    const [name, setName] = useState(
      pack ? (copy ? pack.name.slice(0, 77) + "副本" : pack.name) : ""
    )
    const [stylePrompt, setStylePrompt] = useState(pack?.stylePrompt ?? "")
    const [width, setWidth] = useState(512)
    const [height, setHeight] = useState(512)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState("")
    return (
      <form
        className="grid max-w-xl gap-4 rounded-xl border bg-card p-4"
        onSubmit={async (event) => {
          event.preventDefault()
          setBusy(true)
          setError("")
          try {
            await sdk.call("characterSave", {
              id,
              name: name.trim(),
              stylePrompt,
              mode: pack && !copy ? "edit" : "create",
              ...(copy && pack && { copyFrom: pack.id }),
              ...(!pack && { naturalSize: { width, height } }),
            })
            saved(id)
          } catch (e) {
            setError(errorText(e))
          } finally {
            setBusy(false)
          }
        }}
      >
        <h3 className="text-sm font-semibold">
          {copy ? "复制角色" : pack ? "编辑角色" : "新建角色"}
        </h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1.5 text-xs font-medium">
            角色 ID
            <Input
              className="h-8 text-sm"
              value={id}
              required
              pattern="[a-z0-9][a-z0-9-]{0,63}"
              readOnly={!!pack && !copy}
              onChange={(event: ChangeEvent<HTMLInputElement>) => setId(event.target.value)}
            />
          </label>
          <label className="grid gap-1.5 text-xs font-medium">
            角色名称
            <Input
              className="h-8 text-sm"
              value={name}
              required
              maxLength={80}
              onChange={(event: ChangeEvent<HTMLInputElement>) => setName(event.target.value)}
            />
          </label>
        </div>
        {!pack && (
          <div className="grid grid-cols-2 gap-3">
            <label className="grid gap-1.5 text-xs font-medium">
              画布宽度
              <Input
                className="h-8 text-sm"
                type="number"
                min={32}
                max={1536}
                value={width}
                onChange={(event: ChangeEvent<HTMLInputElement>) =>
                  setWidth(Number(event.target.value))
                }
              />
            </label>
            <label className="grid gap-1.5 text-xs font-medium">
              画布高度
              <Input
                className="h-8 text-sm"
                type="number"
                min={32}
                max={1536}
                value={height}
                onChange={(event: ChangeEvent<HTMLInputElement>) =>
                  setHeight(Number(event.target.value))
                }
              />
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
          <Button size="sm" className="h-8" type="submit" disabled={busy}>
            保存
          </Button>
          <Button size="sm" className="h-8" type="button" variant="outline" onClick={close}>
            取消
          </Button>
        </div>
      </form>
    )
  }

  function CharacterDetail({
    pack,
    active,
    apply,
  }: {
    pack: Pack
    active: boolean
    apply: () => Promise<void>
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
        void getMedia(pack.id, action.sound, controller.signal)
          .then(async (url) => {
            if (controller.signal.aborted) return
            const audio = new Audio(url)
            playing.current.audio = audio
            await audio.play()
          })
          .catch(() => {
            if (!controller.signal.aborted) setMessage("无法播放该动作的音效。")
          })
      }
    }

    async function upload(
      file: File,
      kind: "reference" | "action" | "sound",
      details: { actionId?: string; referenceIndex?: number } = {}
    ) {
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
        const result = await sdk.call<{ warning?: string }>("characterUploadAsset", {
          id: pack.id,
          kind,
          ...details,
          data,
          extension: file.name.split(".").pop()?.toLowerCase(),
        })
        silence()
        setMessage(result.warning ?? "素材已更新。")
      } catch (error) {
        setMessage(errorText(error))
      } finally {
        setBusy(false)
      }
    }

    function buildPrompt(action: Action) {
      const frames = action.media.frames ?? 1
      const { width, height } = pack.naturalSize
      return [
        pack.stylePrompt,
        action.prompt || `生成「${action.name}」状态的角色素材。`,
        `保持角色三视图中的颜色、服饰、比例与落点。导出透明背景 PNG 或 WebP，无文字和水印。画布 ${width * frames}×${height} 像素。`,
        frames > 1
          ? `由左至右排列 ${frames} 帧，每帧 ${width}×${height} 像素，保持锚点一致。`
          : "",
      ]
        .filter(Boolean)
        .join("\n\n")
    }

    async function copyPromptText(text: string) {
      try {
        await navigator.clipboard.writeText(text)
        setMessage("已复制生图提示词。")
      } catch (error) {
        setMessage(errorText(error))
      }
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

    const previewMedia = pack.actions.find((action) => action.media.src === pack.preview)
      ?.media ?? { kind: "image" as const, src: pack.preview }
    const byGroup = new Map<string, Action[]>(standardGroups.map(({ id }) => [id, []]))
    for (const action of pack.actions) {
      const key = groupAliases.get(action.group) ?? action.group
      byGroup.set(key, [...(byGroup.get(key) ?? []), action])
    }
    const groupLabels = new Map<string, string>(standardGroups.map(({ id, label }) => [id, label]))

    return (
      <section className="grid min-w-0 gap-6">
        <div className="flex flex-col gap-4 rounded-xl border bg-card p-4 sm:flex-row sm:items-center">
          <div className="grid size-32 shrink-0 place-items-center overflow-hidden rounded-lg border bg-muted/35 p-2">
            <Asset
              key={selected?.play ?? "preview"}
              pack={pack}
              media={selectedAction?.media ?? previewMedia}
              play={!!selected}
            />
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
                <Button
                  size="sm"
                  className="h-8"
                  disabled={busy || pack.ready === false}
                  onClick={() => void applySelection()}
                >
                  {busy ? "应用中…" : "应用到浮窗"}
                </Button>
              )}
              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                <Switch
                  checked={soundEnabled}
                  onCheckedChange={(on: boolean) => {
                    silence()
                    setSoundEnabled(on)
                  }}
                />
                预览音效
              </label>
            </div>
            {pack.ready === false && (
              <p className="text-xs text-muted-foreground">上传待机素材后可应用。</p>
            )}
            {message && (
              <p role="status" className="text-xs text-muted-foreground break-words">
                {message}
              </p>
            )}
          </div>
        </div>

        <section className="grid gap-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-medium text-muted-foreground">三视图基准</h3>
            {!pack.builtin && (pack.referenceSheets?.length ?? 0) < 8 && (
              <UploadButton
                label="上传基准图"
                accept=".png,.webp"
                disabled={busy}
                upload={(file) => void upload(file, "reference")}
              />
            )}
          </div>
          {pack.referenceSheets?.length ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {pack.referenceSheets.map((path, index) => (
                <div key={path} className="grid gap-2 rounded-xl border bg-card p-2.5">
                  <ReferenceImage id={pack.id} path={path} index={index} report={setMessage} />
                  {!pack.builtin && (
                    <UploadButton
                      label="替换"
                      accept=".png,.webp"
                      disabled={busy}
                      upload={(file) =>
                        void upload(file, "reference", { referenceIndex: index })
                      }
                    />
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="rounded-xl border border-dashed py-6 text-center text-xs text-muted-foreground">
              暂无基准图
            </p>
          )}
        </section>

        {[...byGroup].map(([groupId, actions]) => (
          <section key={groupId} className="grid gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">
              {groupLabels.get(groupId) ?? groupId}
            </h3>
            {actions.length === 0 ? (
              <p className="rounded-xl border border-dashed py-5 text-center text-xs text-muted-foreground">
                该状态组暂无动作素材
              </p>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(min(10.5rem,100%),1fr))] gap-3">
                {actions.map((action) => (
                  <div
                    key={action.id}
                    className="flex flex-col gap-2 rounded-xl border bg-card p-2.5"
                  >
                    <button
                      type="button"
                      disabled={!action.available}
                      className={`grid cursor-pointer place-items-center gap-2 rounded-lg border bg-muted/30 p-2 text-left transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-default disabled:opacity-50 ${
                        selectedAction?.id === action.id
                          ? "border-primary bg-muted/50"
                          : "border-transparent"
                      }`}
                      aria-pressed={selectedAction?.id === action.id}
                      onClick={() => preview(action)}
                    >
                      {action.available ? (
                        <div className="w-full max-w-24">
                          <Asset pack={pack} media={action.media} />
                        </div>
                      ) : (
                        <div className="grid h-20 w-full place-items-center text-xs text-muted-foreground">
                          缺失
                        </div>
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
                          <UploadButton
                            label="换图"
                            accept=".png,.webp"
                            disabled={busy}
                            upload={(file) =>
                              void upload(file, "action", { actionId: action.id })
                            }
                          />
                          <UploadButton
                            label="音效"
                            accept=".wav"
                            disabled={busy}
                            upload={(file) =>
                              void upload(file, "sound", { actionId: action.id })
                            }
                          />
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
              <Button variant="outline" size="sm" onClick={() => setPromptOpen(false)}>
                关闭
              </Button>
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

  return function CharacterPage() {
    const data = useData(loadCharacters)
    const [selected, setSelected] = useState<string>()
    const [form, setForm] = useState<"new" | "copy" | "edit">()
    const refresh = data.refresh
    const [warning, setWarning] = useState("")
    useEffect(
      () =>
        sdk.onEvent?.("characters.updated", (payload) => {
          setWarning(
            payload &&
              typeof payload === "object" &&
              "warning" in payload &&
              typeof payload.warning === "string"
              ? payload.warning
              : ""
          )
          refresh()
        }),
      [refresh]
    )
    const [preferences, setPreferences] = useState<Preferences>()
    useEffect(
      () =>
        sdk.onEvent?.("prefs.updated", (payload) => {
          if (payload && typeof payload === "object" && "overlay" in payload) {
            setPreferences(payload as Preferences)
          }
        }),
      []
    )

    if (data.error) {
      return (
        <div className="grid gap-3">
          <Feedback>{data.error}</Feedback>
          <div>
            <Button size="sm" variant="outline" className="h-8" onClick={data.refresh}>
              重试
            </Button>
          </div>
        </div>
      )
    }
    if (!data.value) {
      return (
        <p role="status" className="text-sm text-muted-foreground">
          正在读取角色…
        </p>
      )
    }
    const { catalog, prefs } = data.value
    const current = (preferences ?? prefs).overlay
    const pack =
      catalog.packs.find((item) => item.id === selected) ??
      catalog.packs.find((item) => item.id === current.activeCharacterId) ??
      catalog.packs[0]

    return (
      <div className="grid min-w-0 gap-5">
        {warning && <Feedback>{warning}</Feedback>}
        {catalog.issues.length > 0 && (
          <Feedback>
            {catalog.issues.map((item) => `${item.id}：${item.message}`).join("；")}
          </Feedback>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            className="inline-flex min-h-8 flex-wrap items-center gap-1 rounded-lg border bg-muted/50 p-0.5"
            role="tablist"
            aria-label="角色列表"
          >
            {catalog.packs.map((item) => {
              const isSelected = pack?.id === item.id && !form
              const isUsing =
                current.entryMode === "pet" && current.activeCharacterId === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => {
                    setSelected(item.id)
                    setForm(undefined)
                  }}
                  className={`inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors ${
                    isSelected
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {isUsing && <span className="size-1.5 rounded-full bg-emerald-500" />}
                  <span>{item.name}</span>
                </button>
              )
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" className="h-8" onClick={() => setForm("new")}>
              新建
            </Button>
            {pack && (
              <Button size="sm" variant="outline" className="h-8" onClick={() => setForm("copy")}>
                复制
              </Button>
            )}
            {pack && !pack.builtin && (
              <Button size="sm" variant="outline" className="h-8" onClick={() => setForm("edit")}>
                编辑
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              className="h-8"
              onClick={() => {
                setPreferences(undefined)
                data.refresh()
              }}
            >
              刷新
            </Button>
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
            apply={async () => {
              setPreferences(await sdk.call<Preferences>("characterApply", { id: pack.id }))
              setWarning("")
            }}
          />
        ) : (
          <p
            role="status"
            className="rounded-xl border border-dashed py-8 text-center text-sm text-muted-foreground"
          >
            暂无可用角色
          </p>
        )}
      </div>
    )
  }
}
