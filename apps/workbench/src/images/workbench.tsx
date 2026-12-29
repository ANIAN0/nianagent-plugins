"use client"

import { useIncoming } from "@/workbench/transfer-actions"
import { references, isIdentity, group as isSet } from "./reference-model"
import { CreationLibrary } from "./creation-library"
import { Progress } from "./progress"
import { useDrafts } from "./drafts"
import { versions } from "./creation"
import { Models } from "./models"
import { ModelEditor } from "./model-fields"

import { References } from "./references"
import { ReferenceEditor } from "./reference-editor"
import { Suspense, lazy, useEffect, useEffectEvent, useRef, useState } from "react"
import { Plus, RotateCcw, X } from "lucide-react"
import { Button } from "@/ui/button"

import {
  WorkbenchShell,
  WorkbenchLoading,
  WorkbenchEmptyState,
} from "@/ui/workbench-shell"
import { Preview, useLocalPhotos } from "./controls"
import { addCharacterSettings, Characters } from "./characters"
import { Action } from "./gallery"
import { linkedRun, statusOf, mark } from "./creation"
import {
  operation,
  storedDraft,
  download,
  exportTasks,
  saveMany,
  request,
  save,
} from "./client"
import { Prompts, PromptEditor } from "./prompts"
import { Editor } from "./editor"
import { Studio } from "./studio"
import { resolveProjectId, type ProjectDirectory } from "./workspace-types"
import { apply } from "./studio-apply"
import {
  ShelfDetails,
  ShelfLibrary,
  pageIcons as icons,
  pageTitles as titles,
  type Page,
} from "./shelf-library"
import {
  blank,
  collectionFor,
  inCollection,
  type Collection,
  labels,
  presets,
  validate,
  type Item,
  type Kind,
  type Photo,
} from "./model"

const TrainingLab = lazy(() => import("./training-lab"))
const message = (e: unknown) =>
  e instanceof Error ? e.message : "操作失败，请重试"

