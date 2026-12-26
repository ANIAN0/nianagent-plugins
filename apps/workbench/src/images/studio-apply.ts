import { flow, prepareDraft, versions, web } from "./creation"
import {
  decode,
  hydrate,
  layers,
  params as parameters,
  stack,
} from "./generation"
import {
  applyPrompt,
  blank,
  characterSettings,
  defaultsFor,
  renderPrompt,
  subjects,
  type Fields,
  type Item,
  type Photo,
} from "./model"
import { addReference, keyOf } from "./reference-model"

export function overrides(f: Fields, c?: Item) {
  const o = decode<Fields>(c?.fields["override." + f.preset], {})
  const next = { ...f, ...o }
  if (o.stack === "[]") return stack(next, [])
  return next.stack ? stack(next, layers(next)) : next
}

// Imported runs link originals to the reference library. Keep that link while
// identifying which inputs belong to the selected character.
export function belongsTo(p: Photo, character?: Item) {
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
