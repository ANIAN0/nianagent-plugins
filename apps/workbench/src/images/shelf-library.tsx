"use client"

import { useState } from "react"
import {
  Aperture,
  BookImage,
  Camera,
  CircleUserRound,
  FileText,
  FlaskConical,
  History,
  Layers,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react"
import { Choose, Picture } from "./controls"
import { Action, EditFields, Gallery, Modal, Tools } from "./gallery"
import { localStorageSafeNotify, operation } from "./client"
import { apply } from "./studio-apply"
import {
  blank,
  caption,
  labels,
  pendingLabel,
  type Item,
  type Kind,
} from "./model"
import type { Workspace } from "./workspace-types"

export type Page = Kind | "studio" | "archive" | "training" | "trash"

export const pageIcons = {
  project: Layers,
  studio: Aperture,
  archive: Layers,
  training: FlaskConical,
  trash: RotateCcw,
  character: CircleUserRound,
  prompt: FileText,
  reference: BookImage,
  recipe: Layers,
  asset: SlidersHorizontal,
  preset: SlidersHorizontal,
  run: History,
}

export const pageTitles = {
  ...labels,
  studio: "创作",
  archive: "归档",
  training: "训练实验室",
  trash: "回收站",
}

const message = (e: unknown) =>
  e instanceof Error ? e.message : "操作失败，请重试"

export function ShelfLibrary({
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
        Icon = pageIcons[item.kind]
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
        placeholder={"搜索" + pageTitles[kind]}
        empty={
          kind === "trash"
            ? "回收站为空"
            : kind === "archive"
              ? "暂无归档内容"
              : "暂无" + pageTitles[kind]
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

export function ShelfDetails({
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
