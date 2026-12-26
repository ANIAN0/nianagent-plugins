import { useState } from "react"
import { ArrowLeft, ArrowRight, Camera, ExternalLink, Link2, X } from "lucide-react"
import { Button } from "@/ui/button"
import { DropdownMenuItem } from "@/ui/dropdown-menu"
import { Choose, Field, isVideo, Picture } from "./controls"
import { Action, Gallery, Modal, Tools, type Tile } from "./gallery"
import { references } from "./reference-model"
import { byTime, pickOf, statusOf } from "./creation"
import type { Workspace } from "./workspace-types"
import {
  blank,
  caption,
  defaultsFor,
  type Item,
  type Photo,
} from "./model"
import {
  Tabs,
  build,
  cover,
  creations,
  fresh,
  history,
  live,
  moveDefaultRef,
  promptOf,
  selectionKey,
  setDefaultRefs,
  split,
  statusTone,
  thumb,
  titleOf,
  unique,
  type DetailProps,
} from "./character-model"
import { ConfirmRemoval, type Removal } from "./character-tools"
import { Assets, TagEditor } from "./character-assets"

type Creation = ReturnType<typeof creations>[number]
function CreationGallery({
  groups,
  visit,
  persist,
  trash,
}: {
  groups: Creation[]
  visit: (id: string) => void
  persist: Workspace["persist"]
  trash: (runs: Item[], count: number, clear: () => void) => void
}) {
  const [tagging, tag] = useState("")
  const [filter, setFilter] = useState("全部")
  const tags = unique(groups.flatMap((g) => g.tags))
  const active = tags.includes(filter) ? filter : "全部"
  return (
    <Gallery
      key={active}
      tiles={
        active === "全部"
          ? groups
          : groups.filter((g) => g.tags.includes(active))
      }
      open={(g) => visit(g.id)}
      openLabel="查看创作"
      size={222}
      placeholder="搜索创作、标签、提示词或模型"
      empty="还没有创作"
      tools={
        tags.length > 0 && (
          <Choose
            label="按标签筛选"
            options={["全部", ...tags]}
            value={active}
            change={setFilter}
          />
        )
      }
      removal={{
        label: "删除创作",
        request: (v, clear) =>
          trash(
            v.flatMap((g) => g.attempts),
            v.length,
            clear
          ),
      }}
      actions={(v) => (
        <>
          <Action
            active={tagging === selectionKey(v)}
            on={() => tag(tagging === selectionKey(v) ? "" : selectionKey(v))}
          >
            编辑标签
          </Action>
          {v.length === 1 && (
            <Action on={() => visit(v[0].id)}>查看创作</Action>
          )}
        </>
      )}
      photoMenu={(v, _clear, compact) =>
        !compact && (
          <DropdownMenuItem onClick={() => tag(selectionKey(v))}>
            编辑标签
          </DropdownMenuItem>
        )
      }
      selectionPanel={(v) =>
        tagging === selectionKey(v) && (
          <TagEditor
            key={tagging}
            rows={v.map((g) => g.tags)}
            suggestions={tags}
            close={() => tag("")}
            save={(add, del) =>
              persist(
                v.flatMap((g) => {
                  const creationTags = unique([
                    ...g.tags.filter((name) => !del.has(name)),
                    ...add,
                  ]).join(",")
                  return g.attempts.map((i) => ({
                    ...i,
                    meta: { ...i.meta, creationTags },
                  }))
                }),
                () => tag("")
              )
            }
          />
        )
      }
    />
  )
}

