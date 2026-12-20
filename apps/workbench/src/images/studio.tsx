import {
  Projects,
  RecipeSave,
  Direction,
  Blocks,
  Steps,
  Strip,
} from "./creation-tools"
import { Batch } from "./creation-batch"
import { Compare } from "./model-lab"
import {
  task,
  invalid,
  web,
  flow,
  channels,
  stages,
  locked,
  related,
  distinct,
  split,
  prepareDraft,
  versions,
} from "./creation"
import { Action, Tools } from "./gallery"
import type { Drafts } from "./drafts"
import type { Workspace } from "./characters"
import { webPrompt } from "./client"
import {
  addReference,
  references,
  group,
  recommended,
  keyOf,
  inputGuide,
} from "./reference-model"
import { Inputs } from "./reference-inputs"
import { useState } from "react"
import { Aperture, Check, Clipboard, Images, Plus, Save } from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Dialog, DialogContent, DialogTitle } from "@/ui/dialog"
import { Choose, Field, Picture, Text, Upload } from "./controls"
import {
  blank,
  available,
  defaultsFor,
  caption,
  characterSettings,
  applyPrompt,
  labels,
  renderPrompt,
  referenceVariables,
  subjects,
  type Fields,
  type Item,
  type Kind,
  type Photo,
} from "./model"

import {
  hydrate,
  keys as parameterNames,
  params as parameters,
  issues,
  decode,
  asPreset,
  policyPhotos,
  layers,
  stack,
} from "./generation"
import { ModelParams, Parts } from "./model-fields"
import { references as availableReferences } from "./reference-model"
function overrides(f: Fields, c?: Item) {
  const o = decode<Fields>(c?.fields["override." + f.preset], {})
  const next = { ...f, ...o }
  if (o.stack === "[]") return stack(next, [])
  return next.stack ? stack(next, layers(next)) : next
}
// Imported runs link originals to the reference library. Keep that link while
// identifying which inputs belong to the selected character.
function belongsTo(p: Photo, character?: Item) {
  return (
    !!character &&
    ((p.origin === character.id && !p.crop && subjects.includes(p.role)) ||
      (!p.crop &&
        subjects.includes(p.role) &&
        character.photos.some((v) => v.src === p.src)))
  )
}

