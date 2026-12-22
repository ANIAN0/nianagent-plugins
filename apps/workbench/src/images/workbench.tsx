"use client"

import { references, isIdentity, group as isSet } from "./reference-model"
import { CreationLibrary } from "./creation-library"
import { Progress } from "./progress"
import { useDrafts } from "./drafts"
import { versions } from "./creation"
import { Models } from "./models"
import { ModelEditor } from "./model-fields"

import { References } from "./references"
import { ReferenceEditor } from "./reference-editor"
import { useEffect, useState } from "react"
import {
  Aperture,
  BookImage,
  Camera,
  CircleUserRound,
  FileText,
  History,
  Layers,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  X,
} from "lucide-react"
import { Button } from "@/ui/button"

import {
  WorkbenchShell,
  WorkbenchLoading,
  WorkbenchEmptyState,
} from "@/ui/workbench-shell"
import { Choose, Picture, Preview, useLocalPhotos } from "./controls"
import { Training } from "./training-page"
import { addCharacterSettings, Characters, type Workspace } from "./characters"
import { Gallery, Action, EditFields, Modal, Tools } from "./gallery"
import { linkedRun, statusOf, mark } from "./creation"
import {
  operation,
  storedDraft,
  localStorageSafeNotify,
  download,
  exportTasks,
  saveMany,
  request,
  save,
} from "./client"
import { Prompts, PromptEditor } from "./prompts"
import { Editor } from "./editor"
import { apply, Studio } from "./studio"
import {
  blank,
  collectionFor,
  inCollection,
  type Collection,
  pendingLabel,
  caption,
  labels,
  presets,
  validate,
  type Item,
  type Kind,
  type Photo,
} from "./model"

type Page = Kind | "studio" | "archive" | "training" | "trash"
const icons = {
  project: Layers,
  studio: Aperture,
  archive: Layers,
  training: SlidersHorizontal,
  trash: RotateCcw,
  character: CircleUserRound,
  prompt: FileText,
  reference: BookImage,
  recipe: Layers,
  asset: SlidersHorizontal,
  preset: SlidersHorizontal,
  run: History,
}
const titles = {
  ...labels,
  studio: "创作",
  archive: "归档",
  training: "模型训练",
  trash: "回收站",
}
const message = (e: unknown) =>
  e instanceof Error ? e.message : "操作失败，请重试"