export function Detail(w: DetailProps) {
  const { c, items, back, open, openInStudio, start, applyItem, persist } = w
  const [focus, preview] = useState<Photo | null>(null)
  const [notice, setNotice] = useState("")
  const photos = live(c),
    runs = history(items, c)
  const defaultRefs = defaultsFor(c)
  const [tab, set] = useState(() =>
    photos.some((p) => p.role !== "原图")
      ? "设定图"
      : photos.some((p) => p.role === "原图")
        ? "原图"
        : "设定图"
  )
  const [selected, select] = useState("")
  const [removing, remove] = useState<Removal | null>(null)
  const groups = creations(runs)
  const group = groups.find((g) => g.attempts.some((i) => i.id === selected))
  const first = group?.attempts[0]
  const counts = {
    原图: photos.filter((p) => p.role === "原图").length,
    设定图: photos.filter((p) => p.role !== "原图").length,
    创作: groups.length,
    成片: runs.reduce((n, i) => n + i.outputs.length, 0),
  }
  function visit(name: string, id = "") {
    set(name)
    select(id)
  }
  const viewCreation = (i: Item) => visit("创作", i.id)
  function goStudio(i: Item) {
    if (openInStudio) openInStudio(i.id)
    else open(i)
  }
  async function copyRunLink(i: Item) {
    const share = `${window.location.origin}${window.location.pathname}${window.location.search}#studio/${i.id}`
    try {
      await navigator.clipboard.writeText(share)
      setNotice(`已复制创作链接（${i.name}）`)
    } catch {
      setNotice(`创作 ID：${i.id}`)
    }
  }
  function trash(list: Item[], count: number, clear: () => void) {
    const outputs = list.reduce((n, i) => n + i.outputs.length, 0)
    remove({
      title: count ? "删除 " + count + " 个创作？" : "删除这次尝试？",
      description:
        list.length +
        " 次尝试及其 " +
        outputs +
        " 个成片将移入回收站，可恢复。媒体库原件保留。",
      action: "移入回收站",
      confirm: () =>
        persist(
          list.map((i) => ({
            ...i,
            previousShelf: i.shelf,
            shelf: "trash" as const,
          })),
          clear
        ),
    })
  }
  return (
    <main className="ig-page">
      <Tools>
        <Action on={back}>
          <ArrowLeft />
          角色库
        </Action>
        {notice && (
          <span role="status" className="text-xs text-primary">
            {notice}
          </span>
        )}
      </Tools>
      <div className="grid gap-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center gap-4">
          <div className="h-24 w-20 shrink-0 overflow-hidden rounded-xl bg-muted">
            {cover(c) && (
              <Picture photo={cover(c)!} className="object-cover object-top" />
            )}
          </div>
          <div className="grid min-w-40 flex-1 gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-semibold">{c.name}</h2>
              {c.fields.group && (
                <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                  {c.fields.group}
                </span>
              )}
              {c.fields.alias && (
                <span className="text-xs text-muted-foreground">
                  别名：{c.fields.alias}
                </span>
              )}
            </div>
            {(c.fields.identity || c.note) && (
              <p className="line-clamp-3 text-sm whitespace-pre-wrap text-muted-foreground">
                {[c.fields.identity, c.note].filter(Boolean).join(" · ")}
              </p>
            )}
            {c.fields.tags && <p className="ig-sub">{c.fields.tags}</p>}
          </div>
          <Tools>
            <Action on={() => open(c)}>编辑角色</Action>
            <Action active on={() => start(build(c, items))}>
              <Camera />
              开始创作
            </Action>
          </Tools>
        </div>

        {/* Default Reference Photos Strip */}
        <div className="grid gap-2 border-t pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium">
              默认参考图 ({defaultRefs.length})
            </span>
            <span className="text-muted-foreground">
              创作页选此角色时自动带入 · 第 1 张为脸型基准
            </span>
          </div>
          {defaultRefs.length > 0 ? (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {defaultRefs.map((p, idx) => (
                <div
                  key={p.src}
                  className="grid w-20 shrink-0 gap-1 rounded-lg border bg-background p-1"
                >
                  <button
                    type="button"
                    onClick={() => preview(p)}
                    title={caption(p)}
                    className="relative aspect-square w-full overflow-hidden rounded bg-muted"
                  >
                    <Picture
                      photo={p}
                      className="h-full w-full object-cover object-top"
                    />
                    <span
                      className={
                        "absolute top-0.5 left-0.5 rounded px-1 py-0.5 text-[10px] font-medium text-white " +
                        (idx === 0 ? "bg-primary" : "bg-black/70")
                      }
                    >
                      {idx === 0 ? "基准 1" : idx + 1}
                    </span>
                  </button>
                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => persist([moveDefaultRef(c, p.src, -1)])}
                      className="rounded p-0.5 hover:bg-muted disabled:opacity-30"
                      title="左移"
                    >
                      <ArrowLeft className="size-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === defaultRefs.length - 1}
                      onClick={() => persist([moveDefaultRef(c, p.src, 1)])}
                      className="rounded p-0.5 hover:bg-muted disabled:opacity-30"
                      title="右移"
                    >
                      <ArrowRight className="size-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => persist([setDefaultRefs(c, [p.src], false)])}
                      className="rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      title="取消默认参考"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              尚未设置默认参考图。在下方「原图」或「设定图」中选中图片，点击「设为默认参考」即可固定带入顺序。
            </p>
          )}
        </div>
      </div>
      <div className="ig-tabs">
        {Object.entries(counts).map(([name, count]) => (
          <button
            key={name}
            aria-pressed={tab === name}
            onClick={() => visit(name)}
          >
            {name} <span className="tabular-nums">{count}</span>
          </button>
        ))}
      </div>
      {tab !== "创作" ? (
        <Assets
          key={tab}
          {...w}
          tab={tab}
          runs={runs}
          viewCreation={viewCreation}
        />
      ) : !group || !first ? (
        <CreationGallery
          groups={groups}
          visit={select}
          persist={w.persist}
          trash={trash}
        />
      ) : (
        <>
          <Tools>
            <Action on={() => select("")}>
              <ArrowLeft />
              全部创作
            </Action>
            <strong className="min-w-0 flex-1">{group.title}</strong>
            <Action active on={() => applyItem(first)}>
              再试一次
            </Action>
          </Tools>
          <section className="ig-card">
            {first.photos.some((p) => !p.disabled) && (
              <Tools>
                {first.photos
                  .filter((p) => !p.disabled)
                  .map((p, n) => (
                    <button
                      key={n}
                      title={caption(p)}
                      onClick={() => preview(p)}
                    >
                      {thumb(p)}
                    </button>
                  ))}
              </Tools>
            )}
            <p className="whitespace-pre-wrap">
              {promptOf(first) || "未记录提示词"}
            </p>
            {first.fields.negative && (
              <details>
                <summary>负面提示词</summary>
                {first.fields.negative}
              </details>
            )}
          </section>
          <Tools>
            <b>{group.info}</b>
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive"
              onClick={() => trash(group.attempts, 1, () => select(""))}
            >
              删除创作
            </Button>
          </Tools>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {group.attempts.map((i, n) => {
              const st = statusOf(i)
              return (
                <div
                  key={i.id}
                  className="grid min-w-64 shrink-0 gap-2 rounded-xl border bg-card p-3"
                >
                  <button
                    type="button"
                    className="grid gap-1 text-left"
                    onClick={() => goStudio(i)}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <b className="truncate text-sm hover:text-primary hover:underline">
                        尝试 {group.attempts.length - n} · {titleOf(i)}
                      </b>
                      <span
                        className={
                          "shrink-0 rounded px-1.5 py-0.5 text-[10px] " +
                          (statusTone[st] || "bg-muted text-muted-foreground")
                        }
                      >
                        {st}
                      </span>
                    </div>
                    <span className="ig-sub">
                      {new Date(byTime(i)).toLocaleString()} ·{" "}
                      {i.outputs.length
                        ? i.outputs.length + " 项成片"
                        : "待回填"}
                    </span>
                  </button>
                  <div className="flex flex-wrap items-center justify-between gap-1 border-t pt-2">
                    <div className="flex items-center gap-1">
                      <Button size="xs" onClick={() => goStudio(i)}>
                        <ExternalLink className="size-3" />
                        创作页
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => open(i)}
                      >
                        详情
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label="复制创作链接"
                        title="复制创作链接"
                        onClick={() => copyRunLink(i)}
                      >
                        <Link2 className="size-3" />
                      </Button>
                    </div>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                      onClick={() =>
                        trash([i], 0, () =>
                          select(
                            group.attempts.find((a) => a.id !== i.id)?.id || ""
                          )
                        )
                      }
                    >
                      删除
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
          <Assets key={group.id} {...w} tab="成片" runs={group.attempts} />
        </>
      )}
      {removing && (
        <ConfirmRemoval request={removing} close={() => remove(null)} />
      )}
      {focus && (
        <Modal title={focus.detail || focus.role} close={() => preview(null)}>
          <div className="h-[68vh]">
            <Picture full photo={focus} className="object-contain" />
          </div>
        </Modal>
      )}
    </main>
  )
}
