import { useMemo, useState } from "react"
import {
  ChevronDown,
  ExternalLink,
  FolderInput,
  GitBranch,
  Link2,
  MoreHorizontal,
  SlidersHorizontal,
  Star,
} from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu"
import type { Workspace } from "./workspace-types"
import { Action, Tools, Gallery, Modal } from "./gallery"
import { Choose, isVideo, Picture, Text } from "./controls"
import { Select } from "./model-fields"
import { Compare, Diff } from "./model-lab"
import { Evaluation } from "./prompts"
import { Projects } from "./creation-tools"
import { Recover, Batch } from "./creation-batch"
import { apply } from "./studio-apply"
import {
  field,
  projectOf,
  distinct,
  mark,
  pickOf,
  picks,
  linkedRun,
  invalid,
  scenes,
  statusOf,
  statuses,
  byTime,
  inputsOf,
  sessionOf,
  versions,
  snapshot,
  recipeFrom,
  prepareDraft,
  task,
} from "./creation"

import {
  type Item,
  type Photo,
  type Fields,
  blank,
  caption,
} from "./model"
import { exportTasks } from "./client"
type Props = Workspace & {
  kind: "run" | "recipe"
  busy: boolean
  problem: string
  filter: Fields
  change: (x: Fields) => void
  openInStudio?: (runId: string) => void
}
const statusTone: Record<string, string> = {
  待执行: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
  已导出: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  待选片: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  部分完成: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  已完成: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  失败: "bg-destructive/15 text-destructive",
}
const quickStatusTabs = ["全部", "待执行", "待选片", "已完成"] as const
function matchesStatusTab(
  st: string,
  tab: (typeof quickStatusTabs)[number]
) {
  if (tab === "全部") return true
  if (tab === "待执行")
    return ["待执行", "已导出", "已提交", "执行中"].includes(st)
  if (tab === "待选片")
    return ["待选片", "部分完成", "待回填"].includes(st)
  return st === "已完成"
}
export function RecipeHistory({
  item,
  items,
  applyItem,
  persist,
  open,
}: { item: Item } & Pick<
  Workspace,
  "items" | "applyItem" | "persist" | "open"
>) {
  const [n, see] = useState(versions(item))
  const v = snapshot(item, n),
    f = v.fields
  const linked = items.filter(
    (i) =>
      i.kind === "run" &&
      field(i, "recipe") === item.id &&
      Number(field(i, "recipeRev")) === n
  )
  const summary = (a: Item) => ({
    ...a.fields,
    _name: a.name,
    _note: a.note,
    inputs: a.photos
      .map((p) => [p.detail, p.role, p.crop, p.strength].join(" "))
      .join(", "),
    resolved: a.fields.resolved || a.fields.prompt,
  })
  return (
    <section className="im-box">
      <Tools>
        <b>{item.fields.recipeType || "固定方案"}</b>
        {Array.from({ length: versions(item) }, (_, k) => (
          <Action key={k} active={n === k + 1} on={() => see(k + 1)}>
            v{k + 1}
          </Action>
        ))}
      </Tools>
      <span>
        {v.name} · {linked.length} 个任务 ·{" "}
        {linked.flatMap((i) => i.outputs).length} 张结果
      </span>
      <Tools>
        <Action active on={() => applyItem(v)}>
          载入 v{n}
        </Action>
        <Action
          on={() =>
            persist([
              {
                ...v,
                id: crypto.randomUUID(),
                rev: 0,
                name: v.name + " · 分支",
                fields: { ...f, fork: item.id, forkRev: String(n) },
              },
            ])
          }
        >
          创建分支
        </Action>
        {item.meta?.preferred !== String(n) && (
          <Action on={() => persist([mark(item, { preferred: String(n) })])}>
            设为推荐版本
          </Action>
        )}
        {n !== versions(item) && (
          <Action
            on={() =>
              persist([
                { ...v, rev: item.rev, note: "恢复自 v" + n + " · " + v.note },
              ])
            }
          >
            恢复为新版本
          </Action>
        )}
      </Tools>
      {n !== versions(item) && <Diff values={[summary(v), summary(item)]} />}
      <Tools>
        {linked.map((i) => (
          <Action key={i.id} on={() => open(i)}>
            {i.name}
          </Action>
        ))}
      </Tools>
    </section>
  )
}
export function ExecutionInfo({
  i,
  set,
  items,
  open,
  disabled,
}: {
  i: Item
  set: (v: Item) => void
  items: Item[]
  open: Workspace["open"]
  disabled: boolean
}) {
  const project = items.find((x) => x.id === projectOf(i)),
    recipe = items.find((x) => x.id === field(i, "recipe"))
  const siblings = items.filter(
    (a) =>
      a.kind === "run" &&
      a.id !== i.id &&
      sessionOf(i) &&
      sessionOf(a) === sessionOf(i)
  )
  const deps = items.filter(
    (a) =>
      a.kind === "run" && inputsOf(i).includes(a.id) && a.id !== i.fields.parent
  )
  return (
    <section className="im-box">
      <Tools>
        <strong>
          {[project?.name, field(i, "scene"), i.fields.stage]
            .filter(Boolean)
            .join(" / ") || "生成记录"}
        </strong>
        <Choose
          label="生成状态"
          options={statuses}
          value={statusOf(i)}
          change={(state) => set(mark(i, { state }))}
        />
        {recipe && (
          <Action disabled={disabled} on={() => open(recipe)}>
            生成方案 · v{field(i, "recipeRev")}
          </Action>
        )}
        {deps.map((x) => (
          <Action key={x.id} disabled={disabled} on={() => open(x)}>
            {x.name}
          </Action>
        ))}
        {i.fields.round && <span>网页第 {i.fields.round} 轮</span>}
      </Tools>
      {siblings.length > 0 && (
        <Tools>
          {siblings
            .sort((a, b) => byTime(a) - byTime(b))
            .map((x) => (
              <Action key={x.id} disabled={disabled} on={() => open(x)}>
                第 {x.fields.round} 轮 · {x.name}
              </Action>
            ))}
        </Tools>
      )}
      <details>
        <summary>外部实验与生成记录</summary>
        {Object.entries(i.meta || {})
          .filter(([k]) => k.startsWith("experiment."))
          .map(([k, v]) => (
            <p key={k}>
              {k.slice(11)} · {v}
            </p>
          ))}
        <Text
          k="external"
          title="外部实验编号 / 地址"
          f={i.meta || {}}
          set={(meta) => set({ ...i, meta })}
        />
        <Text
          k="failure"
          title="实验备注"
          f={i.meta || {}}
          set={(meta) => set({ ...i, meta })}
        />
        <pre className="whitespace-pre-wrap">{i.meta?.history}</pre>
      </details>
    </section>
  )
}
export function CreationLibrary(w: Props) {
  const {
    items,
    kind,
    open,
    openInStudio,
    applyItem,
    persist,
    filter: q,
    change,
    problem,
  } = w
  const run = kind === "run"
  const [mode, select] = useState("图库"),
    [searchQuery, setSearchQuery] = useState(""),
    [statusTab, setStatusTab] =
      useState<(typeof quickStatusTabs)[number]>("全部"),
    [showFilters, setShowFilters] = useState(false),
    [compare, pair] = useState<Item[]>([]),
    [recover, fill] = useState<Item[]>([]),
    [rating, rate] = useState<{ item: Item; photo: Photo } | null>(null),
    [edit, group] = useState<Item[]>([]),
    [batch, experiment] = useState<Item | null>(null),
    [note, tell] = useState("")
  const all = useMemo(
    () => items.filter((x) => x.kind === kind && !x.shelf),
    [items, kind]
  )
  const runs = useMemo(
    () => items.filter((i) => i.kind === "run" && !i.shelf),
    [items]
  )
  const versionsOf = (i: Item) =>
    runs.filter((x) => field(x, "recipe") === i.id)
  const options: Record<string, (x: Item) => string> = {
    ...(run
      ? {
          状态: statusOf,
          角色: (i: Item) => i.fields.characterName,
          平台: (i: Item) => i.fields.provider,
          模型: (i: Item) => i.fields.model,
          提示词: (i: Item) => i.fields.promptName,
          方案: (i: Item) => field(i, "recipeName"),
          预设: (i: Item) => i.fields.presetName,
          步骤: (i: Item) => i.fields.stage,
          批次: (i: Item) => field(i, "batch"),
          LoRA: (i: Item) => i.fields.lora,
          工具: (i: Item) =>
            i.fields.tool ||
            (["GPT", "Gemini"].includes(i.fields.provider)
              ? i.fields.provider + " 网页"
              : "人像work"),
        }
      : {
          类型: (i: Item) => i.fields.recipeType,
          角色: (i: Item) => i.fields.characterName,
          平台: (i: Item) => i.fields.provider,
          模型: (i: Item) => i.fields.model,
          提示词: (i: Item) => i.fields.promptName,
          预设: (i: Item) => i.fields.presetName,
          LoRA: (i: Item) => i.fields.lora,
        }),
  }

  const statusCounts = useMemo(() => {
    const counts = { 全部: all.length, 待执行: 0, 待选片: 0, 已完成: 0 }
    if (!run) return counts
    for (const r of all) {
      const st = statusOf(r)
      if (matchesStatusTab(st, "待执行")) counts.待执行++
      else if (matchesStatusTab(st, "待选片")) counts.待选片++
      else if (st === "已完成") counts.已完成++
    }
    return counts
  }, [all, run])

  const activeAdvancedCount =
    Object.keys(options).filter((k) => Boolean(q[k])).length +
    (q.pick ? 1 : 0) +
    (q.score ? 1 : 0) +
    (q.date ? 1 : 0)
  const hasAnyFilter =
    Boolean(searchQuery.trim()) ||
    statusTab !== "全部" ||
    Boolean(q.star) ||
    Boolean(q.project) ||
    Boolean(q.scene) ||
    activeAdvancedCount > 0

  const needle = searchQuery.trim().toLowerCase()
  const list = all
    .filter((i) => {
      if (run && !matchesStatusTab(statusOf(i), statusTab)) return false
      if (q.project && q.project !== projectOf(i)) return false
      if (q.scene && q.scene !== field(i, "scene")) return false
      if (!Object.entries(options).every(([k, get]) => !q[k] || get(i) === q[k]))
        return false
      if (q.star && i.meta?.star !== "1") return false
      if (
        q.date &&
        new Date(byTime(i)).toLocaleDateString() !==
          new Date(q.date + "T12:00").toLocaleDateString()
      )
        return false
      if (q.pick && !i.outputs.some((p) => pickOf(i, p) === q.pick))
        return false
      if (
        q.score &&
        !i.outputs.some((p) => i.meta?.["score." + p.src] === q.score)
      )
        return false
      if (!needle) return true
      const hay = [
        i.name,
        i.note,
        ...Object.values(i.fields),
        ...Object.values(i.meta || {}),
        ...i.photos.map(caption),
        ...i.outputs.map(caption),
      ]
        .join(" ")
        .toLowerCase()
      return hay.includes(needle)
    })
    .sort((a, b) => byTime(b) - byTime(a))

  const patch = (f: Fields) => change({ ...q, ...f })
  const clearAllFilters = () => {
    setSearchQuery("")
    setStatusTab("全部")
    change({})
  }
  const changeMany = (a: Item[], f: Fields, done?: () => void) =>
    persist(
      a.map((i) => mark(i, f)),
      done
    )
  const retry = (a: Item[], done?: () => void) => {
    const batch = crypto.randomUUID()
    const tasks = a.map((i, k) => {
      const x = task(apply(blank("recipe"), i, items), batch, String(k + 1))
      return i.kind === "run"
        ? { ...x, fields: { ...x.fields, retryOf: i.id } }
        : x
    })
    for (const x of tasks) {
      const problem = invalid(x, items)
      if (problem) return tell(x.name + " · " + problem)
    }
    persist(tasks, done)
  }
  async function pack(rows: Item[], results = false) {
    try {
      tell("正在打包…")
      await exportTasks(
        rows.map((i) => linkedRun(i, items)),
        results
      )
      tell("已生成下载包")
      const pending = rows.filter(
        (i) => i.kind === "run" && statusOf(i) === "待执行"
      )
      if (!results && pending.length) changeMany(pending, { state: "已导出" })
    } catch (e) {
      tell(String(e))
    }
  }
  function openVersion(i: Item) {
    applyItem(i.meta?.preferred ? snapshot(i, +i.meta.preferred) : i)
  }
  function goStudio(i: Item) {
    if (run && openInStudio) openInStudio(i.id)
    else open(i)
  }
  async function copyRunLink(i: Item) {
    const share = `${window.location.origin}${window.location.pathname}${window.location.search}#studio/${i.id}`
    try {
      await navigator.clipboard.writeText(share)
      tell(`已复制创作链接（${i.name}）`)
    } catch {
      tell(`创作 ID：${i.id}`)
    }
  }

  const frames = run && ["选片", "正式作品"].includes(mode)
  const tiles = list.flatMap((i) => {
    const history = run ? [i] : versionsOf(i),
      outputs = history.flatMap((x) => x.outputs),
      picked = history.flatMap((x) =>
        x.outputs.filter((p) => pickOf(x, p) === "正式成片")
      )
    const photos = frames
      ? i.outputs.filter(
          (p) =>
            (mode !== "正式作品" || pickOf(i, p) === "正式成片") &&
            (!q.pick || pickOf(i, p) === q.pick) &&
            (!q.score || i.meta?.["score." + p.src] === q.score)
        )
      : [picked[0] || outputs[0] || i.photos[0]]
    return photos.map((photo, n) => {
      const videoFrame = frames && isVideo(photo)
      return {
        id: i.id + (frames ? "-" + photo.src : ""),
        item: i,
        photo,
        title: i.name + (frames && i.outputs.length > 1 ? " · " + (n + 1) : ""),
        badge: frames
          ? pickOf(i, photo)
          : run
            ? statusOf(i)
            : (i.fields.recipeType || "方案") + " · v" + versions(i),
        info: run
          ? [
              i.fields.characterName,
              i.fields.provider,
              !frames && i.outputs.length
                ? `${i.outputs.length} 项成片`
                : "",
              i.fields.weight && "×" + i.fields.weight,
              i.fields.seed && "Seed " + i.fields.seed,
              photo &&
                i.meta?.["score." + photo.src] &&
                "★ " + i.meta?.["score." + photo.src],
            ]
              .filter(Boolean)
              .join(" · ")
          : history.length +
            " 次生成 · " +
            outputs.length +
            " 项结果 · 选片率 " +
            (outputs.length
              ? Math.round((picked.length * 100) / outputs.length) + "%"
              : "—"),
        search: [
          ...Object.values(i.fields),
          ...Object.values(i.meta || {}),
          i.note,
        ].join(" "),
        content: (
          <p className="line-clamp-4 p-4">
            {i.fields.resolved || i.fields.prompt || i.fields.model}
          </p>
        ),
        footer: (
          <div className="flex flex-wrap items-center gap-1">
            {run ? (
              <>
                <Button size="xs" onClick={() => goStudio(i)}>
                  <ExternalLink className="size-3" />
                  创作页
                </Button>
                {frames ? (
                  !videoFrame && (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => applyItem(i, photo)}
                    >
                      <GitBranch className="size-3" />
                      迭代
                    </Button>
                  )
                ) : (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => applyItem(i)}
                  >
                    复用
                  </Button>
                )}
                {i.outputs.length > 0 && photo && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => rate({ item: i, photo })}
                  >
                    评价
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => open(i)}
                  title="查看完整记录详情与历史"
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
              </>
            ) : (
              <>
                <Button size="xs" onClick={() => openVersion(i)}>
                  载入方案
                </Button>
                <Button size="xs" variant="outline" onClick={() => open(i)}>
                  版本
                </Button>
              </>
            )}
          </div>
        ),
      }
    })
  })
  const groupBy = (x: Item) =>
    mode === "批次矩阵"
      ? field(x, "batch") || "单次生成"
      : new Date(byTime(x)).toLocaleDateString()
  const parent = (x: Item) => list.find((i) => i.id === x.fields.parent)
  function depth(i: Item) {
    let n = 0,
      x = parent(i)
    while (x && n < list.length) {
      n++
      x = parent(x)
    }
    return n
  }
  const tree: Item[] = []
  function walk(i: Item) {
    if (tree.includes(i)) return
    tree.push(i)
    list.filter((x) => parent(x) === i).forEach(walk)
  }
  if (mode === "分支树") list.filter((i) => !parent(i)).forEach(walk)

  const populatedOptions = Object.entries(options)
    .map(([k, get]) => [k, distinct(all.map(get))] as const)
    .filter(([, vals]) => vals.length > 0)

  return (
    <main className="ig-page ic-library">
      {/* Unified Header Control Bar */}
      <div className="grid gap-2.5 rounded-xl border bg-card p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label={run ? "搜索记录、角色、提示词或备注" : "搜索方案、角色或参数"}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              run ? "搜索记录、角色、提示词或备注…" : "搜索方案、角色或参数…"
            }
            className="h-8 min-w-48 flex-1 text-sm"
          />
          <Projects
            items={items}
            value={q}
            change={patch}
            persist={persist}
            problem={problem}
          />
          <Button
            size="sm"
            variant={q.star ? "default" : "outline"}
            onClick={() => patch({ star: q.star ? "" : "1" })}
          >
            <Star className="size-3.5" />
            收藏
          </Button>
          <Button
            size="sm"
            variant={showFilters || activeAdvancedCount ? "secondary" : "outline"}
            onClick={() => setShowFilters((v) => !v)}
          >
            <SlidersHorizontal className="size-3.5" />
            筛选{activeAdvancedCount ? ` (${activeAdvancedCount})` : ""}
            <ChevronDown
              className={
                "size-3.5 transition-transform " +
                (showFilters ? "rotate-180" : "")
              }
            />
          </Button>
          {hasAnyFilter && (
            <Button size="sm" variant="ghost" onClick={clearAllFilters}>
              重置
            </Button>
          )}
        </div>

        {/* Status Quick Pills + View Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {run &&
              quickStatusTabs.map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setStatusTab(tab)}
                  className={
                    "rounded-md px-2.5 py-1 text-xs font-medium transition-colors " +
                    (statusTab === tab
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground")
                  }
                >
                  {tab} {statusCounts[tab]}
                </button>
              ))}
            <span className="ml-1 text-xs text-muted-foreground">
              当前 {list.length} 条
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex flex-wrap gap-1 rounded-lg bg-muted/70 p-0.5">
              {(run
                ? ["图库", "选片", "正式作品", "时间线", "分支树", "批次矩阵"]
                : ["图库", "使用情况"]
              ).map((x) => (
                <button
                  key={x}
                  type="button"
                  onClick={() => select(x)}
                  className={
                    "rounded-md px-2.5 py-1 text-xs font-medium transition-colors " +
                    (mode === x
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground")
                  }
                >
                  {x}
                </button>
              ))}
            </div>
            {run && (
              <Button
                size="xs"
                variant="outline"
                disabled={!list.length}
                onClick={() => fill(list)}
              >
                批量回填
              </Button>
            )}
          </div>
        </div>

        {/* Collapsible Advanced Filters (only populated dimensions) */}
        {showFilters && (
          <div className="flex flex-wrap items-center gap-2 border-t pt-2.5">
            {populatedOptions.map(([k, vals]) => (
              <Choose
                label={k}
                key={k}
                options={["全部" + k, ...vals]}
                value={q[k] || "全部" + k}
                change={(v) => patch({ [k]: v === "全部" + k ? "" : v })}
              />
            ))}
            {run && (
              <>
                <Choose
                  label="选片状态"
                  options={["全部选片", ...picks]}
                  value={q.pick || "全部选片"}
                  change={(v) => patch({ pick: v === "全部选片" ? "" : v })}
                />
                <Choose
                  label="评分"
                  options={["全部评分", "1", "2", "3", "4", "5"]}
                  value={q.score || "全部评分"}
                  change={(v) => patch({ score: v === "全部评分" ? "" : v })}
                />
              </>
            )}
            <Input
              type="date"
              aria-label="按日期筛选"
              value={q.date || ""}
              onChange={(e) => patch({ date: e.target.value })}
              className="h-8 w-36 text-xs"
            />
          </div>
        )}
      </div>

      {note && (
        <p
          role="status"
          className="rounded-lg bg-primary/10 px-3 py-2 text-xs text-primary"
        >
          {note}
        </p>
      )}

      {["时间线", "批次矩阵", "分支树"].includes(mode) ? (
        mode === "分支树" ? (
          <div className="grid gap-2">
            {tree.map((i) => {
              const st = statusOf(i)
              const lvl = Math.min(6, depth(i))
              return (
                <div
                  key={i.id}
                  style={{ marginLeft: lvl * 18 }}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-3"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <div className="grid min-w-0 gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => goStudio(i)}
                          className="truncate text-left text-sm font-medium hover:text-primary hover:underline"
                        >
                          {lvl > 0 ? "↳ " : ""}
                          {i.name}
                        </button>
                        <span
                          className={
                            "shrink-0 rounded px-1.5 py-0.5 text-[10px] " +
                            (statusTone[st] || "bg-muted text-muted-foreground")
                          }
                        >
                          {st}
                        </span>
                      </div>
                      <span className="truncate text-xs text-muted-foreground">
                        {[
                          i.fields.characterName,
                          i.fields.provider,
                          i.fields.stage,
                          i.outputs.length ? `${i.outputs.length} 项成片` : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {i.outputs.slice(0, 4).map((p) => (
                      <button
                        key={p.src}
                        type="button"
                        className="size-12 shrink-0 overflow-hidden rounded-md border bg-muted"
                        onClick={() => goStudio(i)}
                        title="在创作页打开查看"
                      >
                        <Picture photo={p} className="h-full w-full object-cover" />
                      </button>
                    ))}
                    <Button size="xs" onClick={() => goStudio(i)}>
                      创作页
                    </Button>
                    {i.outputs[0] && !isVideo(i.outputs[0]) && (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => applyItem(i, i.outputs[0])}
                      >
                        迭代
                      </Button>
                    )}
                    <Button size="xs" variant="ghost" onClick={() => open(i)}>
                      详情
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="grid gap-3">
            {distinct(list.map(groupBy)).map((k) => {
              const rows = list.filter((i) => groupBy(i) === k)
              const withOutputs = rows.filter((i) => i.outputs.length)
              return (
                <section
                  key={k}
                  className="grid gap-2.5 rounded-xl border bg-card p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong className="text-sm">
                      {k} · {rows.length} 条
                    </strong>
                    <div className="flex flex-wrap gap-1.5">
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => fill(rows)}
                      >
                        回填本组
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={withOutputs.length < 2}
                        onClick={() => pair(withOutputs)}
                      >
                        对比结果 ({withOutputs.length})
                      </Button>
                    </div>
                  </div>
                  <div className="grid gap-2">
                    {rows.map((i) => {
                      const st = statusOf(i)
                      const localMeta = [
                        i.fields.model,
                        i.fields.checkpoint && `${i.fields.checkpoint}步`,
                        i.fields.weight && `×${i.fields.weight}`,
                        i.fields.seed && `Seed ${i.fields.seed}`,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                      return (
                        <div
                          key={i.id}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background/60 p-2.5"
                        >
                          <div className="grid min-w-0 flex-1 gap-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => goStudio(i)}
                                className="truncate text-left text-sm font-medium hover:text-primary hover:underline"
                              >
                                {i.name}
                              </button>
                              <span
                                className={
                                  "shrink-0 rounded px-1.5 py-0.5 text-[10px] " +
                                  (statusTone[st] ||
                                    "bg-muted text-muted-foreground")
                                }
                              >
                                {st}
                              </span>
                            </div>
                            <span className="truncate text-xs text-muted-foreground">
                              {[
                                i.fields.characterName,
                                i.fields.provider,
                                localMeta,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {i.outputs.slice(0, 5).map((p) => (
                              <button
                                type="button"
                                className="size-12 shrink-0 overflow-hidden rounded-md border bg-muted"
                                key={p.src}
                                onClick={() => goStudio(i)}
                                title="在创作页打开"
                              >
                                <Picture
                                  photo={p}
                                  className="h-full w-full object-cover"
                                />
                              </button>
                            ))}
                            <Button size="xs" onClick={() => goStudio(i)}>
                              创作页
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() => open(i)}
                            >
                              详情
                            </Button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </section>
              )
            })}
          </div>
        )
      ) : (
        <Gallery
          key={mode}
          hideSearch
          tiles={tiles}
          size={mode === "使用情况" ? 265 : 210}
          placeholder={run ? "搜索记录、场景、参数" : "搜索方案、角色或参数"}
          empty={
            !all.length
              ? run
                ? "在创作页创建生成任务后，记录会显示在这里"
                : "在创作页将草稿保存为方案后，可在这里复用"
              : mode === "正式作品"
                ? "尚未选为正式成片"
                : "暂无匹配内容"
          }
          open={(v) => (run ? goStudio(v.item) : open(v.item))}
          actions={(v, clear) => {
            const a = Array.from(new Set(v.map((x) => x.item)))
            const outputs = a.filter((i) => i.outputs.length)
            const comparisons = frames
              ? v.map((t, index) => ({
                  ...t.item,
                  id: t.item.id + "#frame" + index,
                  outputs: [t.photo],
                }))
              : outputs
            const score = (k: string, s: string) =>
              persist(
                a.map((i) => {
                  const updates = Object.fromEntries(
                    v
                      .filter(
                        (t) => t.item === i && i.outputs.includes(t.photo)
                      )
                      .map((t) => [k + "." + t.photo.src, s])
                  )
                  if (k === "pick") {
                    const hasApproved = i.outputs.some((p) => {
                      const nextPick =
                        updates["pick." + p.src] ?? pickOf(i, p)
                      return nextPick === "正式成片"
                    })
                    updates.state = hasApproved
                      ? "已完成"
                      : i.outputs.length < +i.fields.count
                        ? "部分完成"
                        : "待选片"
                  }
                  return mark(i, updates)
                }),
                clear
              )
            return (
              <>
                {run ? (
                  <>
                    {frames && (
                      <>
                        <Choose
                          label="批量选片"
                          value="批量选片"
                          options={["批量选片", ...picks]}
                          change={(s) => s !== "批量选片" && score("pick", s)}
                        />
                        <Choose
                          label="批量评分"
                          value="批量评分"
                          options={["批量评分", "1", "2", "3", "4", "5"]}
                          change={(s) => s !== "批量评分" && score("score", s)}
                        />
                      </>
                    )}
                    <Action
                      disabled={comparisons.length < 2}
                      on={() => pair(comparisons)}
                    >
                      对比 ({comparisons.length})
                    </Action>
                    <Action
                      disabled={!outputs.length}
                      on={() =>
                        pack(
                          frames
                            ? v.map((t) => ({ ...t.item, outputs: [t.photo] }))
                            : outputs,
                          true
                        )
                      }
                    >
                      下载成片
                    </Action>
                    <Choose
                      label="批量状态"
                      options={["批量状态", ...statuses]}
                      value="批量状态"
                      change={(state) =>
                        state !== "批量状态" && changeMany(a, { state }, clear)
                      }
                    />
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={<Button size="sm" variant="outline" />}
                      >
                        <MoreHorizontal className="size-4" />
                        更多
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-44">
                        <DropdownMenuItem
                          onClick={() =>
                            changeMany(
                              a,
                              { star: a.every((i) => i.meta?.star) ? "" : "1" },
                              clear
                            )
                          }
                        >
                          切换收藏
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => group(a)}>
                          <FolderInput className="size-3.5" />
                          移至项目
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => pack(a)}>
                          导出生成材料
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => fill(a)}>
                          回填所选
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => retry(a, clear)}>
                          重新创建
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() =>
                            persist(
                              a.map((i) =>
                                recipeFrom(
                                  prepareDraft(i, items),
                                  i.name,
                                  false
                                )
                              ),
                              clear
                            )
                          }
                        >
                          另存为方案
                        </DropdownMenuItem>
                        {frames && (
                          <DropdownMenuItem
                            onClick={() =>
                              w.train?.(
                                v
                                  .filter((t) => !isVideo(t.photo))
                                  .map((t) => ({
                                    ...t.photo,
                                    origin: t.item.id,
                                  }))
                              )
                            }
                          >
                            加入训练集
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          onClick={() =>
                            persist(
                              a.map((i) => ({ ...i, shelf: "archive" })),
                              clear
                            )
                          }
                        >
                          归档
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() =>
                            persist(
                              a.map((i) => ({
                                ...i,
                                shelf: "trash",
                                previousShelf: "",
                              })),
                              clear
                            )
                          }
                        >
                          移入回收站
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </>
                ) : (
                  <>
                    <Action on={() => retry(a, clear)}>批量创建任务</Action>
                    <Action
                      on={() =>
                        persist(
                          a.map((i) => ({
                            ...i,
                            id: crypto.randomUUID(),
                            name: i.name + " · 副本",
                            rev: 0,
                            meta: {},
                            fields: { ...i.fields, fork: i.id },
                          })),
                          clear
                        )
                      }
                    >
                      复制
                    </Action>
                    <Action on={() => group(a)}>移至项目</Action>
                    <Action
                      on={() =>
                        persist(
                          a.map((i) => ({ ...i, shelf: "archive" })),
                          clear
                        )
                      }
                    >
                      归档
                    </Action>
                    <Action
                      on={() =>
                        persist(
                          a.map((i) => ({
                            ...i,
                            shelf: "trash",
                            previousShelf: "",
                          })),
                          clear
                        )
                      }
                    >
                      移入回收站
                    </Action>
                  </>
                )}
              </>
            )
          }}
        />
      )}
      {!list.length && ["时间线", "分支树", "批次矩阵"].includes(mode) && (
        <div className="ig-empty">没有匹配的记录</div>
      )}
      {!!edit.length && <Move list={edit} {...w} close={() => group([])} />}
      {!!recover.length && (
        <Recover
          list={recover}
          persist={persist}
          problem={problem}
          close={() => fill([])}
        />
      )}
      {!!compare.length && (
        <Compare
          {...w}
          list={compare}
          readOnly={compare.some((i) => i.id.includes("#frame"))}
          close={() => pair([])}
          experiment={(i) => {
            pair([])
            experiment(i)
          }}
        />
      )}
      {rating && (
        <Evaluation {...rating} persist={persist} close={() => rate(null)} />
      )}
      {batch && (
        <Batch
          {...w}
          draft={apply(blank("recipe"), batch, items)}
          close={() => experiment(null)}
        />
      )}
    </main>
  )
}
function Move({
  list,
  items,
  persist,
  close,
}: { list: Item[]; close: () => void } & Workspace) {
  const [q, set] = useState<Fields>({})
  const p = items.find((i) => i.id === q.project)
  return (
    <Modal title="移动到项目" close={close}>
      <Select
        label="目标项目"
        list={items.filter((i) => i.kind === "project")}
        value={q.project}
        change={(i) => set({ project: i?.id || "", scene: "" })}
      />
      {p && (
        <Choose
          label="目标场景"
          options={["", ...scenes(p)]}
          value={q.scene}
          change={(scene) => set({ ...q, scene })}
        />
      )}
      <Action
        active
        disabled={!q.project}
        on={() =>
          persist(
            list.map((i) => mark(i, q)),
            close
          )
        }
      >
        移动 {list.length} 条
      </Action>
    </Modal>
  )
}