function Library({
  items,
  kind,
  open,
  applyItem,
  persist,
  pack,
  removed,
}: Workspace & {
  kind: Page
  removed: () => void
  pack: (items: Item[], results: boolean) => void
}) {
  const [deleting, confirm] = useState<{
    list: Item[]
    clear: boolean
    blocks: string[]
    busy: boolean
  }>()
  async function purge(list: Item[], clear = false, commit = false) {
    confirm({ list, clear, blocks: [], busy: true })
    try {
      const res = await operation<{ blocks: string[]; kept?: string[] }>(
        commit ? "purgeTrash" : "checkTrash",
        { items: list.map(({ id, rev }) => ({ id, rev })), clear }
      )
      if (commit) {
        confirm(undefined)
        localStorageSafeNotify()
        if (res.kept?.length)
          window.alert(
            "记录已删除，以下文件无法安全清理，已保留：" + res.kept.join("、")
          )
        removed()
      } else confirm({ list, clear, blocks: res.blocks, busy: false })
    } catch (e) {
      confirm({ list, clear, blocks: [message(e)], busy: false })
    }
  }
  const [editing, edit] = useState<Item[]>([])
  const [filter, set] = useState("全部")
  const shelf = ["archive", "trash"].includes(kind)
  function restore(list: Item[], done?: () => void) {
    const ids = new Set(
      list.map((i) =>
        i.kind === "run" && i.previousShelf === "training" ? i.fields.job : i.id
      )
    )
    const group = items.filter(
      (i) =>
        list.includes(i) ||
        (i.previousShelf === "training" &&
          (ids.has(i.id) || ids.has(i.fields.job)))
    )
    persist(
      group
        .sort(
          (a, b) =>
            Number(a.kind === "training") - Number(b.kind === "training")
        )
        .map((i) => ({
          ...i,
          shelf: kind === "trash" ? i.previousShelf : "",
          previousShelf: "",
        })),
      done
    )
  }
  const rows = items.filter((i) =>
    shelf ? i.shelf === kind : !i.shelf && i.kind === kind
  )
  const tags = (i: Item) =>
    [
      labels[i.kind],
      ...(i.fields.tags || "").split(/[,，]/).map((t) => t.trim()),
      ...i.photos.map((p) => p.role),
      i.fields.provider,
      i.kind === "run" ? (i.outputs.length ? "已回填" : pendingLabel(i)) : "",
    ].filter(Boolean)
  const opts = Array.from(new Set(["全部", ...rows.flatMap(tags)]))
  const tiles = rows
    .filter(
      (i) =>
        !opts.includes(filter) || filter === "全部" || tags(i).includes(filter)
    )
    .map((item) => {
      const f = item.fields,
        Icon = icons[item.kind]
      return {
        id: item.id,
        item,
        title: item.name,
        photo: item.outputs[0] || item.photos[0],
        info:
          [
            f.characterName,
            f.tags,
            f.model,
            f.weight,
            item.photos.length && item.photos.length + " 张输入",
          ]
            .filter(Boolean)
            .join(" · ") || labels[item.kind],
        badge:
          item.kind === "run"
            ? item.outputs.length
              ? item.outputs.length + " 张成片"
              : pendingLabel(item)
            : !item.rev
              ? "内置"
              : labels[item.kind],
        search: [
          item.note,
          ...Object.values(f),
          ...item.photos.map(caption),
        ].join(" "),
        content: (
          <div className="grid gap-2 p-4">
            <Icon />
            <p className="line-clamp-3 text-sm">
              {f.resolved || f.prompt || f.model || item.note}
            </p>
          </div>
        ),
        footer: !shelf ? (
          <Action on={() => applyItem(item)}>
            <Camera />
            {item.kind === "run" ? "复用输入" : "用于创作"}
          </Action>
        ) : (
          <Tools>
            <Action on={() => restore([item])}>恢复</Action>
            {kind === "trash" && (
              <Action on={() => purge([item])}>永久删除</Action>
            )}
          </Tools>
        ),
      }
    })
  return (
    <main className="ig-page ig-records">
      {deleting && (
        <Modal
          title={deleting.clear ? "清空回收站" : "永久删除记录"}
          close={() => {
            if (!deleting.busy) confirm(undefined)
          }}
        >
          <p>
            共 {deleting.list.length}{" "}
            条业务记录，删除后无法恢复。媒体库原件、模型权重和外部文件均保留。
          </p>
          <div className="max-h-44 overflow-y-auto">
            {deleting.list.map((i) => (
              <p key={i.id}>
                {labels[i.kind]} · {i.name}
              </p>
            ))}
          </div>
          {deleting.busy ? (
            "正在处理…"
          ) : deleting.blocks.length ? (
            <>
              <b>暂时无法删除</b>
              {deleting.blocks.map((b, n) => (
                <p key={n}>{b}</p>
              ))}
            </>
          ) : (
            <Action
              active
              on={() => purge(deleting.list, deleting.clear, true)}
            >
              确认永久删除 {deleting.list.length} 条
            </Action>
          )}
          <Action disabled={deleting.busy} on={() => confirm(undefined)}>
            取消
          </Action>
        </Modal>
      )}
      <Gallery
        key={filter}
        tiles={tiles}
        size={218}
        selectable={(v) => !!v.item.rev}
        open={(v) => open(v.item)}
        placeholder={"搜索" + titles[kind]}
        empty={
          kind === "trash"
            ? "回收站为空"
            : kind === "archive"
              ? "暂无归档内容"
              : "暂无" + titles[kind]
        }
        tools={
          <>
            {" "}
            {kind === "trash" && (
              <Action disabled={!rows.length} on={() => purge(rows, true)}>
                清空回收站
              </Action>
            )}
            <Choose
              label="筛选"
              options={opts}
              value={opts.includes(filter) ? filter : "全部"}
              change={set}
            />
          </>
        }
        actions={(v, clear) => {
          const list = v.map((t) => t.item)
          return (
            <>
              {kind === "trash" && (
                <Action on={() => purge(list)}>批量永久删除</Action>
              )}
              {shelf ? (
                <Action on={() => restore(list, clear)}>恢复</Action>
              ) : (
                <>
                  {kind === "run" && (
                    <>
                      <Action on={() => pack(list, false)}>导出生成材料</Action>
                      <Action
                        disabled={!list.some((i) => i.outputs.length)}
                        on={() =>
                          pack(
                            list.filter((i) => i.outputs.length),
                            true
                          )
                        }
                      >
                        下载成片
                      </Action>
                      <Action
                        on={() =>
                          persist(
                            list.map((i) => ({
                              ...apply(blank("recipe"), i, items),
                              kind: "run",
                            })),
                            clear
                          )
                        }
                      >
                        重新创建
                      </Action>
                    </>
                  )}
                  {kind !== "run" && (
                    <Action on={() => edit(list)}>批量编辑</Action>
                  )}
                  <Action
                    on={() =>
                      persist(
                        list.map((i) => ({ ...i, shelf: "archive" })),
                        clear
                      )
                    }
                  >
                    归档
                  </Action>
                </>
              )}
              {kind !== "trash" && (
                <Action
                  on={() =>
                    persist(
                      list.map((i) => ({
                        ...i,
                        shelf: "trash",
                        previousShelf: i.shelf,
                      })),
                      clear
                    )
                  }
                >
                  移入回收站
                </Action>
              )}
            </>
          )
        }}
      />
      {!!editing.length && (
        <EditFields
          title="批量编辑"
          fields={{
            tags: "替换标签",
            ...(kind === "preset"
              ? { steps: "步数", cfg: "CFG", weight: "LoRA 权重", size: "尺寸" }
              : {}),
            ...(kind === "prompt"
              ? { negative: "负面提示词", model: "适用模型" }
              : {}),
          }}
          submit={(fields) =>
            persist(
              editing.map((i) => ({
                ...i,
                fields: { ...i.fields, ...fields },
              }))
            )
          }
          close={() => edit([])}
        />
      )}
    </main>
  )
}
export function ImageWorkbench() {
  const [page, navigate] = useState<Page>("studio")
  const [characterId, selectCharacter] = useState("")
  const [promptId, selectPrompt] = useState("")
  const [modelId, selectModel] = useState("")
  const [incoming, collect] = useState<Photo[]>([])
  const [catalog, register] = useState<Item[]>([])
  function visitModel(id: string) {
    go("preset")
    selectModel(id)
    if (id)
      window.history.replaceState(
        null,
        "",
        location.pathname + location.search + "#preset/" + id
      )
  }
  const [referenceId, selectReference] = useState("")
  function visitReference(id: string) {
    go("reference")
    selectReference(id)
    if (id)
      window.history.replaceState(
        null,
        "",
        location.pathname + location.search + "#reference/" + id
      )
  }
  function visitPrompt(id: string) {
    go("prompt")
    selectPrompt(id)
    window.history.replaceState(
      null,
      "",
      location.pathname + location.search + "#prompt/" + id
    )
  }
  function visit(id: string) {
    selectCharacter(id)
    window.history.replaceState(
      null,
      "",
      location.pathname + location.search + "#character/" + id
    )
    window.scrollTo({ top: 0 })
  }
  const [storage, setStorage] = useState("")
  const [loadingMore, more] = useState(false)
  const [ready, setReady] = useState(false)
  const scope = collectionFor(page)
  const [loaded, setLoaded] = useState<Collection>()
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [data, update] = useState<Item[] | null>(null)
  const rows = loaded === scope ? data : null
  const drafts = useDrafts()
  const { draft, set: setDraft } = drafts
  const [context, scopeTo] = useState<Record<string, string>>({})
  const [recordFilter, filterBy] = useState<Record<string, string>>({})

  useLocalPhotos(draft.photos, draft.outputs)
  const [editor, edit] = useState<Item | null>(null)
  const [preview, view] = useState<Photo | null>(null)
  const [problem, fail] = useState("")
  const [notice, notify] = useState("")
  const [busy, lock] = useState(false)
  const [again, setAgain] = useState<null | (() => void)>(null)
  const [retry, reload] = useState(0)
  useEffect(() => {
    operation<{ library: string; scope: string; configured: boolean }>(
      "storage"
    )
      .then((s) =>
        setStorage(
          s.library
            ? "托管库 " +
                s.library +
                (s.scope ? " / " + s.scope : "") +
                (s.configured ? "" : " · 未配置程序")
            : "本机存储"
        )
      )
      .catch(() => setStorage("存储状态未知"))
    function dirty() {
      return !!document.querySelector('[data-image-edited="true"]')
    }
    function changed(e: Event) {
      const field = e.target as HTMLElement
      const dialog = field.closest<HTMLElement>('[role="dialog"]')
      if (dialog && field.matches("input:not([type=search]),textarea,select"))
        dialog.dataset.imageEdited = "true"
    }
    function guard(e: BeforeUnloadEvent) {
      if (dirty()) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    const draftError = () => fail("本机草稿写入失败，请保持页面打开并保存记录")
    window.addEventListener("iw-draft-error", draftError)
    document.addEventListener("input", changed)
    window.addEventListener("beforeunload", guard)
    return () => {
      window.removeEventListener("iw-draft-error", draftError)
      document.removeEventListener("input", changed)
      window.removeEventListener("beforeunload", guard)
    }
  }, [])
  useEffect(() => {
    function refresh(e: Event) {
      if (e instanceof StorageEvent && e.key !== "iw-updated") return
      if (editor || busy || document.querySelector('[role="dialog"]')) {
        if (e.type === "storage")
          notify("其他窗口已保存，结束编辑后可刷新获取最新内容")
        return
      }
      reload((n) => n + 1)
    }
    window.addEventListener("storage", refresh)
    window.addEventListener("focus", refresh)
    return () => {
      window.removeEventListener("storage", refresh)
      window.removeEventListener("focus", refresh)
    }
  }, [editor, busy])
  useEffect(() => {
    let previous = location.hash
    function route(event?: HashChangeEvent) {
      if (
        event &&
        document.querySelector('[data-image-edited="true"]') &&
        !window.confirm("放弃未保存的编辑并离开？")
      ) {
        window.history.replaceState(null, "", event.oldURL || previous)
        return
      }
      previous = location.hash
      setReady(true)
      const [key, id] = location.hash.slice(1).split("/")
      navigate(
        key === "asset"
          ? "preset"
          : Object.hasOwn(titles, key)
            ? (key as Page)
            : "studio"
      )
      selectModel(["asset", "preset", "training"].includes(key) ? id || "" : "")
      selectReference(key === "reference" ? id || "" : "")
      selectPrompt(key === "prompt" ? id || "" : "")
      selectCharacter(key === "character" ? id || "" : "")
      edit(null)
      view(null)
      fail("")
      notify("")
    }
    const frame = requestAnimationFrame(() => route())
    window.addEventListener("hashchange", route)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener("hashchange", route)
    }
  }, [])
  useEffect(() => {
    if (!ready) return
    const controller = new AbortController()
    const histories =
      page === "training"
        ? []
        : page === "preset"
          ? ["asset", "preset", "recipe", "prompt"]
          : ["recipe", "prompt"]
    more(false)
    Promise.all([
      request({ signal: controller.signal }, scope, histories, (partial) => {
        if (!controller.signal.aborted && scope === "active" && !loaded) {
          setLoaded(scope)
          setCounts(partial.counts)
          update(partial.items)
          more(true)
        }
      }),
      scope === "training"
        ? request({ signal: controller.signal }, "active", [])
        : null,
    ])
      .then(([result, assets]) => {
        if (controller.signal.aborted) return
        more(false)
        if (assets) register([...assets.items, ...presets])
        if (scope === "active" && location.hash.startsWith("#run/"))
          edit(
            result.items.find(
              (x) => x.kind === "run" && x.id === location.hash.slice(5)
            ) || null
          )
        setLoaded(scope)
        setCounts(result.counts)
        update(result.items.sort((a, b) => b.updated - a.updated))
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          if (!loaded) setLoaded(undefined)
          more(false)
          fail(message(e))
        }
      })
    return () => controller.abort()
  }, [ready, retry, scope, page === "preset"])
  const items = inCollection(rows || [], scope)
  if (scope === "active") items.push(...presets)
  function persist(changes: Item[], done?: () => void) {
    void act(async () => {
      setAgain(() => () => persist(changes, done))
      const saved = await saveMany(changes, (m) => {
        if (page === "studio" && Object.keys(m).length)
          setDraft((d) => storedDraft(d, m))
      })
      setAgain(null)
      if (scope === "training")
        register((a) => [
          ...saved.filter((i) => !i.shelf),
          ...a.filter((i) => !saved.some((s) => s.id === i.id)),
        ])
      update((old) => [
        ...saved,
        ...(old || []).filter((i) => !saved.some((v) => v.id === i.id)),
      ])
      setCounts((previous) => {
        const next = { ...previous }
        for (const v of saved) {
          const old =
            rows?.find((i) => i.id === v.id) ||
            (scope === "training" && catalog.find((i) => i.id === v.id))
          if (old) {
            const k = old.shelf || old.kind
            next[k] = Math.max(0, (next[k] || 0) - 1)
          }
          const k = v.shelf || v.kind
          next[k] = (next[k] || 0) + 1
        }
        return next
      })
      if (editor && saved.some((x) => x.id === editor.id))
        edit(saved.find((x) => x.id === editor.id) || null)
      done?.()
      if (saved.every((i) => i.kind === "run" && !i.shelf && i.rev === 1)) {
        scopeTo({
          project: saved[0].fields.project || "",
          scene: saved[0].fields.scene || "",
        })
        filterBy({})
        go("run")
      }
      notify("已保存 " + saved.length + " 条记录")
    })
  }
  function start(i: Item) {
    drafts.fresh(i)
    go("studio")
  }
  const workspace = {
    train: (photos: Photo[]) => {
      collect(photos)
      go("training")
    },
    items,
    open,
    applyItem,
    start,
    persist,
    pack: (list: Item[], results: boolean) =>
      void act(() =>
        exportTasks(
          list.map((i) => linkedRun(i, items)),
          results
        )
      ),
  }
  const count = (id: Page) =>
    id === "training"
      ? undefined
      : rows && collectionFor(id) === scope
        ? id === "reference"
          ? references(items).filter((r) => !isSet(r) && !isIdentity(r)).length
          : items.filter((i) => (i.shelf || i.kind) === id).length
        : (counts[id] || 0) + (id === "preset" ? presets.length : 0)
  function go(id: Page) {
    if (
      !busy &&
      !editor &&
      document.querySelector('[data-image-edited="true"]') &&
      !window.confirm("离开当前编辑？")
    )
      return
    window.history.replaceState(
      null,
      "",
      location.pathname + location.search + "#" + id
    )
    navigate(id)
    selectModel("")
    selectCharacter("")
    selectPrompt("")
    selectReference("")
    edit(null)
    fail("")
    notify("")
    window.scrollTo({ top: 0 })
  }
  function problemAtTop(msg: string) {
    fail(msg)
    if (!editor) window.scrollTo({ top: 0, behavior: "smooth" })
  }
  function open(item: Item | null) {
    if (page === "training" && item?.kind === "run" && !item.shelf) {
      go("run")
      window.history.replaceState(null, "", "#run/" + item.id)
      return
    }
    if (page === "training" && item && !item.shelf) {
      if (item.kind === "character") {
        go("character")
        visit(item.id)
        return
      }
      if (item.kind === "prompt") return visitPrompt(item.id)
      if (item.kind === "reference") return visitReference(item.id)
    }
    if (page === "training" && item?.kind === "preset" && !item.id) {
      edit(item)
      return
    }
    if (
      item?.kind === "preset" &&
      item.fields.reason === "从生成记录保存新版本" &&
      !item.shelf
    ) {
      edit(item)
      return
    }
    if (item?.kind === "asset" && !item.shelf && page === "training") {
      if (item.id) visitModel(item.id)
      else edit(item)
      return
    }
    if (item?.kind === "preset" && item.id && !item.shelf && page !== "preset")
      return visitModel(item.id)
    if (item && collectionFor(item.shelf || "") !== scope) return
    if (
      item?.kind === "prompt" &&
      item.rev &&
      page !== "prompt" &&
      !item.shelf
    ) {
      visitPrompt(item.id)
      return
    }
    if (
      item?.kind === "reference" &&
      item.rev &&
      !item.shelf &&
      page !== "reference"
    )
      return visitReference(item.id)
    edit(item)
    fail("")
    notify("")
  }
  function create(k: Kind) {
    if (k === "recipe" || k === "run") go("studio")
    else open(blank(k))
  }
  function applyItem(i: Item, p?: Photo) {
    if (scope !== "active" || i.shelf) return
    const next = apply(draft, i, items, p)
    if (i.kind === "run" || i.kind === "recipe") drafts.fresh(next)
    else setDraft(next)
    go("studio")
  }
  async function act(fn: () => Promise<void>) {
    if (busy) return
    lock(true)
    setAgain(null)
    fail("")
    notify("")
    try {
      await fn()
    } catch (e) {
      problemAtTop(message(e))
    } finally {
      lock(false)
    }
  }
  function commit(item: Item, done?: () => void) {
    const issue = validate(item)
    if (issue) return problemAtTop(issue)
    void act(async () => {
      let mapping: Record<string, string> = {}
      setAgain(() => () => commit(item, done))
      const saved = await save(item, (m) => {
        mapping = m
      })
      setAgain(null)
      done?.()
      if (!item.rev)
        setCounts((old) => ({
          ...old,
          [saved.kind]: (old[saved.kind] || 0) + 1,
        }))
      update((old) => [saved, ...(old || []).filter((i) => i.id !== saved.id)])
      if (!editor) {
        const retained = storedDraft(draft, mapping)
        setDraft({
          ...retained,
          fields:
            saved.kind === "recipe"
              ? {
                  ...retained.fields,
                  recipe: saved.id,
                  recipeName: saved.name,
                  recipeRev: String(versions(saved)),
                }
              : saved.kind === "run"
                ? { ...retained.fields, lastRun: saved.id }
                : retained.fields,
        })
        if (saved.kind === "run") {
          scopeTo({
            project: saved.fields.project || "",
            scene: saved.fields.scene || "",
          })
          filterBy({})
          go("run")
          open(saved)
          return
        }
      } else if (page === "studio" && !item.rev) {
        setDraft(apply(draft, saved, items))
      }
      open(null)
      if (page === "character" && saved.kind === "character") visit(saved.id)
      notify(labels[item.kind] + "已保存")
    })
  }
  function remove(item: Item) {
    persist([{ ...item, shelf: "trash", previousShelf: item.shelf }], () => {
      open(null)
      if (item.kind === "character") visit("")
    })
  }
  const group = (label: string, keys: Page[]) => ({
    label,
    items: keys.map((id) => ({
      id,
      title: titles[id],
      icon: icons[id],
      badge: id === "studio" || !loaded ? undefined : count(id),
    })),
  })
  const reset = () => {
    if (window.confirm("清空当前创作草稿？")) {
      setDraft(blank("recipe"))
      go("studio")
    }
  }
  return (
    <WorkbenchShell
      title="影像工作台"
      mastWidth="184px"
      activeNavId={page}
      navDisabled={!rows || busy || loadingMore}
      navGroups={[
        group("工作区", ["studio", "recipe", "run"]),
        group("创作资产", [
          "character",
          "prompt",
          "reference",
          "preset",
          "training",
        ]),
        group("整理", ["archive", "trash"]),
      ]}
      onSelectNav={(id) => {
        filterBy({})
        if (page === "studio")
          scopeTo({
            project: draft.fields.project || "",
            scene: draft.fields.scene || "",
          })
        go(id as Page)
      }}
      topbarLeft={
        <div className="min-w-0">
          <h1 className="truncate text-sm font-semibold">{titles[page]}</h1>
          <div
            className="truncate text-xs text-muted-foreground"
            title={storage}
          >
            {storage}
          </div>
        </div>
      }
      topbarActions={
        rows &&
        (page === "studio" ? (
          <Button variant="ghost" onClick={reset} disabled={busy}>
            <RotateCcw />
            重置草稿
          </Button>
        ) : page === "archive" ||
          page === "training" ||
          page === "trash" ||
          (page === "character" && characterId) ? null : (
          <Button disabled={busy} onClick={() => create(page as Kind)}>
            <Plus />
            {page === "run" || page === "recipe"
              ? "前往创作"
              : page === "preset"
                ? "新建预设"
                : "新建" + titles[page]}
          </Button>
        ))
      }
    >
      <Progress />
      {loadingMore && (
        <div role="status" className="p-2">
          正在加载关联记录…
        </div>
      )}
      {!rows || !drafts.ready ? (
        problem ? (
          <WorkbenchEmptyState
            title={problem}
            action={
              <Button
                onClick={() => {
                  fail("")
                  reload(retry + 1)
                }}
              >
                重新加载
              </Button>
            }
          />
        ) : (
          <WorkbenchLoading label="正在打开影像库" />
        )
      ) : (
        <>
          {!editor && (problem || notice) && (
            <div
              className={
                "flex items-center justify-between gap-2 border-b px-4 py-2 text-sm " +
                (problem ? "text-destructive" : "text-primary")
              }
              role="status"
            >
              {problem || notice}
              {problem && again && <Action on={again}>重试</Action>}
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="关闭提示"
                onClick={() => {
                  fail("")
                  notify("")
                }}
              >
                <X />
              </Button>
            </div>
          )}

          {page === "studio" ? (
            <Studio
              drafts={drafts}
              persist={persist}
              problem={problem}
              records={() => {
                scopeTo({
                  project: draft.fields.project || "",
                  scene: draft.fields.scene || "",
                })
                filterBy({})
                go("run")
              }}
              draft={draft}
              set={setDraft}
              {...{
                items,
                view,
                commit,
                busy: busy || loadingMore,
                create,
                open,
              }}
              fail={problemAtTop}
            />
          ) : (
            <div inert={busy} className="min-w-0">
              {(page === "prompt" &&
                promptId &&
                !items.some((i) => i.kind === "prompt" && i.id === promptId)) ||
              (page === "character" &&
                characterId &&
                !items.some(
                  (i) => i.kind === "character" && i.id === characterId
                )) ? (
                <WorkbenchEmptyState
                  title="此内容不在当前工作区"
                  action={
                    <Button onClick={() => go(page)}>
                      返回{titles[page]}库
                    </Button>
                  }
                />
              ) : page === "run" || page === "recipe" ? (
                <CreationLibrary
                  key={page}
                  {...workspace}
                  kind={page}
                  busy={busy}
                  problem={problem}
                  filter={{ ...recordFilter, ...context }}
                  change={(v) => {
                    const { project = "", scene = "", ...rest } = v
                    scopeTo({ project, scene })
                    filterBy(rest)
                  }}
                />
              ) : page === "preset" ? (
                <Models
                  {...workspace}
                  id={modelId}
                  visit={visitModel}
                  busy={busy}
                  problem={problem}
                />
              ) : page === "reference" ? (
                <References
                  {...workspace}
                  id={referenceId}
                  visit={visitReference}
                  busy={busy}
                  problem={problem}
                />
              ) : page === "prompt" ? (
                <Prompts
                  {...workspace}
                  id={promptId}
                  visit={visitPrompt}
                  problem={problem}
                  busy={busy}
                />
              ) : page === "character" ? (
                <Characters {...workspace} id={characterId} visit={visit} />
              ) : page === "training" ? (
                <main className="ig-page">
                  <Training
                    key={modelId}
                    incoming={incoming}
                    consume={() => collect([])}
                    busy={busy}
                    problem={problem}
                    {...workspace}
                    catalog={catalog}
                    focus={modelId}
                  />
                </main>
              ) : (
                <Library
                  removed={() => {
                    update(null)
                    reload((n) => n + 1)
                    notify("已永久删除，媒体原件已保留")
                  }}
                  key={page}
                  kind={page}
                  {...workspace}
                />
              )}
            </div>
          )}
          {editor?.shelf ? (
            <ShelfDetails
              item={editor}
              items={items}
              open={open}
              close={() => open(null)}
            />
          ) : editor?.kind === "asset" || editor?.kind === "preset" ? (
            <ModelEditor
              key={editor.id || editor.kind}
              items={page === "training" ? catalog : items}
              initial={editor}
              persist={persist}
              close={() => open(null)}
              after={(v) => {
                if (page === "studio" && v.kind === "preset")
                  setDraft(apply(draft, { ...v, rev: v.rev + 1 }, items))
                else visitModel(v.id)
              }}
              problem={problem}
              busy={busy}
            />
          ) : editor?.kind === "reference" ? (
            <ReferenceEditor
              key={editor.id || "new-ref"}
              initial={editor}
              items={items}
              persist={persist}
              close={() => open(null)}
              problem={problem}
              busy={busy}
              after={(i) => {
                if (page === "reference") visitReference(i.id)
                else if (page === "studio") setDraft(apply(draft, i, items))
              }}
            />
          ) : editor?.kind === "prompt" ? (
            <PromptEditor
              initial={editor}
              items={items}
              close={() => open(null)}
              persist={persist}
              busy={busy}
              problem={problem}
              after={(p) => {
                if (page === "prompt") visitPrompt(p.id)
                else if (page === "studio") setDraft(apply(draft, p, items))
              }}
            />
          ) : (
            editor && (
              <Editor
                key={(editor.id || editor.kind) + editor.rev}
                initial={editor}
                persist={persist}
                train={workspace.train}
                {...{
                  items,
                  open,
                  applyItem,
                  view,
                  problem,
                  busy,
                  commit,
                  remove,
                }}
                close={() => open(null)}
                exportTask={(i) =>
                  void act(async () => {
                    await download(linkedRun(i, items))
                    if (
                      i.kind === "run" &&
                      !i.shelf &&
                      statusOf(i) === "待执行"
                    ) {
                      const saved = await save(mark(i, { state: "已导出" }))
                      update((rows) => [
                        saved,
                        ...(rows || []).filter((x) => x.id !== saved.id),
                      ])
                      edit(saved)
                    }
                  })
                }
                promote={(p, c) => {
                  if (c) {
                    const output = {
                      ...p,
                      origin: editor.id,
                      tags: editor.meta?.["tags." + p.src] ?? p.tags ?? "",
                    }
                    persist([addCharacterSettings(c, [output])], () =>
                      open(null)
                    )
                    return
                  }
                  open({
                    ...blank("reference"),
                    name: editor.name,
                    photos: [{ ...p, origin: editor.id, role: "风格" }],
                  })
                }}
              />
            )
          )}
          <Preview photo={preview} close={() => view(null)} />
        </>
      )}
    </WorkbenchShell>
  )
}

