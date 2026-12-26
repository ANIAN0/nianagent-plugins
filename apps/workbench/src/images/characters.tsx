import { useState } from "react"
import { Camera } from "lucide-react"
import { Choose, Field } from "./controls"
import { Action, EditFields, Gallery, Modal, Tools } from "./gallery"
import type { Workspace } from "./workspace-types"
import { blank, type Item } from "./model"
import {
  Tabs,
  build,
  cover,
  creations,
  fresh,
  history,
  live,
  photoSet,
  split,
  unique,
} from "./character-model"
import { Batch, ImportCharacters } from "./character-tools"
import { Detail } from "./character-detail"
export { addCharacterSettings } from "./character-model"

export function Characters(
  w: Workspace & { id: string; visit: (id: string) => void }
) {
  const { items, start, persist, id, visit } = w
  const [filter, set] = useState("全部角色")
  const [tag, choose] = useState("所有分组和标签")
  const [sort, order] = useState("最近使用")
  const [editing, edit] = useState<Item[]>([])
  const [batch, plan] = useState<Item[]>([])
  const [target, targetId] = useState("")
  const all = items.filter((i) => i.kind === "character" && !i.shelf)
  const c = all.find((i) => i.id === id)
  if (c) return <Detail key={id} {...w} c={c} back={() => visit("")} />
  const tags = (v: Item) => [v.fields.group, ...split(v.fields.tags)]
  const tiles = all
    .map((item) => {
      const runs = history(items, item),
        num = runs.flatMap((r) => r.outputs).length
      const used = Math.max(0, ...runs.map((r) => r.updated))
      const model =
        items.find((i) => i.id === item.fields.recommended)?.name ||
        runs[0]?.fields.model
      return {
        id: item.id,
        item,
        photo: cover(item),
        title: item.name,
        info: live(item).length + " 张素材 · " + num + " 张成片",
        badge: model || item.fields.group,
        search: [
          item.fields.alias,
          item.fields.tags,
          item.fields.group,
          item.note,
        ].join(" "),
        num,
        used,
        footer: (
          <>
            <Action on={() => start(build(item, items))}>
              <Camera />
              创作
            </Action>
          </>
        ),
      }
    })
    .filter(
      ({ item: i }) =>
        (tag === "所有分组和标签" || tags(i).includes(tag)) &&
        !i.shelf &&
        (filter === "全部角色" ||
          (filter === "有模型" &&
            (i.fields.recommended ||
              history(items, i).some((r) => r.fields.model))) ||
          (filter === "有原图" && live(i).some((p) => p.role === "原图")) ||
          (filter === "有设定图" && live(i).some((p) => p.role !== "原图")))
    )
    .sort((a, b) =>
      sort === "成片数量"
        ? b.num - a.num
        : sort === "名称"
          ? a.title.localeCompare(b.title)
          : sort === "最近使用"
            ? b.used - a.used
            : b.item.updated - a.item.updated
    )
  return (
    <main className="ig-page">
      <Tabs
        names={["全部角色", "有原图", "有设定图", "有模型"]}
        value={filter}
        set={set}
      />
      <Gallery
        key={filter + tag}
        tiles={tiles}
        size={224}
        placeholder="搜索名称、别名、分组或标签"
        empty={
          all.length
            ? "暂无符合条件的角色"
            : "还没有角色，可新建角色或按文件夹导入"
        }
        open={(v) => visit(v.id)}
        tools={
          <>
            <ImportCharacters
              existing={all}
              persist={persist}
              done={() => {
                set("全部角色")
                choose("所有分组和标签")
              }}
            />
            <Choose
              label="分组或标签"
              options={unique(["所有分组和标签", ...all.flatMap(tags)])}
              value={tag}
              change={choose}
            />
            <Choose
              label="排序"
              value={sort}
              change={order}
              options={["最近使用", "最近更新", "成片数量", "名称"]}
            />
          </>
        }
        previewActions={(v, close) => (
          <Action
            on={() => {
              close()
              visit(v.id)
            }}
          >
            角色详情
          </Action>
        )}
        actions={(v, clear) => {
          const cs = v.map((t) => t.item)
          return (
            <>
              <Action on={() => edit(cs)}>编辑标签</Action>
              <Action on={() => plan(cs)}>批量创作</Action>
              <Action
                on={() =>
                  persist(
                    cs.map((i) => ({ ...i, shelf: "archive" })),
                    clear
                  )
                }
              >
                归档
              </Action>
              {cs.length > 1 && (
                <Action
                  on={() => {
                    edit(cs)
                    targetId(cs[0].id)
                  }}
                >
                  合并角色
                </Action>
              )}
              <Action
                on={() =>
                  persist(
                    cs.map((i) => ({
                      ...i,
                      previousShelf: i.shelf,
                      shelf: "trash",
                    })),
                    clear
                  )
                }
              >
                移入回收站
              </Action>
            </>
          )
        }}
      />
      {editing.length > 0 &&
        (target ? (
          <Modal
            title="选择保留的角色"
            close={() => {
              edit([])
              targetId("")
            }}
          >
            <Field title="保留主角色">
              <Choose
                label="保留角色"
                value={editing.find((i) => i.id === target)?.name || ""}
                options={editing.map((i) => i.name)}
                change={(name) => {
                  const found = editing.find((i) => i.name === name)
                  if (found) targetId(found.id)
                }}
              />
            </Field>
            <p>
              保留主角色配置，汇集素材、标签和历史。其他角色归档，原始任务快照不变。
            </p>
            <Action
              on={() => {
                const main = editing.find((i) => i.id === target)!,
                  rest = editing.filter((i) => i !== main)
                persist(
                  [
                    {
                      ...fresh(main, {
                        merged: unique([
                          ...split(main.fields.merged),
                          ...rest.flatMap((i) => [
                            i.id,
                            ...split(i.fields.merged),
                          ]),
                        ]).join(","),
                        alias: unique([
                          ...split(main.fields.alias),
                          ...rest.map((i) => i.name),
                        ]).join(","),
                        tags: unique(
                          editing.flatMap((i) => split(i.fields.tags))
                        ).join(","),
                      }),
                      photos: photoSet([...main.photos, ...rest.flatMap(live)]),
                    },
                    ...rest.map((i) => ({ ...i, shelf: "archive" as const })),
                  ],
                  () => {
                    edit([])
                    targetId("")
                    visit(main.id)
                  }
                )
              }}
            >
              确认合并
            </Action>
          </Modal>
        ) : (
          <EditFields
            title="编辑角色标签"
            fields={{ tags: "标签（替换，逗号分隔）" }}
            initial={editing.length === 1 ? editing[0].fields : {}}
            close={() => edit([])}
            submit={(f) => persist(editing.map((i) => fresh(i, f)))}
          />
        ))}
      {!!batch.length && (
        <Batch {...w} characters={batch} close={() => plan([])} />
      )}
    </main>
  )
}
