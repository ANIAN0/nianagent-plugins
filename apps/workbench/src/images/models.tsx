import { useRef, useState } from "react"
import { Boxes, Camera, Layers as LayersIcon, Server, Star } from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Choose } from "./controls"
import { Action, Gallery, Tools } from "./gallery"
import { FieldsGrid, Select, Tabs } from "./model-fields"
import { Compare, Lab } from "./model-lab"
import {
  assets,
  decode,
  ids,
  issues,
  layers,
  matches,
  presetFor,
  types,
  unique,
} from "./generation"
import { checkWeights } from "./client"
import { blank, providers, type Fields, type Item } from "./model"
import {
  changed,
  clone,
  download,
  frames,
  history,
  link,
  owned,
  runs,
  stats,
  summary,
  views,
  type Props,
  type W,
} from "./models-shared"
import { Batch } from "./models-batch"
import { Detail } from "./models-detail"
import { Comparisons, Matrix } from "./models-compare"

export function Models(props: Props) {
  const { items, id, visit, open, persist, applyItem } = props
  const [tab, select] = useState(views[0]),
    [view, filter] = useState("全部预设"),
    [q, query] = useState<Fields>({}),
    [table, toggle] = useState(false)
  const [panel, set] = useState<{
    mode: string
    list: Item[]
    clear?: () => void
  } | null>(null)
  const [status, mark] = useState<Fields>({}),
    [note, tell] = useState("")
  const input = useRef<HTMLInputElement>(null)
  const act: W["act"] = (mode, list, clear) => set({ mode, list, clear })
  const r = items.find(
    (i) => i.id === id && ["asset", "preset"].includes(i.kind)
  )
  const presets = items.filter((i) => i.kind === "preset")
  const adapters = assets(items, "LoRA")
  async function check(list: Item[]) {
    const picked = adapters.filter((x) =>
      list.some((i) => x.id === i.id || matches(i.fields, x))
    )
    const problems = unique(
      list
        .filter((i) => i.kind === "preset")
        .flatMap((i) => {
          const a = issues(i.fields, undefined, items)
          return [...a.errors, ...a.warnings]
        })
    )
    tell("正在检查权重文件…")
    try {
      const resp = picked.length
        ? await checkWeights(picked.map((i) => i.id))
        : []
      mark({
        ...status,
        ...Object.fromEntries(resp.map((i) => [i.id, i.status])),
      })
      const bad = resp.filter(
        (x) => !["校验一致", "可读，尚无校验基准"].includes(x.status)
      )
      tell(
        [
          "已检查 " + resp.length + " 个权重文件",
          ...bad.map(
            (x) => items.find((i) => i.id === x.id)?.name + " · " + x.status
          ),
          ...problems,
          resp.length && resp.every((x) => x.status === "校验一致")
            ? "全部校验一致"
            : resp.some((x) => x.status === "可读，尚无校验基准")
              ? "部分文件可读但尚无校验基准"
              : "",
        ]
          .filter(Boolean)
          .join(" · ")
      )
    } catch (e) {
      tell((e as Error).message)
    }
  }
  const w = { ...props, act, status, check }
  const close = () => {
    panel?.clear?.()
    set(null)
  }
  const dialog =
    panel &&
    (panel.mode === "对比" ? (
      <Compare
        {...w}
        list={panel.list}
        close={close}
        experiment={(i) => act("实验", [i])}
      />
    ) : panel.mode === "实验" ? (
      <Lab {...w} list={panel.list} close={close} />
    ) : (
      <Batch {...panel} w={w} close={close} />
    ))
  const preset = tab === views[0],
    adapter = tab === views[2],
    env = tab === views[3]
  const kind = types[views.indexOf(tab) - 1]
  const viewsMap: Record<string, Item[]> = {
    全部预设: presets.filter(owned),
    我的收藏: presets.filter((i) => i.fields.star),
    最近使用: presets
      .filter((i) => history(items, i).length)
      .sort(
        (a, b) => history(items, b)[0].updated - history(items, a)[0].updated
      ),
    推荐预设: presets.filter(
      (i) =>
        i.fields.recommended ||
        i.fields.characters ||
        items.some(
          (c) => c.kind === "character" && c.fields.recommended === i.id
        )
    ),
    效果优秀: presets.filter((i) => +stats(history(items, i)).avg >= 4),
    待验证: presets.filter(
      (i) =>
        owned(i) && !stats(history(items, i)).n && i.fields.state !== "已验证"
    ),
    内置模板: presets.filter((i) => !owned(i)),
  }
  for (const folder of unique(
    presets.flatMap((i) =>
      ids(i.fields.folders).flatMap((s) =>
        s.split("/").map((_, j) =>
          s
            .split("/")
            .slice(0, j + 1)
            .join("/")
        )
      )
    )
  ))
    viewsMap[folder] = presets.filter((i) =>
      ids(i.fields.folders).some(
        (s) => s === folder || s.startsWith(folder + "/")
      )
    )
  const base = preset
    ? viewsMap[view] || viewsMap["全部预设"]
    : assets(items, kind)
  const rows = base.filter((i) => {
    const f = i.fields,
      a = history(items, i)
    return (
      (!q.model || q.model === f.model) &&
      (!q.series ||
        q.series === f.series ||
        layers(f).some((x) => x.series === q.series)) &&
      (!q.scene || f.scene === q.scene) &&
      (!q.provider || f.provider === q.provider) &&
      (!q.character ||
        ids(f.characters).includes(q.character) ||
        a.some((t) => t.fields.character === q.character)) &&
      (!q.usage || a.some((t) => t.photos.some((p) => p.role === q.usage))) &&
      (!q.cap || decode<Fields>(f.capabilities, {})[q.cap] === "支持") &&
      (!q.min || +f.weight >= +q.min) &&
      (!q.max || +f.weight <= +q.max) &&
      (!q.problem ||
        adapters.some(
          (x) =>
            matches(f, x) &&
            status[x.id] &&
            !["校验一致", "可读，尚无校验基准"].includes(status[x.id])
        )) &&
      (!q.text ||
        [i.name, i.note, ...Object.values(f)]
          .join(" ")
          .toLowerCase()
          .includes(q.text.toLowerCase()))
    )
  })
  if (q.order === "使用次数")
    rows.sort((a, b) => history(items, b).length - history(items, a).length)
  if (q.order === "综合评分")
    rows.sort(
      (a, b) => +stats(history(items, b)).avg - +stats(history(items, a)).avg
    )
  if (adapter)
    rows.sort(
      (a, b) =>
        (a.fields.series || "").localeCompare(b.fields.series || "") ||
        +a.fields.checkpoint - +b.fields.checkpoint
    )
  const option = (k: string, title: string, a: string[]) => (
    <Choose
      label={title}
      value={q[k] || title}
      options={[title, ...unique(a)]}
      change={(v) => query({ ...q, [k]: v === title ? "" : v })}
    />
  )
  const controls = (
    <>
      {(preset || adapter) &&
        option(
          "model",
          "全部模型",
          base.map((i) => i.fields.model)
        )}
      {(preset || adapter) &&
        option(
          "series",
          "全部系列",
          adapters.map((i) => i.fields.series)
        )}
      {preset && option("order", "默认排序", ["使用次数", "综合评分"])}
    </>
  )
  const buttons = (a: Item[], clear: () => void) => (
    <>
      {preset && (
        <>
          <Action active on={() => act("实验", a, clear)}>
            参数实验
          </Action>
          <Action
            on={() =>
              act(
                "对比",
                a.map(
                  (i) => history(items, i).find((x) => x.outputs.length) || i
                ),
                clear
              )
            }
          >
            对比
          </Action>
          <Action on={() => download(a)}>导出</Action>
        </>
      )}
      {(preset || adapter) && (
        <Action on={() => void check(a)}>校验文件</Action>
      )}
      {a.every(owned) && (
        <>
          <Action
            on={() =>
              persist(
                a.map((i) =>
                  changed(i, {
                    star: a.every((x) => x.fields.star) ? "" : "1",
                  })
                ),
                clear
              )
            }
          >
            {a.every((i) => i.fields.star) ? "取消收藏" : "收藏"}
          </Action>
          <select
            className="ir-select"
            value=""
            aria-label="批量操作"
            onChange={(e) => act(e.target.value, a, clear)}
          >
            <option value="" disabled>
              批量操作
            </option>
            {[
              "批量整理",
              ...(preset ? ["修改参数", "生成变体", "批量关联"] : []),
              "归档",
              "移入回收站",
            ].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </>
      )}
    </>
  )
  async function upload(file: File) {
    try {
      const data = JSON.parse(await file.text())
      if (
        data.version !== 1 ||
        !Array.isArray(data.presets) ||
        !data.presets.length ||
        data.presets.length > 200
      )
        throw Error("请导入工作台导出的预设文件")
      if (
        !data.presets.every(
          (i: Item) =>
            typeof i.name === "string" &&
            i.fields &&
            typeof i.fields === "object" &&
            Object.values(i.fields).every((v) => typeof v === "string")
        )
      )
        throw Error("文件中存在无效预设")
      const next = data.presets.map((i: Item) => ({
        ...blank("preset"),
        fields: i.fields,
        name: i.name + " · 导入",
        note: i.note || "",
      }))
      if (window.confirm("导入 " + next.length + " 个预设副本？")) persist(next)
    } catch (e) {
      tell((e as Error).message)
    }
  }
  return (
    <main className="ig-page im-page">
      {note && (
        <div role="status" className="ig-sub">
          {note}
        </div>
      )}
      {id ? (
        r ? (
          <Detail key={id} r={r} w={w} />
        ) : (
          <div className="ig-empty">
            资产已移除 <Action on={() => visit("")}>返回列表</Action>
          </div>
        )
      ) : (
        <>
          <Tabs
            names={views}
            value={tab}
            set={(k) => {
              select(k)
              query({})
              toggle(false)
              tell("")
            }}
          />
          {tab === views[4] ? (
            <Comparisons w={w} />
          ) : (
            <>
              <Tools>
                <h2 className="mr-auto font-semibold">
                  {preset ? view : tab} · {rows.length}
                </h2>
                {preset && (
                  <>
                    <Action on={() => toggle(!table)}>
                      {table ? "返回图库" : "参数表格"}
                    </Action>
                    <Action on={() => input.current?.click()}>导入</Action>
                    <input
                      hidden
                      type="file"
                      accept=".json"
                      ref={input}
                      onChange={(e) => {
                        if (e.target.files?.[0]) void upload(e.target.files[0])
                        e.target.value = ""
                      }}
                    />
                  </>
                )}
                {(adapter || preset) && (
                  <Action on={() => void check(rows)}>检查权重</Action>
                )}
                {!preset && (
                  <Action
                    active
                    on={() =>
                      open({
                        ...blank("asset"),
                        fields: { type: kind, provider: providers[0] },
                      })
                    }
                  >
                    新建{kind}
                  </Action>
                )}
              </Tools>
              <div className={"ir-layout" + (!preset ? " ir-wide" : "")}>
                {preset && (
                  <aside className="ir-nav">
                    {Object.entries(viewsMap).map(([k, a]) => (
                      <button
                        key={k}
                        aria-pressed={view === k}
                        onClick={() => {
                          filter(k)
                          query({})
                        }}
                      >
                        {k}
                        <small>{a.length}</small>
                      </button>
                    ))}
                  </aside>
                )}
                <div className="im-stack">
                  {preset && (
                    <details>
                      <summary>更多筛选</summary>
                      <div className="ir-fields">
                        {option("provider", "执行方式", providers)}
                        {option(
                          "scene",
                          "适用场景",
                          base.map((i) => i.fields.scene)
                        )}
                        {option(
                          "usage",
                          "参考用途",
                          runs(items).flatMap((i) =>
                            i.photos.map((p) => p.role)
                          )
                        )}
                        {option("cap", "已支持能力", [
                          "多图输入",
                          "LoRA",
                          "局部重绘",
                          "扩图",
                          "Seed",
                        ])}
                        <Select
                          label="关联角色"
                          list={items.filter((i) => i.kind === "character")}
                          value={q.character}
                          change={(x) =>
                            query({ ...q, character: x?.id || "" })
                          }
                        />
                        <FieldsGrid
                          f={q}
                          set={query}
                          names={{ min: "最低权重", max: "最高权重" }}
                        />
                        <label>
                          <input
                            type="checkbox"
                            checked={!!q.problem}
                            onChange={(e) => {
                              query({
                                ...q,
                                problem: e.target.checked ? "1" : "",
                              })
                              if (e.target.checked) void check(base)
                            }}
                          />{" "}
                          文件异常
                        </label>
                        <Action on={() => query({})}>重置筛选</Action>
                      </div>
                    </details>
                  )}
                  {table ? (
                    <>
                      <Tools>
                        <Input
                          aria-label="搜索预设"
                          value={q.text || ""}
                          onChange={(e) =>
                            query({ ...q, text: e.target.value })
                          }
                        />
                        {controls}
                      </Tools>
                      <div className="im-scroll">
                        <table>
                          <thead>
                            <tr>
                              {[
                                "预设",
                                "模型",
                                "训练步数",
                                "权重",
                                "推理步数",
                                "CFG",
                                "尺寸",
                                "使用次数",
                              ].map((k) => (
                                <th key={k}>{k}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {rows.map((i) => (
                              <tr key={i.id}>
                                <td>
                                  <Action on={() => visit(i.id)}>
                                    {i.name}
                                  </Action>
                                </td>
                                {[
                                  "model",
                                  "checkpoint",
                                  "weight",
                                  "steps",
                                  "cfg",
                                  "size",
                                ].map((k) => (
                                  <td key={k}>{i.fields[k] || "—"}</td>
                                ))}
                                <td>{history(items, i).length}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  ) : (
                    <Gallery
                      key={tab + view}
                      size={206}
                      placeholder="搜索名称、模型、标签或文件"
                      tools={controls}
                      empty="暂无匹配资产"
                      tiles={rows.map((i) => {
                        const f = i.fields,
                          h = history(items, i),
                          a = stats(h),
                          cover = frames(i, items)[0]?.photo
                        return {
                          id: i.id,
                          item: i,
                          title: i.name,
                          photo: cover,
                          hoverPhoto: frames(i, items)[1]?.photo,
                          search: [...Object.values(f), i.note].join(" "),
                          badge:
                            status[i.id] ||
                            (f.star
                              ? "★ 收藏"
                              : env
                                ? "手动交接"
                                : adapter
                                  ? ids(f.training).length + " 张训练预览"
                                  : f.provider),
                          info: [
                            env
                              ? f.workflow
                              : adapter
                                ? f.trainModel || f.model
                                : f.model,
                            h.length + " 次",
                            a.photos.length + " 张",
                            a.n && "★ " + a.avg + " (" + a.n + ")",
                          ]
                            .filter(Boolean)
                            .join(" · "),
                          content: (
                            <span className="im-icon">
                              {env ? (
                                <Server />
                              ) : adapter ? (
                                <LayersIcon />
                              ) : (
                                <Boxes />
                              )}
                              {f.series || f.provider}
                            </span>
                          ),
                          footer: (
                            <>
                              {owned(i) && (
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label="收藏资产"
                                  onClick={() =>
                                    persist([
                                      changed(i, { star: f.star ? "" : "1" }),
                                    ])
                                  }
                                >
                                  <Star
                                    className={
                                      f.star
                                        ? "fill-amber-400 text-amber-500"
                                        : ""
                                    }
                                  />
                                </Button>
                              )}
                              <Action on={() => visit(i.id)}>详情</Action>
                              {!env && (
                                <Action
                                  on={() =>
                                    applyItem(preset ? i : presetFor(i, items))
                                  }
                                >
                                  创作
                                </Action>
                              )}
                            </>
                          ),
                        }
                      })}
                      open={(t) => visit(t.id)}
                      actions={(v, clear) =>
                        buttons(
                          v.map((t) => t.item),
                          clear
                        )
                      }
                    />
                  )}
                </div>
              </div>
            </>
          )}
        </>
      )}
      {dialog}
    </main>
  )
}
