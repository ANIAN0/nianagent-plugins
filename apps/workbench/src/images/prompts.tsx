import { useState } from "react"
import { Camera, FileText, Plus } from "lucide-react"
import { Choose } from "./controls"
import { Action, Gallery, Tools } from "./gallery"
import { blank, type Item } from "./model"
import { exportPrompts, makeDraft, setFields, split, unique } from "./prompt-tools"
import {
  Clipboard,
  Favorite,
  Nav,
  Starters,
  cover,
  formal,
  linked,
  modelName,
  people,
  refs,
  results,
  sourcePhotos,
  state,
  version,
  type W,
} from "./prompts-shared"
import { Bulk, Duplicates, ImportPanel, Merge } from "./prompts-tools"
import { Details } from "./prompt-detail"
import { Experiment } from "./prompt-outcomes"
export { PromptEditor } from "./prompt-editor"
export { Evaluation } from "./prompt-outcomes"

export function Prompts(w: W) {
  const { items, persist, visit, id, open } = w
  const [tab, set] = useState("全部")
  const [folder, choose] = useState("所有收藏夹")
  const [model, select] = useState("所有模型")
  const [tags, tag] = useState<string[]>([])
  const [sort, order] = useState("成片优先")
  const [text, mode] = useState(false)
  const [batch, plan] = useState<Item[]>([])
  const [editing, edit] = useState<Item[]>([])
  const [importing, load] = useState(false)
  const [dedup, duplicates] = useState(false)
  const [merging, merge] = useState<Item[]>([])
  const all = items.filter((i) => i.kind === "prompt" && !i.shelf)
  const p = all.find((i) => i.id === id)
  if (p) return <Details key={p.id} {...w} p={p} runs={linked(items, p)} />
  const rows = all.map((item) => {
    const r = linked(items, item),
      out = results(r),
      photo = cover(item, r),
      f = item.fields,
      kind = state(item, r)
    const used = Math.max(0, ...formal(r).map((i) => i.updated))
    const ms = unique([
      f.model,
      ...r.map((i) => i.fields.model),
      ...Object.keys(f)
        .filter(
          (k) => k.startsWith("adapt.") && !k.endsWith(".negative") && f[k]
        )
        .map((k) => k.slice(6)),
    ])
    const badge = f.fragment ? "片段" : kind
    const origin = photo
      ? out.some((x) => x.src === photo.src)
        ? "成片"
        : sourcePhotos(item).some((x) => x.src === photo.src)
          ? "来源示例"
          : "参考图"
      : ""
    return {
      id: item.id,
      item,
      photo: text ? undefined : photo,
      title: item.name,
      info: [
        version(item),
        out.length ? out.length + " 张成片" : f.folder,
        ms[0],
      ]
        .filter(Boolean)
        .join(" · "),
      badge: [badge, origin].filter(Boolean).join(" · "),
      used,
      ms,
      kind,
      num: out.length,
      search: [
        ...Object.values(f),
        ...ms,
        ...r.map((i) => i.fields.characterName),
        item.note,
      ].join(" "),
      content: <p className="ip-excerpt">{f.prompt || "待补充原文"}</p>,
      footer: (
        <>
          <Favorite p={item} persist={persist} />
          {f.prompt && <Clipboard text={f.prompt} />}
          {!f.fragment && <Starters {...w} p={item} />}
        </>
      ),
    }
  })
  const shown = rows
    .filter((t) => {
      const f = t.item.fields
      return (
        !t.item.shelf &&
        (tab === "片段库"
          ? !!f.fragment
          : !f.fragment &&
            (tab === "全部" ||
              tab === t.kind ||
              (tab === "收藏" && f.star) ||
              (tab === "最近使用" && t.used))) &&
        (folder === "所有收藏夹" || folder === f.folder) &&
        (model === "所有模型" || t.ms.includes(model)) &&
        tags.every((k) => split(f.tags).includes(k))
      )
    })
    .sort((a, b) =>
      tab === "最近使用"
        ? b.used - a.used
        : sort === "成片优先"
          ? b.num - a.num || b.item.updated - a.item.updated
          : sort === "名称"
            ? a.title.localeCompare(b.title)
            : b.item.updated - a.item.updated
    )
  return (
    <main className={"ig-page ip-library " + (text ? "ip-text" : "")}>
      <Tools>
        <h2 className="text-xl font-semibold">提示词库</h2>
        <span className="ig-sub">
          {all.filter((i) => !i.shelf && !i.fields.fragment).length} 条提示词
        </span>
        <div className="ml-auto" />
        <Action on={() => duplicates(true)}>查找重复</Action>
        <Action on={() => load(true)}>批量导入</Action>
        <Action on={() => open(setFields(blank("prompt"), { fragment: "1" }))}>
          <Plus />
          新建片段
        </Action>
      </Tools>
      <Nav
        names={[
          "全部",
          "收藏",
          "最近使用",
          "待整理",
          "待测试",
          "已测试",
          "已验证",
          "片段库",
        ]}
        value={tab}
        set={(v) => {
          set(v)
          choose("所有收藏夹")
          select("所有模型")
          tag([])
        }}
      />
      <Gallery
        key={JSON.stringify([tab, tags, folder, model])}
        tiles={shown}
        size={224}
        open={(v) => visit(v.id)}
        placeholder="搜索原文、名称、角色或来源"
        empty={
          tab === "片段库"
            ? all.some((i) => i.fields.fragment)
              ? "暂无匹配片段"
              : "还没有片段，可新建常用提示词片段"
            : all.some((i) => !i.fields.fragment)
              ? "暂无匹配提示词"
              : "还没有提示词，可新建或批量导入"
        }
        tools={
          <>
            <Choose
              label="收藏夹"
              options={unique([
                "所有收藏夹",
                ...all.map((i) => i.fields.folder),
              ])}
              value={folder}
              change={choose}
            />
            <Choose
              label="模型"
              options={unique(["所有模型", ...rows.flatMap((t) => t.ms)])}
              value={model}
              change={select}
            />
            <Choose
              label="添加筛选标签"
              options={unique([
                "筛选标签",
                ...all.flatMap((i) => split(i.fields.tags)),
              ])}
              value="筛选标签"
              change={(v) => tag(unique([...tags, v]))}
            />
            <Choose
              label="提示词排序"
              options={["成片优先", "最近更新", "名称"]}
              value={sort}
              change={order}
            />
            <Action active={text} on={() => mode(!text)}>
              {text ? "图片视图" : "文本视图"}
            </Action>
          </>
        }
        actions={(v, clear) => {
          const list = v.map((t) => t.item)
          return (
            <>
              <Action on={() => edit(list)}>批量编辑</Action>
              <Action
                on={() =>
                  persist(
                    list.map((i) =>
                      setFields(i, {
                        star: list.every((p) => p.fields.star) ? "" : "1",
                      })
                    ),
                    clear
                  )
                }
              >
                {list.every((p) => p.fields.star) ? "取消收藏" : "收藏"}
              </Action>
              <Action on={() => exportPrompts(list)}>导出 JSON</Action>
              {list.length > 1 && <Action on={() => merge(list)}>合并</Action>}
              <Action
                on={() =>
                  persist(
                    list.map((i) => ({
                      ...i,
                      shelf: "archive",
                    })),
                    clear
                  )
                }
              >
                归档
              </Action>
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
              {tab !== "片段库" && (
                <Action
                  active
                  disabled={list.some((i) => !i.fields.prompt)}
                  on={() => plan(list)}
                >
                  批量创作
                </Action>
              )}
            </>
          )
        }}
      >
        {!!tags.length && (
          <Tools>
            {tags.map((k) => (
              <Action key={k} on={() => tag(tags.filter((v) => v !== k))}>
                {k} ×
              </Action>
            ))}
          </Tools>
        )}
      </Gallery>
      {importing && <ImportPanel {...w} close={() => load(false)} />}
      {!!editing.length && (
        <Bulk {...w} list={editing} close={() => edit([])} />
      )}
      {!!batch.length && (
        <Experiment {...w} list={batch} close={() => plan([])} />
      )}
      {dedup && (
        <Duplicates
          list={all.filter((i) => !i.shelf && i.fields.prompt)}
          close={() => duplicates(false)}
          merge={(list) => {
            duplicates(false)
            merge(list)
          }}
        />
      )}
      {!!merging.length && (
        <Merge {...w} list={merging} close={() => merge([])} />
      )}
    </main>
  )
}
