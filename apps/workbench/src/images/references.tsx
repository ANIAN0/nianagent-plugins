import { useState } from "react"
import {
  ArrowLeft,
  Star,
  PanelsTopLeft,
  FolderOpen,
  Layers,
  Camera,
  Plus,
  ChevronDown,
  PanelLeft,
  Heart,
  ExternalLink,
  MoreHorizontal,
} from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu"
import { Action, Gallery, Tools, Modal } from "./gallery"
import { Choose, isVideo, Picture, Preview, Field } from "./controls"
import { MediaLink } from "./media-picker"
import { operation } from "./client"
import { actions, ReferenceAction } from "./reference-actions"
import {
  group,
  isIdentity,
  identityOwner,
  keyOf,
  linked,
  makeSet,
  purpose,
  recommended,
  references,
  unique,
  used,
  withFields,
  words,
} from "./reference-model"
import { roles, type Photo, type Item, type Fields } from "./model"
import type { Workspace } from "./workspace-types"

type Props = Workspace & {
  id: string
  visit: (id: string) => void
  busy: boolean
  problem: string
}
type Selection = { mode: string; list: Item[]; clear?: () => void }
const metrics = [
  "人物一致性",
  "姿势还原",
  "服装还原",
  "场景还原",
  "风格符合",
  "画面质量",
  "综合满意",
]
const rates = ["未评", "1", "2", "3", "4", "5"]
function quality(r: Item, run: Item) {
  return Number(run.meta?.["ref." + r.id + ".综合满意"] || 0)
}
function Evaluation({
  r,
  run,
  save,
  close,
}: {
  r: Item
  run: Item
  save: (meta: Fields) => void
  close: () => void
}) {
  const [meta, set] = useState(run.meta || {})
  const prefix = "ref." + r.id + "."
  return (
    <Modal title={"参考效果 · " + run.name} close={close}>
      <Tools>
        {run.outputs.map((p, i) => (
          <div key={i} className="h-44 w-40">
            <Picture photo={p} className="object-contain" />
          </div>
        ))}
      </Tools>
      <p>
        {r.name} · {run.fields.characterName} · {run.fields.model}
      </p>
      <div className="ir-fields">
        {metrics.map((k) => (
          <Field key={k} title={k}>
            <Choose
              label={k}
              value={meta[prefix + k] || "未评"}
              options={rates}
              change={(v) =>
                set({ ...meta, [prefix + k]: v === "未评" ? "" : v })
              }
            />
          </Field>
        ))}
        <Field title="效果备注">
          <Input
            value={meta[prefix + "note"] || ""}
            onChange={(e) =>
              set({ ...meta, [prefix + "note"]: e.target.value })
            }
          />
        </Field>
      </div>
      <Tools>
        <Action active on={() => save(meta)}>
          保存评价
        </Action>
      </Tools>
    </Modal>
  )
}
function favorite(r: Item, persist: Workspace["persist"]) {
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label={r.fields.star ? "取消收藏参考" : "收藏参考"}
      onClick={() =>
        persist([withFields(r, { star: r.fields.star ? "" : "1" })])
      }
    >
      <Star className={r.fields.star ? "fill-amber-400 text-amber-500" : ""} />
    </Button>
  )
}
function Detail({
  r,
  act,
  ...w
}: Props & { r: Item; act: (n: string, list: Item[]) => void }) {
  const { items, open, openInStudio, applyItem, visit, persist } = w
  const [tab, set] = useState("概览")
  const [preview, show] = useState<Photo | null>(null)
  const [evaluation, evaluate] = useState<Item | null>(null)
  const [picked, pick] = useState(
    r.photos.filter((p) => !p.disabled).map(keyOf)
  )
  const runs = used(r, items)
  const goStudio = (run: Item) => {
    if (openInStudio) openInStudio(run.id)
    else open(run)
  }
  const subjects = items.filter(
    (i) =>
      i.kind === "character" &&
      (recommended(r, i) ||
        runs.some((a) => a.fields.character === i.id) ||
        identityOwner(r, items)?.id === i.id)
  )
  const prompts = items.filter(
    (i) =>
      i.kind === "prompt" &&
      (linked(r, i) || runs.some((a) => a.fields.promptId === i.id))
  )
  const sets = items.filter((i) => i !== r && group(i) && linked(r, i))
  const crops = r.photos.filter((p) => p.crop)
  const hero = r.photos.find((p) => !p.disabled) || r.photos[0]
  const outputs = runs.flatMap((i) =>
    i.outputs.map((p, j) => ({
      id: i.id + j,
      item: i,
      photo: p,
      title: i.name,
      info: [
        i.fields.characterName,
        i.fields.model || i.fields.provider,
        i.fields.weight && "×" + i.fields.weight,
        i.fields.seed && "Seed " + i.fields.seed,
      ]
        .filter(Boolean)
        .join(" · "),
      footer: (
        <div className="flex flex-wrap items-center gap-1">
          <Button size="xs" onClick={() => goStudio(i)}>
            <ExternalLink className="size-3" />
            创作页
          </Button>
          <Button size="xs" variant="outline" onClick={() => evaluate(i)}>
            评价{quality(r, i) ? " · " + quality(r, i) + " ★" : ""}
          </Button>
        </div>
      ),
    }))
  )
  const chosen = r.photos
    .filter((p) => p.required || picked.includes(keyOf(p)))
    .map((p) => ({ ...p, disabled: "" }))
  const launch = () => applyItem({ ...r, photos: chosen })
  const photos = tab === "局部素材" ? crops : r.photos
  const tabCounts: Record<string, number | undefined> = {
    概览: undefined,
    参考用途: r.photos.length,
    局部素材: crops.length,
    关联角色: subjects.length,
    关联提示词: prompts.length,
    成片: outputs.length,
    使用记录: runs.length,
  }
  const linkCards = (list: Item[]) =>
    list.map((x) => (
      <button
        className="ir-related"
        key={x.id}
        onClick={() =>
          group(x)
            ? visit(x.id)
            : x.kind === "character"
              ? (location.hash = "character/" + x.id)
              : open(x)
        }
      >
        {x.photos[0] && (
          <span className="ir-thumb">
            <Picture photo={x.photos[0]} className="object-cover" />
          </span>
        )}
        <span>
          {x.name}
          <small className="block text-muted-foreground">
            {x.kind === "character"
              ? recommended(r, x)
                ? "已推荐"
                : "关联角色"
              : x.kind === "prompt"
                ? x.photos.some(
                    (p) => (p.origin === r.id || p.setId === r.id) && p.group
                  )
                  ? "推荐参考"
                  : linked(r, x)
                    ? "来源示例"
                    : "实际使用"
                : "组合"}
          </small>
        </span>
      </button>
    ))
  const tabs = [
    "概览",
    "参考用途",
    "局部素材",
    "关联角色",
    "关联提示词",
    "成片",
    "使用记录",
  ]
  return (
    <main className="ig-page ir-detail">
      <Tools>
        <Action on={() => visit("")}>
          <ArrowLeft />
          参考库
        </Action>
        <div className="mr-auto" />
        {favorite(r, persist)}
        <Action on={() => open(r)}>编辑{group(r) ? "组合" : "参考图"}</Action>
        <Action on={() => act("对照实验", [r])}>对照实验</Action>
        <Action active disabled={!chosen.length} on={launch}>
          <Camera />
          用于创作
        </Action>
      </Tools>
      <h2 className="text-xl font-semibold">{r.name}</h2>
      <div className="ig-tabs">
        {tabs.map((n) => (
          <button key={n} aria-pressed={tab === n} onClick={() => set(n)}>
            {n}
            {tabCounts[n] !== undefined && (
              <span className="ml-1 tabular-nums opacity-70">{tabCounts[n]}</span>
            )}
          </button>
        ))}
      </div>
      {tab === "概览" && (
        <>
          <div className="ir-overview">
            {hero ? (
              <button className="ir-hero" onClick={() => show(hero)}>
                <Picture photo={hero} full className="object-contain" />
              </button>
            ) : (
              <div className="ir-hero flex items-center justify-center text-xs text-muted-foreground">
                暂无图片
              </div>
            )}
            <div className="ir-summary">
              <div className="ir-pills">
                {unique(
                  r.photos.map((p) => (isIdentity(r) ? "人物身份" : purpose(p)))
                ).map((k) => (
                  <span key={k}>{k}</span>
                ))}
              </div>
              <div className="ir-stats">
                {[
                  [runs.length, "次创作"],
                  [outputs.length, "项成片"],
                  [subjects.length, "个角色"],
                ].map(([n, t]) => (
                  <div key={t}>
                    <b>{n}</b>
                    {t}
                  </div>
                ))}
              </div>
              <div className="ir-props">
                {[
                  ["标签", r.fields.tags],
                  ["收藏夹", r.fields.folders],
                  ["来源", r.fields.source || hero?.sourceUrl],
                  ["描述", r.note],
                  ["评分", r.fields.score && r.fields.score + " ★"],
                ]
                  .filter((v) => v[1])
                  .map(([n, v]) => (
                    <div key={n}>
                      <span>{n}</span>
                      {v}
                    </div>
                  ))}
              </div>
              {hero && <MediaLink photo={hero} />}
              <Tools>
                {items
                  .filter(
                    (x) =>
                      x.kind === "preset" &&
                      (words(x.fields.refs).includes(r.id) ||
                        runs.some((i) => i.fields.preset === x.id))
                  )
                  .map((x) => (
                    <Action key={x.id} on={() => open(x)}>
                      {words(x.fields.refs).includes(r.id) ? "推荐" : "使用过"}{" "}
                      · {x.name}
                    </Action>
                  ))}
              </Tools>
              <Tools>
                <Action on={() => set("参考用途")}>
                  选择用途 · {r.photos.length}
                </Action>
                <Action on={() => open(makeSet([r], r.name + " · 组合"))}>
                  {group(r) ? "复制组合" : "新建组合"}
                </Action>
                <Action on={() => act("导出素材", [r])}>导出</Action>
              </Tools>
              {sets.length > 0 && (
                <>
                  <strong>所在组合</strong>
                  {linkCards(sets)}
                </>
              )}
            </div>
          </div>
          {outputs.length > 0 && (
            <>
              <strong>最近成片</strong>
              <Gallery
                tiles={outputs.slice(0, 6)}
                size={162}
                open={(t) => goStudio(t.item)}
              />
            </>
          )}
        </>
      )}
      {(tab === "参考用途" || tab === "局部素材") && (
        <>
          <Tools>
            <Action on={() => open(r)}>编辑用途与裁剪</Action>
            <span className="ig-sub">
              已选 {chosen.length} 项 · 仅用于本次创作
            </span>
          </Tools>
          {!photos.length && <div className="ig-empty">还没有局部素材</div>}
          <div className="ir-uses">
            {photos.map((p, i) => (
              <article key={i} className="ig-card">
                <button
                  className="h-52 w-full bg-muted"
                  onClick={() => show(p)}
                >
                  <Picture photo={p} className="object-contain" />
                </button>
                <div className="grid gap-2 p-3">
                  <label>
                    <input
                      type="checkbox"
                      checked={!!p.required || picked.includes(keyOf(p))}
                      disabled={!!p.required}
                      onChange={(e) =>
                        pick(
                          e.target.checked
                            ? [...picked, keyOf(p)]
                            : picked.filter((k) => k !== keyOf(p))
                        )
                      }
                    />{" "}
                    {p.role} · {p.region || p.detail}
                  </label>
                  <span>{p.memo}</span>
                  <span className="ig-sub">
                    {[
                      p.keep && "保留 " + p.keep,
                      p.ignore && "忽略 " + p.ignore,
                      p.strength,
                      p.phase,
                      p.fitModel,
                      p.variable && "变量 " + p.variable,
                      p.required && "必选",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  <Action
                    on={() =>
                      applyItem({ ...r, photos: [{ ...p, disabled: "" }] })
                    }
                  >
                    单独使用
                  </Action>
                </div>
              </article>
            ))}
          </div>
        </>
      )}
      {(tab === "关联角色" || tab === "关联提示词") && (
        <>
          <Tools>
            <Action active on={() => act(tab, [r])}>
              <Plus />
              {tab}
            </Action>
          </Tools>
          {linkCards(tab === "关联角色" ? subjects : prompts)}
          {!(tab === "关联角色" ? subjects : prompts).length && (
            <div className="ig-empty">暂无{tab}</div>
          )}
        </>
      )}
      {tab === "成片" && (
        <Gallery
          tiles={outputs}
          empty="还没有使用该参考的成片"
          open={(t) => goStudio(t.item)}
          previewActions={(t, close) => (
            <>
              <Action
                active
                on={() => {
                  close()
                  goStudio(t.item)
                }}
              >
                在创作页打开
              </Action>
              {!isVideo(t.photo) && (
                <Action
                  on={() => {
                    close()
                    applyItem(t.item, t.photo)
                  }}
                >
                  继续迭代
                </Action>
              )}
            </>
          )}
        />
      )}
      {tab === "使用记录" && (
        <Gallery
          tiles={runs.map((i) => ({
            id: i.id,
            item: i,
            photo: i.outputs[0] || i.photos[0],
            title: i.name,
            info: [
              i.fields.characterName,
              i.fields.promptName,
              i.fields.model || i.fields.provider,
              i.outputs.length + " 项成片",
              i.meta?.["ref." + r.id + ".note"],
            ]
              .filter(Boolean)
              .join(" · "),
            footer: (
              <div className="flex flex-wrap items-center gap-1">
                <Button size="xs" onClick={() => goStudio(i)}>
                  <ExternalLink className="size-3" />
                  创作页
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!i.outputs.length}
                  onClick={() => evaluate(i)}
                >
                  评价{quality(r, i) ? " · " + quality(r, i) + " ★" : ""}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => open(i)}>
                  详情
                </Button>
              </div>
            ),
          }))}
          open={(v) => goStudio(v.item)}
          empty="尚未用于创作"
        />
      )}
      <Preview photo={preview} close={() => show(null)} />
      {evaluation && (
        <Evaluation
          r={r}
          run={evaluation}
          close={() => evaluate(null)}
          save={(meta) =>
            persist([{ ...evaluation, meta }], () => evaluate(null))
          }
        />
      )}
    </main>
  )
}
export function References(w: Props) {
  const { items, visit, id, persist, applyItem, open } = w
  const refs = references(items)
  const current = refs.find((i) => i.id === id)
  const [selected, set] = useState<Selection | null>(null)
  const [view, filter] = useState("全部参考图")
  const [role, restrict] = useState("全部用途")
  const [folder, path] = useState("")
  const [order, sort] = useState("最近更新")
  const [layout, mode] = useState("原比例")
  const [sidebar, toggle] = useState(true)
  const [states, report] = useState<Record<string, string>>({})
  const [status, tell] = useState("")
  const [busy, lock] = useState(false)
  const [more, expand] = useState(false)
  const single = refs.filter((i) => !group(i) && !isIdentity(i))
  const sets = refs.filter(group)
  const identities = refs.filter(isIdentity)
  const folders = unique(
    refs.flatMap((i) =>
      words(i.fields.folders).flatMap((v) =>
        v.split("/").map((_, j) =>
          v
            .split("/")
            .slice(0, j + 1)
            .join("/")
        )
      )
    )
  ).sort()
  const stats = new Map(refs.map((i) => [i, used(i, items)]))
  const history = (i: Item) => stats.get(i) || []
  const last = (i: Item) => history(i)[0]?.updated || 0
  const bad = (i: Item) =>
    i.photos.some(
      (p) => states[p.src] && !["available", "moved"].includes(states[p.src])
    )
  const views: Record<string, Item[]> = {
    全部参考图: single,
    待整理: single.filter((i) => i.photos.some((p) => purpose(p) === "待整理")),
    我的收藏: refs.filter((i) => i.fields.star),
    参考组合: sets,
    角色原图: identities,
    最近添加: single
      .slice()
      .sort((a, b) => b.updated - a.updated)
      .slice(0, 30),
    最近使用: refs
      .filter(last)
      .sort((a, b) => last(b) - last(a))
      .slice(0, 30),
    效果优秀: refs.filter((i) => history(i).some((r) => quality(i, r) >= 4)),
    未使用: single.filter((i) => !last(i)),
    文件异常: refs.filter(bad),
  }
  function act(mode: string, list: Item[], clear?: () => void) {
    set({ mode, list, clear })
  }
  async function inspect(list: Item[]) {
    lock(true)
    tell("正在核对原件…")
    try {
      const ids = unique(list.flatMap((x) => x.photos.map((p) => p.src)))
      const results: { id: string; status: string }[] = []
      for (let i = 0; i < ids.length; i += 128)
        results.push(
          ...(await operation<{ id: string; status: string }[]>(
            "resolveAssets",
            { ids: ids.slice(i, i + 128) }
          ))
        )
      report((old) => ({
        ...old,
        ...Object.fromEntries(results.map((r) => [r.id, r.status])),
      }))
      tell(
        "已检查 " +
          ids.length +
          " 张，异常 " +
          results.filter((r) => !["available", "moved"].includes(r.status))
            .length +
          " 张"
      )
    } catch (e) {
      tell(e instanceof Error ? e.message : "检查失败，请重试")
    } finally {
      lock(false)
    }
  }
  function go(n: string) {
    filter(n)
    path("")
    restrict("全部用途")
    if (n === "文件异常") void inspect(refs)
  }
  const rows = (
    folder
      ? refs.filter((i) =>
          words(i.fields.folders).some(
            (x) => x === folder || x.startsWith(folder + "/")
          )
        )
      : views[view]
  ).filter((i) => role === "全部用途" || i.photos.some((p) => p.role === role))
  if (order !== "最近更新")
    rows.sort((a, b) =>
      order === "名称"
        ? a.name.localeCompare(b.name, "zh")
        : order === "评分最高"
          ? Number(b.fields.score || 0) - Number(a.fields.score || 0)
          : order === "使用次数"
            ? history(b).length - history(a).length
            : last(b) - last(a)
    )
  const panel = selected && (
    <ReferenceAction
      {...w}
      {...selected}
      close={() => {
        selected.clear?.()
        set(null)
      }}
    />
  )
  if (id)
    return (
      <>
        {current ? (
          <Detail
            key={
              id +
              JSON.stringify(current.photos.map((p) => [keyOf(p), p.disabled]))
            }
            {...w}
            r={current}
            act={act}
          />
        ) : (
          <div className="ig-empty">
            此参考已移除或不在当前工作区{" "}
            <Action on={() => visit("")}>返回参考库</Action>
          </div>
        )}
        {panel}
      </>
    )
  const tiles = rows.map((item) => {
    const list = history(item)
    const photo = item.photos.find((p) => !p.disabled) || item.photos[0]
    const purposes = unique(item.photos.map(purpose))
    return {
      id: item.id,
      item,
      photo,
      title: item.name,
      info: [
        item.fields.score && item.fields.score + " ★",
        list.length + " 次使用",
        words(item.fields.tags)
          .filter((t) => !["人像work", "人物原图", "待分类"].includes(t))
          .join(" · "),
      ]
        .filter(Boolean)
        .join(" · "),
      badge: bad(item)
        ? "文件异常"
        : group(item)
          ? item.photos.length + " 项组合"
          : isIdentity(item)
            ? "人物身份"
            : purposes.join(" · "),
      search: [
        item.note,
        ...Object.values(item.fields),
        ...item.photos.flatMap((p) => Object.values(p)),
      ].join(" "),
      footer: (
        <>
          {favorite(item, persist)}
          <Button variant="ghost" size="sm" onClick={() => open(item)}>
            编辑
          </Button>
          <Button size="sm" variant="outline" onClick={() => applyItem(item)}>
            <Camera />
            创作
          </Button>
        </>
      ),
    }
  })
  return (
    <main className="ig-page ir-library">
      <Tools>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="切换分类栏"
          onClick={() => toggle(!sidebar)}
        >
          <PanelLeft />
        </Button>
        <h2 className="mr-auto text-lg font-semibold">{folder || view}</h2>
        <Action on={() => open(makeSet([]))}>
          <Layers />
          新建组合
        </Action>
        <Action on={() => void inspect(refs)} disabled={busy}>
          检查原件
        </Action>
      </Tools>
      {status && (
        <span role="status" className="ig-sub">
          {status}
        </span>
      )}
      <div className={"ir-layout" + (sidebar ? "" : " ir-wide")}>
        {sidebar && (
          <aside className="ir-nav">
            {Object.entries(views).map(([n, list]) => (
              <button
                key={n}
                aria-pressed={!folder && view === n}
                onClick={() => go(n)}
              >
                {n === "我的收藏" ? (
                  <Heart />
                ) : n === "参考组合" ? (
                  <Layers />
                ) : n === "全部参考图" ? (
                  <PanelsTopLeft />
                ) : null}
                {n}
                <small>{list.length}</small>
              </button>
            ))}
            <hr />
            <button onClick={() => expand(!more)}>
              <ChevronDown />
              用途分类
            </button>
            {roles
              .filter(
                (r) =>
                  more || refs.some((i) => i.photos.some((p) => p.role === r))
              )
              .map((r) => (
                <button
                  key={r}
                  aria-pressed={role === r}
                  onClick={() => {
                    go("全部参考图")
                    restrict(r)
                  }}
                >
                  {r}
                  <small>
                    {
                      single.filter((i) => i.photos.some((p) => p.role === r))
                        .length
                    }
                  </small>
                </button>
              ))}
            <hr />
            <strong>
              <FolderOpen size={15} /> 收藏夹
            </strong>
            {folders.map((v) => (
              <button
                key={v}
                aria-pressed={folder === v}
                onClick={() => {
                  path(v)
                  restrict("全部用途")
                }}
              >
                {v}
              </button>
            ))}
            {!folders.length && (
              <span className="ig-sub">在编辑或批量整理中添加</span>
            )}
          </aside>
        )}
        <section
          className={layout === "原比例" ? "ir-natural min-w-0" : "min-w-0"}
        >
          <Gallery
            key={view + role + folder}
            tiles={tiles}
            size={172}
            open={(v) => visit(v.id)}
            placeholder="搜索名称、标签、描述或来源"
            empty={
              view === "文件异常" ? "未发现文件异常" : "没有符合条件的参考图"
            }
            tools={
              <>
                <Choose
                  label="按用途筛选"
                  options={["全部用途", ...roles]}
                  value={role}
                  change={restrict}
                />
                <Choose
                  label="排序方式"
                  options={[
                    "最近更新",
                    "名称",
                    "评分最高",
                    "使用次数",
                    "最近使用",
                  ]}
                  value={order}
                  change={sort}
                />
                <Choose
                  label="图片布局"
                  options={["原比例", "等宽网格"]}
                  value={layout}
                  change={mode}
                />
              </>
            }
            previewActions={(v) => (
              <Action on={() => applyItem(v.item)}>用于创作</Action>
            )}
            actions={(v, clear) => {
              const list = v.map((t) => t.item)
              return (
                <>
                  <Action active on={() => applyItem(makeSet(list))}>
                    组合使用
                  </Action>
                  <Action on={() => open(makeSet(list))}>保存组合</Action>
                  <Action
                    on={() =>
                      w.train?.(
                        list.flatMap((i) =>
                          i.photos.map((p) => ({ ...p, origin: i.id }))
                        )
                      )
                    }
                  >
                    加入训练集
                  </Action>
                  <Action
                    on={() =>
                      persist(
                        list.map((i) =>
                          withFields(i, {
                            star: list.every((t) => t.fields.star) ? "" : "1",
                          })
                        ),
                        clear
                      )
                    }
                  >
                    {list.every((t) => t.fields.star) ? "取消收藏" : "收藏"}
                  </Action>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={<Button size="sm" variant="outline" />}
                    >
                      <MoreHorizontal className="size-4" />
                      批量操作
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-44">
                      {actions.map((n) => (
                        <DropdownMenuItem
                          key={n}
                          onClick={() => act(n, list, clear)}
                        >
                          {n}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Action on={() => void inspect(list)}>检查所选</Action>
                </>
              )
            }}
          />
        </section>
      </div>
      {panel}
    </main>
  )
}