export function apply(
  draft: Item,
  source: Item,
  items: Item[],
  output?: Photo
): Item {
  const f = { ...draft.fields }
  const s = {
    ...(["run", "recipe"].includes(source.kind)
      ? prepareDraft(source, items).fields
      : source.fields),
  }
  const link = {
    [source.kind === "prompt" ? "promptId" : source.kind]: source.id,
    [source.kind + "Name"]: source.name,
    [source.kind + "Rev"]: String(
      source.kind === "recipe" && source.versions
        ? versions(source)
        : source.rev
    ),
  }
  switch (source.kind) {
    case "character": {
      const prev = items.find((i) => i.id === f.character)
      const base = items.find((i) => i.id === f.preset)
      for (const [k, v] of Object.entries(
        decode<Fields>(prev?.fields["override." + f.preset], {})
      ))
        if (f[k] === v) f[k] = base?.fields[k] || ""

      const originals = defaultsFor(source, f.preset)
      return {
        ...draft,
        fields: overrides(characterSettings({ ...f, ...link }, source), source),
        photos: [
          ...originals.map((p) => ({ ...p, origin: p.origin || source.id })),
          ...draft.photos.filter(
            (p) =>
              !belongsTo(
                p,
                items.find((i) => i.id === f.character)
              ) && !originals.some((v) => keyOf(v) === keyOf(p))
          ),
        ],
      }
    }
    case "prompt":
      return applyPrompt(draft, source)
    case "reference":
      return addReference(draft, source)
    case "preset": {
      for (const k of parameters) delete f[k]
      const next: Item = {
        ...draft,
        photos: (() => {
          const c = items.find((i) => i.id === f.character)
          if (
            !c ||
            (!c.fields["refs." + source.id] && !c.fields["refs." + f.preset])
          )
            return draft.photos
          return [
            ...defaultsFor(c, source.id).map((p) => ({
              ...p,
              origin: p.origin || c.id,
            })),
            ...draft.photos.filter((p) => !belongsTo(p, c)),
          ]
        })(),
        fields: (f.character ? characterSettings : (v: Fields) => v)(
          {
            ...f,
            ...Object.fromEntries(
              parameters.filter((k) => s[k] != null).map((k) => [k, s[k]])
            ),
            ...link,
          },
          items.find((i) => i.id === f.character)
        ),
      }
      next.fields = overrides(
        next.fields,
        items.find((i) => i.id === f.character)
      )
      const p = items.find((i) => i.id === f.promptId)
      if (
        p &&
        f.promptBase === f.prompt &&
        f.negativeBase === f.negative &&
        String(p.versions?.length || 1) === f.promptRev
      ) {
        const adapted = applyPrompt(next, p)
        for (const [k, v] of Object.entries(f))
          if (k.startsWith("var.")) adapted.fields[k] = v
        return { ...adapted, photos: next.photos }
      }
      return next
    }
    default:
      if (s.presetNegative && s.negative?.startsWith(s.presetNegative + ", "))
        s.negative = s.negative.slice(s.presetNegative.length + 2)
      if (s.refreshPreset) {
        delete s.refreshPreset
        const latest = items.find(
          (x) => x.id === s.preset && x.kind === "preset"
        )
        const copy = apply(draft, { ...source, fields: s }, items, output)
        return latest ? apply(copy, latest, items) : copy
      }
      if (web(s) && source.kind === "run") {
        if (output) {
          s.session = s.session || source.id
          s.round = String(Number(s.round || 1) + 1)
          s.modify = ""
        } else {
          delete s.session
          delete s.round
          delete s.conversation
        }
      }
      if (output && s.flow && s.creationMode === "分步创作") {
        const n = Number(s.step || 0) + 1,
          row = flow(s)[n]
        if (row) {
          const preset = items.find((i) => i.id === row.preset)
          if (preset) {
            const prior = { ...s }
            for (const key of parameters) delete s[key]
            Object.assign(
              s,
              apply(
                { ...blank("recipe"), fields: prior, photos: source.photos },
                preset,
                items
              ).fields
            )
          }
          Object.assign(s, row, { step: String(n), creationMode: "分步创作" })
        }
      }
      // A new task inherits inputs, never the execution metadata of an old run.
      for (const key of [
        "created",
        "lastRun",
        "retryOf",
        "submitted",
        "validationSource",
        "validationJob",
        "timestamp",
        "elapsedSec",
        "batch",
        "caseId",
        "runId",
        "sourceFile",
        "run",
        "runName",
        "runRev",
      ])
        delete s[key]
      if (source.kind === "run" && !s.stack && s.lora)
        Object.assign(s, hydrate(s, items))
      if (s.stage?.includes("缺原片") || s.stage === "训练预览")
        s.stage = "直接生成"
      return {
        ...blank("recipe"),
        name: source.name,
        fields: {
          ...s,
          ...(source.kind === "recipe" ? link : {}),
          resolved: renderPrompt(s),
          parent: source.kind === "run" ? source.id : s.parent || "",
        },
        photos: output
          ? [
              ...source.photos.filter((p) => p.role !== "上一步成片"),
              { ...output, role: "上一步成片", origin: source.id },
            ]
          : source.photos,
      }
  }
}