function ShelfDetails({
  item,
  items,
  open,
  close,
}: {
  item: Item
  items: Item[]
  open: (i: Item) => void
  close: () => void
}) {
  const f = item.fields
  const linked = items.filter(
    (i) =>
      i.id !== item.id &&
      (i.fields.promptId === item.id ||
        i.id === f.promptId ||
        i.fields.character === item.id ||
        i.fields.preset === item.id ||
        i.photos.some((p) => p.origin === item.id))
  )
  const photos = [...item.outputs, ...item.photos]
  return (
    <Modal title={item.name} close={close}>
      <Tools>
        <b>{labels[item.kind]}</b>
        {[
          f.characterName,
          f.promptName,
          f.presetName,
          f.model,
          f.checkpoint && f.checkpoint + " 步",
          f.seed && "Seed " + f.seed,
        ]
          .filter(Boolean)
          .join(" · ")}
      </Tools>
      {!!photos.length && (
        <div className="grid gap-2 sm:grid-cols-2">
          {photos.map((p, n) => (
            <figure key={n}>
              <div className="h-64 overflow-hidden rounded-lg bg-muted">
                <Picture photo={p} className="object-contain" />
              </div>
              <figcaption className="ig-sub wrap-anywhere">
                {caption(p)}
              </figcaption>
            </figure>
          ))}
        </div>
      )}
      <p className="ip-copy">{f.resolved || f.prompt || f.identity}</p>
      {f.negative && <p className="ip-copy">负面提示词　{f.negative}</p>}
      <p className="ig-sub wrap-anywhere whitespace-pre-wrap">
        {[f.lora, f.extra, f.source, item.note].filter(Boolean).join("\n")}
      </p>
      {!!linked.length && (
        <>
          <b>同区关联 · {linked.length}</b>
          {linked.map((i) => (
            <button
              className="text-left wrap-anywhere hover:underline"
              key={i.id}
              onClick={() => open(i)}
            >
              {i.name}
            </button>
          ))}
        </>
      )}
    </Modal>
  )
}