function readMoonContextProjectId(): string {
  try {
    const raw = new URLSearchParams(location.search).get("moonContext")
    if (!raw) return ""
    const json = raw.trim().startsWith("{") ? raw : new TextDecoder().decode(
      Uint8Array.from(atob(raw.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))
    )
    const parsed = JSON.parse(json)
    for (const key of ["projectId", "workspaceId"]) {
      const value = parsed?.[key]
      if (typeof value === "string" && value.trim()) return value.trim()
    }
    return ""
  } catch {
    return ""
  }
}
export function ImageWorkbench() {
  const handoffId = useIncoming()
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
  const [studioAsset, setStudioAsset] = useState<Item | null>(null)
  const [studioDraftTick, setStudioDraftTick] = useState(0)
  const lastLoadedAt = useRef(0)
  const lastRevision = useRef("")
  const appliedProjectContext = useRef(false)
  useEffect(() => {
    if (appliedProjectContext.current || !rows || !drafts.ready || loadingMore || scope !== "active") return
    const id = readMoonContextProjectId()
    if (!id) return
    const controller = new AbortController()
    function applyContext(projects: ProjectDirectory["items"]) {
      if (controller.signal.aborted || !rows) return
      const target = resolveProjectId(id, projects)
      const matched = rows.find((item) =>
        item.kind === "project" && !item.shelf &&
        resolveProjectId(item.fields.projectId || item.fields.workspaceId || "", projects) === target
      )
      if (!matched) return
      appliedProjectContext.current = true
      scopeTo({ project: matched.id, scene: "" })
      setDraft((d) => d.fields.project ? d : {
        ...d, fields: { ...d.fields, project: matched.id, scene: "" },
      })
    }
    operation<ProjectDirectory>("workspaces", {}, controller.signal)
      .then((res) => applyContext(res.items))
      .catch(() => applyContext([]))
    return () => controller.abort()
  }, [rows, drafts.ready, loadingMore, scope, setDraft])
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
      if (e.type === "focus" && Date.now() - lastLoadedAt.current < 15000) {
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
  const collectionState = useEffectEvent(() => ({ loaded, rows }))
  const presetPage = page === "preset"
  useEffect(() => {
    if (!ready) return
    const controller = new AbortController()
    const { loaded, rows } = collectionState()
    const histories =
      scope === "training"
        ? []
        : presetPage
          ? ["asset", "preset", "recipe", "prompt"]
          : ["recipe", "prompt"]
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
        lastLoadedAt.current = Date.now()
        const revKey = JSON.stringify([scope, histories, result.revision])
        if (assets) register([...assets.items, ...presets])
        if (scope === "active" && location.hash.startsWith("#run/"))
          edit(
            result.items.find(
              (x) => x.kind === "run" && x.id === location.hash.slice(5)
            ) || null
          )
        setLoaded(scope)
        if (lastRevision.current === revKey && rows) return
        lastRevision.current = revKey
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
  }, [ready, retry, scope, presetPage])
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
    setStudioDraftTick((n) => n + 1)
    go("studio")
  }
  const workspace = {
    train: (photos: Photo[]) => {
      if (photos.some((p) => p.mediaType === "video")) return problemAtTop("图片训练数据集不能包含视频")
      collect(photos)
      go("training")
    },
    items,
    open,
    openInStudio,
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
  function openInStudio(runId: string) {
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
      location.pathname + location.search + "#studio/" + runId
    )
    navigate("studio")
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
    setStudioDraftTick((n) => n + 1)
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
      if (!item.rev)
        setCounts((old) => ({
          ...old,
          [saved.kind]: (old[saved.kind] || 0) + 1,
        }))
      update((old) => [saved, ...(old || []).filter((i) => i.id !== saved.id)])
      done?.()
      if (!editor && page === "studio" && saved.kind === "run") return
      if (!editor) {
        if (saved.kind === "recipe" || (saved.kind === "run" && !item.rev)) {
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
                : { ...retained.fields, lastRun: saved.id },
          })
        }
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
        setStudioAsset(saved)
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
    const prompt = document.querySelector('[data-studio-dirty="true"]')
      ? "放弃未保存的任务修改并清空当前创作草稿？"
      : "清空当前创作草稿？"
    if (window.confirm(prompt)) {
      setDraft(blank("recipe"))
      setStudioDraftTick((n) => n + 1)
      if (page !== "studio") go("studio")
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
        group("创作资产", ["character", "prompt", "reference", "preset"]),
        group("训练实验室", ["training"]),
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
            {handoffId ? "请在目标编辑区选择「接收社媒素材」" : storage}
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
              draftTick={studioDraftTick}
              incomingAsset={studioAsset}
              consumeIncomingAsset={() => setStudioAsset(null)}
              iterateOutput={(run, output) => applyItem(run, output)}
              promoteOutput={(run, p, c) => {
                if (c) {
                  const output = {
                    ...p,
                    origin: run.id,
                    tags: run.meta?.["tags." + p.src] ?? p.tags ?? "",
                  }
                  persist([addCharacterSettings(c, [output])], () =>
                    notify(`已将成片加入角色「${c.name}」设定图`)
                  )
                  return
                }
                open({
                  ...blank("reference"),
                  name: run.name,
                  photos: [{ ...p, origin: run.id, role: "风格" }],
                })
              }}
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
                  openInStudio={openInStudio}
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
                <Suspense fallback={<WorkbenchLoading label="正在打开训练实验室" />}>
                  <TrainingLab
                    key={modelId}
                    incoming={incoming}
                    consume={() => collect([])}
                    busy={busy}
                    problem={problem}
                    {...workspace}
                    catalog={catalog}
                    focus={modelId}
                  />
                </Suspense>
              ) : (
                <ShelfLibrary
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
                  setStudioAsset({ ...v, rev: v.rev + 1 })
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
                else if (page === "studio") {
                  // Saving an output to the library must not change the run's inputs.
                  if (editor.photos.some((photo) => photo.origin))
                    notify("成片已存为参考素材")
                  else setStudioAsset(i)
                }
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
                else if (page === "studio") setStudioAsset(p)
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