export function Studio({
  drafts,
  persist,
  problem,
  records,
  draft,
  set,
  items,
  view,
  commit,
  open,
  busy,
  create,
  fail,
}: {
  drafts: Drafts
  persist: Workspace["persist"]
  problem: string
  records: () => void
  draft: Item
  set: (v: Item) => void
  items: Item[]
  view: (p: Photo) => void
  commit: (v: Item, done?: () => void) => void
  open: (i: Item) => void
  busy: boolean
  create: (k: Kind) => void
  fail: (msg: string) => void
}) {
  const [panel, pane] = useState("画布"),
    [modal, show] = useState(""),
    [preview, display] = useState<Photo>(),
    [width, size] = useState(270),
    [right, resize] = useState(282),
    [hideLeft, left] = useState(false),
    [hideRight, hide] = useState(false)
  const [picker, pick] = useState<Kind | null>(null)
  const [portraitFilter, filterPortrait] = useState("")
  const [query, search] = useState("")
  const [selected, select] = useState("")
  const [copied, copy] = useState(false)
  const { photos, fields: f } = draft
  const runs = related(items, draft),
    results = runs.filter(
      (r) =>
        r.outputs.length && (!f.promptId || r.fields.promptId === f.promptId)
    )
  const result =
    preview && runs.some((i) => i.outputs.includes(preview))
      ? preview
      : undefined
  const matching =
    results.find(
      (r) =>
        f.recipe &&
        (r.meta?.recipe || r.fields.recipe) === f.recipe &&
        (!f.recipeRev ||
          (r.meta?.recipeRev || r.fields.recipeRev) === f.recipeRev)
    ) ||
    results.find(
      (r) =>
        f.preset && r.fields.preset === f.preset && r.fields.seed === f.seed
    )
  const hero = result || photos.find((p) => keyOf(p) === selected) || photos[0]
  const props = { draft, items, set }
  function submit() {
    if (f.creationMode === "批量创作" || f.creationMode === "对照实验") {
      show("batch")
      return
    }
    const run = task(draft)
    const error = invalid(run, items)
    if (error) return fail(error)
    commit(run)
  }

  const character = items.find((i) => i.id === f.character)
  function params(fields: Fields) {
    if (fields.prompt !== f.prompt && fields.blocks === f.blocks)
      fields = { ...fields, blocks: "" }
    if (fields.provider !== f.provider)
      fields = {
        ...fields,
        tool: web(fields)
          ? fields.provider + " 网页"
          : web(f)
            ? "人像work"
            : f.tool || "人像work",
        session: "",
        round: "",
        conversation: "",
        channel: "",
      }

    set({
      ...draft,
      fields:
        fields.provider !== f.provider
          ? character
            ? characterSettings(fields, character)
            : fields
          : fields,
    })
  }
  function applySource(i: Item) {
    const next = apply(draft, i, items)
    if (i.kind === "recipe") drafts.fresh(next)
    else set(locked(draft, next))
    display(undefined)
    filterPortrait("")
    select("")
    pick(null)
  }
  const choose = (k: Kind, title?: string) => (
    <Button
      variant="outline"
      size="sm"
      className="max-w-full"
      onClick={() => {
        search("")
        pick(k)
      }}
    >
      <Plus />
      <span className="truncate">{title || labels[k]}</span>
    </Button>
  )
  const text = (k: string, title: string, long = false, placeholder = "") => (
    <Text key={k} {...{ k, title, long, placeholder, f }} set={params} />
  )
  const vars = Array.from(
    new Set(
      Array.from((f.prompt || "").matchAll(/{{\s*([^{}]+?)\s*}}/g), (m) => m[1])
    )
  )
  const resolved = renderPrompt(f)
  const preset = items.find((i) => i.id === f.preset)
  const releaseCharacter = () => {
    const cleaned = characterSettings(f)
    const old = decode<Fields>(character?.fields["override." + f.preset], {})
    for (const k of Object.keys(old))
      if (old[k] === cleaned[k]) cleaned[k] = preset?.fields[k] || ""
    if (old.stack) return stack(cleaned, layers(cleaned))
    return cleaned
  }
  const review = issues(f, photos, items)
  const origin = decode<Fields>(character?.fields["override." + f.preset], {})
  const recommendations = items.filter(
    (i) =>
      i.kind === "preset" &&
      i.id !== f.preset &&
      ((f.character && i.fields.characters?.split(",").includes(f.character)) ||
        (f.promptId && i.fields.prompts?.split(",").includes(f.promptId)) ||
        i.id === character?.fields.recommended)
  )
  const suggested = availableReferences(items).filter((r) =>
    (preset?.fields.refs || "").split(",").includes(r.id)
  )

  const availableRefs = references(items)
  const activePhotos = photos.filter((p) => !p.disabled)
  const actualPrompt = ["GPT", "Gemini"].includes(f.provider)
    ? webPrompt({
        ...draft,
        fields: { ...f, resolved },
        photos: policyPhotos(f, activePhotos),
      })
    : resolved
  const choices = items.filter(
    (i) =>
      i.kind === picker &&
      (i.kind !== "reference" || availableRefs.includes(i)) &&
      (i.kind !== "prompt" || (!!i.fields.prompt && !i.fields.fragment)) &&
      [i.name, i.fields.tags, i.fields.prompt, ...i.photos.map(caption)]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase())
  )
  const setPhotos = (photos: Photo[]) =>
    set({ ...draft, photos, fields: referenceVariables(f, photos) })
  return (
    <main className="ic-studio" inert={busy}>
      <div className="ic-top">
        <Tools>
          <Projects
            items={items}
            value={f}
            change={(v) => params({ ...f, ...v })}
            persist={persist}
            problem={problem}
          />
          <Choose
            label="创作模式"
            value={f.creationMode || channels[0]}
            options={channels}
            change={(creationMode) => params({ ...f, creationMode })}
          />
          <select
            aria-label="切换草稿"
            className="ir-select"
            value={drafts.key}
            onChange={(e) => {
              drafts.select(e.target.value)
              display(undefined)
            }}
          >
            {!drafts.rows.some((r) => r.id === drafts.key) && (
              <option value={drafts.key}>空白草稿</option>
            )}
            {drafts.rows.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <Action
            on={() => {
              drafts.fresh({
                ...blank("recipe"),
                fields: {
                  ...blank("recipe").fields,
                  project: f.project || "",
                  scene: f.scene || "",
                },
              })
              display(undefined)
            }}
          >
            新草稿
          </Action>
          {drafts.message && (
            <span role="status" className="ig-sub">
              {drafts.message}
            </span>
          )}
        </Tools>
        <div className="ic-mobile">
          {["画布", "素材", "参数"].map((k) => (
            <Action key={k} active={k === panel} on={() => pane(k)}>
              {k}
            </Action>
          ))}
        </div>
        <div className="ic-desktop">
          <Action active={!hideLeft} on={() => left(!hideLeft)}>
            素材
          </Action>
          <input
            aria-label="素材栏宽度"
            type="range"
            min="212"
            max="350"
            value={width}
            onChange={(e) => size(+e.target.value)}
          />
          <Action active={!hideRight} on={() => hide(!hideRight)}>
            参数
          </Action>
          <input
            aria-label="参数栏宽度"
            type="range"
            min="220"
            max="360"
            value={right}
            onChange={(e) => resize(+e.target.value)}
          />
        </div>
      </div>
      <div
        className="iw-studio"
        data-panel={panel}
        data-left={hideLeft}
        data-right={hideRight}
        style={{
          gridTemplateColumns:
            (hideLeft ? "" : width + "px ") +
            "minmax(0,1fr)" +
            (hideRight ? "" : " " + right + "px"),
        }}
      >
        <aside className="iw-panel">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <strong>人物与参考</strong>
            {choose("character", character ? "更换角色" : "选择角色")}
          </div>
          {items
            .filter(
              (i) =>
                preset?.fields.characters?.split(",").includes(i.id) &&
                i.kind === "character" &&
                i.id !== f.character
            )
            .map((i) => (
              <Button
                key={i.id}
                variant="outline"
                size="sm"
                onClick={() => applySource(i)}
              >
                推荐角色 · {i.name}
              </Button>
            ))}
          {f.characterName && (
            <div className="grid min-w-0 gap-2 rounded-lg bg-muted/45 p-3">
              <div className="flex min-w-0 items-center justify-between">
                <span className="truncate">{f.characterName}</span>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() =>
                    set({
                      ...draft,
                      photos: photos.filter((p) => !belongsTo(p, character)),
                      fields: {
                        ...releaseCharacter(),
                        character: "",
                        characterName: "",
                        characterRev: "",
                        identity: "",
                        characterParams: "",
                        negative: characterSettings(f).negative,
                        characterNegative: "",
                      },
                    })
                  }
                >
                  移除
                </Button>
              </div>
              {character && character.photos.length > 3 && (
                <Input
                  value={portraitFilter}
                  placeholder="角度、年龄或造型"
                  onChange={(e) => filterPortrait(e.target.value)}
                />
              )}
              {character && (
                <div className="grid max-h-64 grid-cols-3 gap-1 overflow-auto">
                  {character.photos
                    .filter(
                      (p) => available(p) && caption(p).includes(portraitFilter)
                    )
                    .map((p, i) => {
                      const active = photos.some(
                        (v) => v.src === p.src && belongsTo(v, character)
                      )
                      return (
                        <button
                          key={i}
                          title={caption(p)}
                          className="relative aspect-square overflow-hidden rounded-md"
                          onClick={() =>
                            setPhotos(
                              active
                                ? photos.filter(
                                    (v) =>
                                      v.src !== p.src ||
                                      !belongsTo(v, character)
                                  )
                                : [
                                    ...photos,
                                    { ...p, origin: p.origin || character.id },
                                  ]
                            )
                          }
                        >
                          <Picture photo={p} className="object-cover" />
                          {active && (
                            <Check className="absolute top-1 right-1 size-4 rounded-full bg-primary p-0.5 text-white" />
                          )}
                        </button>
                      )
                    })}
                </div>
              )}
              {character &&
                portraitFilter &&
                !character.photos.some(
                  (p) => available(p) && caption(p).includes(portraitFilter)
                ) && <span className="text-xs">无匹配图片</span>}
              {text("identity", "人物描述", true)}
            </div>
          )}
          <Direction {...props} />
          <div className="flex flex-wrap gap-2">
            {choose("reference", "素材库")}
            <Upload role="姿势" add={(p) => setPhotos([...photos, ...p])}>
              本机
            </Upload>
          </div>
          {character &&
            availableRefs
              .filter((r) => recommended(r, character))
              .map((r) => (
                <Button
                  variant="outline"
                  key={r.id}
                  className="max-w-full"
                  onClick={() => set(addReference(draft, r))}
                >
                  <span className="truncate">推荐 · {r.name}</span>
                </Button>
              ))}
          {suggested.map((r) => (
            <Button
              variant="outline"
              key={r.id}
              onClick={() => set(apply(draft, r, items))}
            >
              预设推荐 · {r.name}
            </Button>
          ))}
          <Inputs
            studio
            photos={photos}
            change={setPhotos}
            view={(p) => {
              display(undefined)
              select(keyOf(p))
              view(p)
            }}
          />
        </aside>
        <section className="flex min-w-0 flex-col gap-4 p-4 lg:p-5">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label="创作名称"
              className="min-w-32 flex-1"
              placeholder="为这次创作命名"
              value={draft.name}
              onChange={(e) => set({ ...draft, name: e.target.value })}
            />
            {choose("recipe", "载入方案")}
          </div>
          {f.creationMode === "分步创作" && <Steps {...props} />}
          <div
            className="iw-canvas"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              const added = [...e.dataTransfer.files]
                .filter((x) => /^image\/(png|jpeg|webp)$/.test(x.type))
                .map((x) => ({
                  role: "原图",
                  origin: "",
                  detail: x.name,
                  src: URL.createObjectURL(x),
                }))
              if (added.length) setPhotos([...photos, ...added])
            }}
          >
            {hero ? (
              <button
                className="absolute inset-0 h-full w-full p-4"
                onClick={() => view(hero)}
              >
                <Picture photo={hero} className="object-contain" />
                <span className="absolute bottom-3 left-3 max-w-[80%] truncate rounded-md bg-black/60 px-2 py-1 text-xs text-white">
                  {caption(hero)}
                </span>
              </button>
            ) : (
              <div className="flex flex-col items-center gap-3 text-muted-foreground">
                <Aperture size={44} strokeWidth={1.15} />
                <span>选择角色或参考图开始创作</span>
                <Upload role="原图" add={(p) => setPhotos([...photos, ...p])}>
                  导入图片
                </Upload>
              </div>
            )}
          </div>
          <Tools>
            <Action active={!result} on={() => display(undefined)}>
              输入 · {activePhotos.length}
            </Action>
            {!!results.length && (
              <Action
                active={!!result}
                on={() => display((matching || results[0]).outputs[0])}
              >
                {matching ? "对应结果" : "最近结果"}
              </Action>
            )}
            {results.length > 1 && (
              <Action on={() => show("compare")}>效果对比</Action>
            )}
            {hero && <Action on={() => view(hero)}>大图</Action>}
            <Action on={records}>生成记录</Action>
          </Tools>
          {photos.length > 0 && (
            <div className="flex gap-2 overflow-auto p-1">
              {photos.map((p, i) => (
                <button
                  key={i}
                  title={p.role}
                  className={
                    "size-14 shrink-0 overflow-hidden rounded-md " +
                    (p === hero ? "ring-2 ring-primary ring-offset-1" : "")
                  }
                  onClick={() => {
                    display(undefined)
                    select(keyOf(p))
                  }}
                >
                  <Picture photo={p} className="object-cover" />
                </button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="truncate">{f.promptName || "提示词"}</strong>
            {f.promptId && (
              <span className="ig-sub">
                v{f.promptRev} · {f.adaptation || "历史快照"}
              </span>
            )}
            {choose("prompt", "提示词库")}
          </div>
          <Blocks {...props} />
          {text(
            "prompt",
            "画面描述",
            true,
            "描写画面，使用 {{角色}}、{{场景}} 等变量"
          )}
          {vars.map((k) =>
            k === "角色" ? (
              text("characterName", k)
            ) : f["options." + k] ? (
              <Field key={k} title={k}>
                <Choose
                  label={k}
                  options={Array.from(
                    new Set([
                      "",
                      f["var." + k] || "",
                      ...f["options." + k].split(/[,，]/),
                    ])
                  )}
                  value={f["var." + k] || ""}
                  change={(v) => params({ ...f, ["var." + k]: v })}
                />
              </Field>
            ) : (
              text("var." + k, k)
            )
          )}
          {items
            .filter(
              (i) =>
                preset?.fields.prompts?.split(",").includes(i.id) &&
                i.kind === "prompt" &&
                i.id !== f.promptId
            )
            .map((i) => (
              <Button
                key={i.id}
                variant="outline"
                size="sm"
                onClick={() => applySource(i)}
              >
                推荐提示词 · {i.name}
              </Button>
            ))}
          {text("negative", "负面提示词")}
          {f.parent && (
            <div className="im-box">
              <b>
                {web(f) && f.round
                  ? "网页第 " + f.round + " 轮"
                  : "基于前序任务"}
              </b>
              {text("preserve", "保留要求")}
              {text("modify", "本轮修改", true)}
            </div>
          )}
          <div className="rounded-lg border p-3">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              实际提示词
              <Button
                size="xs"
                variant="ghost"
                disabled={!resolved}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(actualPrompt)
                    copy(true)
                    setTimeout(() => copy(false), 1600)
                  } catch {
                    fail("复制失败，请手动选择文本")
                  }
                }}
              >
                <Clipboard />
                {copied ? "已复制" : "复制"}
              </Button>
            </div>
            <p className="mt-1 text-sm whitespace-pre-wrap">
              {actualPrompt || "—"}
            </p>
            {!web(f) && !!activePhotos.length && (
              <details>
                <summary>参考说明 · {activePhotos.length}</summary>
                <p className="text-xs whitespace-pre-wrap">
                  {inputGuide(policyPhotos(f, activePhotos))}
                </p>
              </details>
            )}
          </div>
        </section>
        <aside className="iw-panel">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <strong>生成参数</strong>
            {choose("preset", "选用预设")}
          </div>
          {f.presetName && (
            <p className="text-xs text-primary">{f.presetName}</p>
          )}
          {recommendations.map((i) => (
            <Button
              variant="outline"
              size="sm"
              className="max-w-full"
              key={i.id}
              onClick={() => applySource(i)}
            >
              <span className="truncate">推荐预设 · {i.name}</span>
            </Button>
          ))}
          <ModelParams items={items} f={f} set={params} />
          {web(f) ? (
            <span>{f.provider} 网页 · 手动交接</span>
          ) : (
            <>
              <Field title="创作工具">
                <Choose
                  label="创作工具"
                  value={f.tool || "人像work"}
                  options={["人像work", "ComfyUI", "其他"]}
                  change={(tool) => params({ ...f, tool })}
                />
              </Field>
              <Field title="交接渠道">
                <Choose
                  label="交接渠道"
                  value={f.channel || "手动交接"}
                  options={["手动交接", "Notebook", "脚本", "第三方网页"]}
                  change={(channel) => params({ ...f, channel })}
                />
              </Field>
            </>
          )}
          {layers(f).map(
            (l, k) =>
              items.some((i) => i.id === l.id) && (
                <div key={k} className="ig-tools">
                  <Action on={() => open(items.find((i) => i.id === l.id)!)}>
                    LoRA 档案
                  </Action>
                  <Action
                    on={() => {
                      location.hash = "training/" + l.id
                    }}
                  >
                    训练来源
                  </Action>
                </div>
              )
          )}
          <details>
            <summary>参数来源与提示词组装</summary>
            <Parts f={f} set={params} />
            {parameters
              .filter(
                (k) =>
                  f[k] &&
                  !!parameterNames[k] &&
                  !["stack", "capabilities", "policy"].includes(k) &&
                  f[k].length < 70
              )
              .map((k) => (
                <div
                  key={k}
                  className="flex justify-between gap-2 py-1 text-xs"
                >
                  <span className="break-all">
                    {parameterNames[k]} · {f[k]}
                  </span>
                  {[
                    "seed",
                    "cfg",
                    "steps",
                    "size",
                    "weight",
                    "count",
                    "precision",
                  ].includes(k) && (
                    <label>
                      <input
                        type="checkbox"
                        checked={split(f.locks).includes(k)}
                        onChange={(e) =>
                          params({
                            ...f,
                            locks: (e.target.checked
                              ? [...split(f.locks), k]
                              : split(f.locks).filter((x) => x !== k)
                            ).join(","),
                          })
                        }
                      />
                      锁定
                    </label>
                  )}
                  <span className="shrink-0">
                    {origin[k] === f[k]
                      ? "角色专属"
                      : preset?.fields[k] === f[k]
                        ? "预设"
                        : "本次配置"}
                  </span>
                </div>
              ))}
          </details>
          <div className="ig-tools">
            {preset && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => set(apply(draft, preset, items))}
              >
                恢复预设
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => open(asPreset(draft, items))}
            >
              另存预设
            </Button>
          </div>
          {review.errors.length > 0 && (
            <p role="alert" className="text-sm text-destructive">
              {review.errors.join(" · ")}
            </p>
          )}
          {review.warnings.length > 0 && (
            <p className="ig-sub">{review.warnings.join(" · ")}</p>
          )}
          {f.characterName && text("characterParams", "角色专属参数", true)}
          <Field title="创作步骤">
            <Choose
              value={f.stage || "直接生成"}
              options={distinct([
                ...stages,
                f.stage,
                "直接生成",
                "批量生成",
                "设定补图",
                "角色设定",
                "定妆",
                "场景设计",
                "联合生成",
                "局部修复",
                "后期调色",
              ])}
              change={(stage) => params({ ...f, stage })}
              label="创作步骤"
            />
          </Field>
        </aside>
      </div>
      <div className="ic-submit">
        <span className="ig-sub">
          {[
            f.provider,
            f.presetName || f.model,
            activePhotos.length + " 张输入",
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <Button variant="outline" onClick={() => show("recipe")}>
          <Save />
          保存为方案
        </Button>
        <Button variant="outline" onClick={() => show("batch")}>
          批量与对照
        </Button>
        <Button disabled={busy} onClick={submit}>
          <Images />
          {["批量创作", "对照实验"].includes(f.creationMode)
            ? "配置批次"
            : "创建生成任务"}
        </Button>
      </div>
      <Strip
        runs={runs}
        open={open}
        select={(p) => {
          display(p)
          pane("画布")
        }}
        branch={(i, p) => {
          drafts.fresh(apply(draft, i, items, p))
          display(undefined)
          pane("画布")
        }}
      />
      {modal === "recipe" && (
        <RecipeSave
          {...{ draft, items, commit, problem }}
          close={() => show("")}
        />
      )}
      {modal === "batch" && (
        <Batch
          {...{ draft, items, persist, problem }}
          saveRule={(rule) => {
            params({ ...f, rule })
            show("")
          }}
          close={() => show("")}
        />
      )}
      {modal === "compare" && (
        <Compare
          items={items}
          list={results.slice(0, 8)}
          open={open}
          busy={busy}
          problem={problem}
          persist={persist}
          start={drafts.fresh}
          applyItem={applySource}
          experiment={() => show("batch")}
          close={() => show("")}
          readOnly
        />
      )}
      <Dialog
        open={!!picker}
        onOpenChange={(v) => {
          if (!v) pick(null)
        }}
      >
        <DialogContent variant="reader" className="gap-4 p-5">
          <DialogTitle>选择{picker && labels[picker]}</DialogTitle>
          <Input
            value={query}
            onChange={(e) => search(e.target.value)}
            placeholder="搜索名称、标签或内容"
          />
          <div className="grid min-h-24 gap-2 overflow-auto sm:grid-cols-2">
            {choices.map((i) => (
              <button
                key={i.id}
                onClick={() => applySource(i)}
                className="flex min-w-0 items-center gap-3 rounded-lg border p-3 text-left hover:bg-accent"
              >
                {i.photos[0] && (
                  <span className="size-16 shrink-0 overflow-hidden rounded-lg">
                    <Picture photo={i.photos[0]} className="object-cover" />
                  </span>
                )}
                <span className="grid min-w-0 gap-1">
                  <strong className="truncate">{i.name}</strong>
                  <span className="line-clamp-2 text-xs text-muted-foreground">
                    {i.fields.prompt ||
                      i.fields.model ||
                      i.fields.tags ||
                      (group(i) ? "组合 · " : "") + i.photos.length + " 张图片"}
                  </span>
                </span>
              </button>
            ))}
          </div>
          {!choices.length && (
            <p>{query ? "没有匹配结果" : "还没有可选内容"}</p>
          )}
          {picker && picker !== "recipe" && (
            <Button
              onClick={() => {
                create(picker)
                pick(null)
              }}
            >
              新建{labels[picker]}
            </Button>
          )}
        </DialogContent>
      </Dialog>
    </main>
  )
}
