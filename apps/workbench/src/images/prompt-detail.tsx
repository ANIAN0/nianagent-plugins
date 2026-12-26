import { useState } from "react"
import { ArrowLeft, Camera, ExternalLink, Plus } from "lucide-react"
import { Input } from "@/ui/input"
import { Textarea } from "@/ui/textarea"
import { Button } from "@/ui/button"
import { Choose, Field, isVideo, Picture, Upload } from "./controls"
import { Action, EditFields, Gallery, Modal, Tools } from "./gallery"
import { inputPhotos, keyOf, references } from "./reference-model"
import {
  blank,
  caption,
  matchesPrompt,
  promptVersion,
  readParts,
  relatedTo,
  renderPrompt,
  roles,
  variableNames,
  versionFields,
  type Fields,
  type Item,
  type Photo,
} from "./model"
import {
  makeDraft,
  setFields,
  split,
  unique,
  versionAt,
} from "./prompt-tools"
import {
  Clipboard,
  Diff,
  Favorite,
  Nav,
  PromptPicture,
  Select,
  Starters,
  cover,
  formal,
  modelName,
  models,
  people,
  refs,
  results,
  sourcePhotos,
  state,
  verified,
  version,
  type Detail,
  type W,
} from "./prompts-shared"
import { PromptEditor } from "./prompt-editor"
import { Experiment, Outcomes } from "./prompt-outcomes"

export function Details(w: Detail) {
  const {
    p,
    runs,
    items,
    open,
    openInStudio,
    visit,
    persist,
    start,
    applyItem,
  } = w
  const goStudio = (i: Item) =>
    i.kind === "run" && openInStudio ? openInStudio(i.id) : open(i)
  const f = p.fields,
    photo = cover(p, runs),
    outputs = results(runs)
  const active = formal(runs),
    cs = people(items),
    presets = models(items)
  const [tab, set] = useState("概览"),
    [batch, plan] = useState(false),
    [chosen, select] = useState(""),
    [preset, choose] = useState("")
  const [large, view] = useState(false)
  const used = cs.filter(
    (c) => active.some((i) => relatedTo(i, c)) || c.fields["prompt." + p.id]
  )
  const c = cs.find(
    (i) =>
      i.id ===
      (chosen === "none" ? "" : chosen || (used.length === 1 ? used[0].id : ""))
  )
  const last = active.find(
    (i) =>
      i.outputs.length &&
      i.fields.preset &&
      i.fields.promptId === p.id &&
      (!c || relatedTo(i, c))
  )
  const m = presets.find(
    (i) =>
      i.id ===
      (preset === "default"
        ? ""
        : preset ||
          f.recommended ||
          c?.fields.recommended ||
          last?.fields.preset)
  )
  const [useVersion, versionChoice] = useState("")
  const chosenVersion = Math.min(
    promptVersion(p),
    Number(useVersion || p.fields.preferredVersion) || promptVersion(p)
  )
  const template = versionAt(p, chosenVersion)
  const draft = makeDraft(template, items, c, m)
  const save = (fields: Fields) => persist([setFields(p, fields)])
  const featured =
    active.find((i) => verified(p, i)) ||
    active.find((i) => i.outputs.some((v) => i.meta?.["star." + v.src])) ||
    active.find((i) => i.outputs.length)
  const imported = items.filter((i) => split(f.merged).includes(i.id))
  const schemes = items.filter(
    (i) => !i.shelf && i.kind === "recipe" && matchesPrompt(i, p)
  )
  const show = (i: Item) => (
    <button key={i.id} className="ip-row" onClick={() => goStudio(i)}>
      <div className="size-14 shrink-0 overflow-hidden rounded-lg bg-muted">
        <PromptPicture photo={i.outputs[0] || i.photos[0]} />
      </div>
      <span className="min-w-0 text-left">
        <b className="block truncate">{i.name}</b>
        <span className="ig-sub">
          {[
            i.fields.characterName,
            modelName(i),
            i.fields.seed && "Seed " + i.fields.seed,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
    </button>
  )
  return (
    <main className="ig-page">
      <Tools>
        <Action on={() => visit("")}>
          <ArrowLeft />
          提示词库
        </Action>
        <span className="ig-sub">{f.folder}</span>
        <div className="ml-auto" />
        <Favorite p={p} persist={persist} />
        <Action on={() => open(p)}>编辑{f.fragment ? "片段" : "提示词"}</Action>
        {!f.fragment && (
          <>
            <Action disabled={!f.prompt} on={() => plan(true)}>
              批量创作
            </Action>
            <Action active disabled={!f.prompt} on={() => start(draft)}>
              <Camera />
              用于创作
            </Action>
          </>
        )}
      </Tools>
      <div className="flex items-center gap-4">
        <button
          className="ip-mini"
          disabled={!photo}
          onClick={() => view(true)}
        >
          <PromptPicture photo={photo} />
        </button>
        <div className="grid min-w-0 gap-1">
          <h2 className="text-xl font-semibold">{p.name}</h2>
          <Tools>
            {split(f.tags).map((t) => (
              <span className="ip-tag" key={t}>
                {t}
              </span>
            ))}
          </Tools>
          <p className="ig-sub">
            {version(p)}　{f.fragment ? "片段" : state(p, runs)}　
            {active.length} 次创作　{outputs.length} 张成片　{used.length}{" "}
            个角色
          </p>
        </div>
      </div>
      <Nav
        names={
          f.fragment
            ? ["概览", "版本"]
            : [
                "概览",
                "版本",
                "来源示例",
                "角色",
                "参考图",
                "模型适配",
                "成片",
                "实验记录",
              ]
        }
        value={tab}
        set={set}
      />
      {tab === "概览" && (
        <>
          {!f.fragment && (
            <Tools>
              {promptVersion(p) > 1 && (
                <Choose
                  label="创作版本"
                  options={p.versions!.map((_, i) => "v" + (i + 1))}
                  value={"v" + chosenVersion}
                  change={(v) => versionChoice(v.slice(1))}
                />
              )}
              <Select
                label="创作角色"
                items={cs}
                value={c?.id || ""}
                empty="不指定角色"
                set={(v) => select(v || "none")}
              />
              <Select
                label="创作预设"
                items={presets}
                value={m?.id || ""}
                empty="角色推荐或默认模型"
                set={(v) => choose(v || "default")}
              />
              <span className="ig-sub">
                {!preset &&
                  !f.recommended &&
                  !c?.fields.recommended &&
                  last &&
                  "沿用最近成片预设 · "}
                {draft.photos.length} 张输入 · {draft.fields.model} ·{" "}
                {draft.fields.adaptation}
              </span>
            </Tools>
          )}
          <div className="ip-overview">
            <button
              disabled={!photo}
              className="ip-hero"
              onClick={() => view(true)}
            >
              <PromptPicture photo={photo} />
              {photo && (
                <span>
                  {outputs.some((o) => o.src === photo.src)
                    ? "实际成片"
                    : photo.role}
                </span>
              )}
            </button>
            <section className="ig-card">
              <Tools>
                <b>提示词原文 · v{chosenVersion}</b>
                <div className="ml-auto" />
                <Clipboard text={template.fields.prompt || ""} />
              </Tools>
              <p className="ip-copy">
                {template.fields.prompt || "待补充提示词"}
              </p>
              {template.fields.negative && (
                <>
                  <b>负面提示词</b>
                  <p className="ip-copy">{template.fields.negative}</p>
                </>
              )}
              {template.fields.translation && (
                <p className="ip-copy">{template.fields.translation}</p>
              )}
              {readParts(template.fields).length > 0 && (
                <p>
                  {readParts(template.fields)
                    .map((a) => a.name + " " + a.rev)
                    .join(" · ")}
                </p>
              )}
              {f.source && (
                <p className="ig-sub">
                  {f.author}　{f.source}
                </p>
              )}
              {p.note && <p>{p.note}</p>}
              {imported.map((i) => (
                <Action key={i.id} on={() => visit(i.id)}>
                  合并来源 · {i.name}
                </Action>
              ))}
            </section>
          </div>
          {!f.fragment && (
            <div className="grid gap-4 lg:grid-cols-2">
              <section className="ig-card">
                <Tools>
                  <b>本次参考 · {draft.photos.length}</b>
                  <Action on={() => set("参考图")}>管理组合</Action>
                </Tools>
                <Tools>
                  {draft.photos.map((v, i) => (
                    <div className="grid gap-1 text-xs" key={i}>
                      <button
                        className="ip-mini"
                        title={caption(v)}
                        onClick={() =>
                          open(items.find((x) => x.id === v.origin) || c || p)
                        }
                      >
                        <PromptPicture photo={v} />
                      </button>
                      {i + 1} · {v.role}
                    </div>
                  ))}
                </Tools>
                <details>
                  <summary>查看实际提示词</summary>
                  <p className="ip-copy">{renderPrompt(draft.fields)}</p>
                </details>
              </section>
              <section className="ig-card">
                <Tools>
                  <b>成功方案 · {schemes.length}</b>
                  <Action on={() => set("成片")}>从成片保存</Action>
                </Tools>
                {schemes.map(show)}
                {!schemes.length && featured && (
                  <>
                    <span className="ig-sub">历史案例</span>
                    {show(featured)}
                    <Tools>
                      <Action on={() => applyItem(featured)}>复用输入</Action>
                    </Tools>
                  </>
                )}
              </section>
            </div>
          )}
          {!!outputs.length && (
            <section className="ig-card">
              <Tools>
                <b>实际成片</b>
                <Action on={() => set("成片")}>查看与对比</Action>
              </Tools>
              <div className="ip-strip">
                {active.flatMap((i) =>
                  i.outputs.map((o, n) => (
                    <button key={i.id + n} onClick={() => goStudio(i)}>
                      <div className="aspect-[4/5] overflow-hidden rounded-lg">
                        <PromptPicture photo={o} />
                      </div>
                      <p className="ig-sub truncate">{modelName(i)}</p>
                    </button>
                  ))
                )}
              </div>
            </section>
          )}
        </>
      )}
      {tab === "版本" && <Versions {...w} />}
      {tab === "来源示例" && <Sources {...w} />}
      {tab === "角色" && (
        <Gallery
          tiles={cs.map((item) => ({
            item,
            id: item.id,
            title: item.name,
            photo:
              item.outputs[0] ||
              item.photos.find(
                (v) =>
                  !v.removed &&
                  (item.fields.cover ? v.src === item.fields.cover : true)
              ),
            info: active.filter((i) => relatedTo(i, item)).length + " 次使用",
            badge: item.fields["prompt." + p.id] ? "已固定" : "",
            footer: (
              <>
                <Action
                  on={() =>
                    persist([
                      setFields(item, {
                        ["prompt." + p.id]: item.fields["prompt." + p.id]
                          ? ""
                          : "1",
                      }),
                    ])
                  }
                >
                  {item.fields["prompt." + p.id] ? "取消固定" : "固定"}
                </Action>
                <Action on={() => start(makeDraft(p, items, item, m))}>
                  创作
                </Action>
              </>
            ),
          }))}
          placeholder="搜索角色"
          open={(v) => {
            location.hash = "character/" + v.id
          }}
          actions={(v, clear) => (
            <Action
              on={() =>
                persist(
                  v.map((t) => setFields(t.item, { ["prompt." + p.id]: "1" })),
                  clear
                )
              }
            >
              固定到角色
            </Action>
          )}
        />
      )}
      {tab === "参考图" && <References {...w} />}
      {tab === "模型适配" && (
        <>
          <Tools>
            <b>实际使用的模型与预设</b>
            <Action on={() => open(p)}>编辑模型适配</Action>
          </Tools>
          <div className="grid gap-3 md:grid-cols-2">
            {presets
              .slice()
              .sort(
                (a, b) =>
                  Number(active.some((r) => r.fields.preset === b.id)) -
                  Number(active.some((r) => r.fields.preset === a.id))
              )
              .map((i) => {
                const matches = active.filter((r) => r.fields.preset === i.id),
                  v = i.fields
                return (
                  <section key={i.id} className="ig-card">
                    <Tools>
                      <b>{i.name}</b>
                      {i.fields.prompts?.split(",").includes(p.id) && (
                        <span className="text-primary">推荐</span>
                      )}
                      <Action on={() => open(i)}>预设详情</Action>
                      <span className="ig-sub">{matches.length} 次创作</span>
                    </Tools>
                    <p className="ig-sub">
                      {[
                        v.model,
                        v.lora,
                        v.weight,
                        v.steps && v.steps + " 步",
                        v.size,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    <p className="line-clamp-3 text-sm">
                      {f["adapt." + v.model] || "使用通用原版"}
                    </p>
                    <Tools>
                      {matches.flatMap((r) =>
                        r.outputs.map((o, n) => (
                          <button
                            key={r.id + n}
                            className="ip-mini"
                            onClick={() => goStudio(r)}
                          >
                            <PromptPicture photo={o} />
                          </button>
                        ))
                      )}
                    </Tools>
                    <Tools>
                      <Action on={() => open(i)}>参数</Action>
                      <Action
                        active={f.recommended === i.id}
                        on={() =>
                          save({
                            recommended: f.recommended === i.id ? "" : i.id,
                          })
                        }
                      >
                        {f.recommended === i.id ? "已推荐" : "设为推荐"}
                      </Action>
                      <Action on={() => start(makeDraft(p, items, c, i))}>
                        用于创作
                      </Action>
                    </Tools>
                  </section>
                )
              })}
          </div>
        </>
      )}
      {(tab === "成片" || tab === "实验记录") && (
        <Outcomes key={tab} {...w} history={tab === "实验记录"} />
      )}
      {batch && (
        <Experiment
          {...w}
          list={[template]}
          initialC={c}
          initialM={m}
          close={() => plan(false)}
        />
      )}
      {large && photo && (
        <Modal title={p.name} close={() => view(false)}>
          <div className="h-[70dvh]">
            <Picture photo={photo} className="object-contain" />
          </div>
        </Modal>
      )}
    </main>
  )
}
function Versions({ p, persist, open, openInStudio, runs }: Detail) {
  const goStudio = (i: Item) => (openInStudio ? openInStudio(i.id) : open(i))
  const versions = p.versions || [
    { ...versionFields(p.fields), reason: "原始版本", date: String(p.updated) },
  ]
  const [from, select] = useState(Math.max(1, versions.length - 1))
  const a = versions[from - 1]
  return (
    <>
      <Tools>
        对比基准
        <Choose
          label="对比基准"
          options={versions.map((_, n) => "v" + (n + 1))}
          value={"v" + from}
          change={(v) => select(+v.slice(1))}
        />
      </Tools>
      {versions
        .map((v, index) => {
          const n = index + 1,
            item = versionAt(p, n)
          const images = runs.filter(
            (i) =>
              i.fields.promptId === p.id && i.fields.promptRev === String(n)
          )
          return (
            <section key={n} className="ig-card">
              <Tools>
                <b>
                  v{n} · {v.reason}
                </b>
                <span className="ig-sub">
                  {new Date(+v.date).toLocaleString()}
                </span>
                {n === versions.length ? (
                  "当前版本"
                ) : (
                  <Action
                    on={() =>
                      persist([setFields(item, { reason: "恢复 v" + n })])
                    }
                  >
                    恢复为新版本
                  </Action>
                )}
                <Action
                  on={() =>
                    open({
                      ...item,
                      id: "",
                      rev: 0,
                      versions: undefined,
                      name: p.name + " · 分支",
                      photos: item.photos.filter(
                        (x) => x.group || x.role === "示例"
                      ),
                      fields: {
                        ...item.fields,
                        merged: "",
                        preferredVersion: "",
                        cover: "",
                        branch: p.id + "@" + n,
                      },
                    })
                  }
                >
                  创建分支
                </Action>
                <Action
                  active={p.fields.preferredVersion === String(n)}
                  on={() =>
                    persist([
                      setFields(p, {
                        preferredVersion:
                          p.fields.preferredVersion === String(n)
                            ? ""
                            : String(n),
                      }),
                    ])
                  }
                >
                  {p.fields.preferredVersion === String(n)
                    ? "已推荐"
                    : "推荐此版本"}
                </Action>
                <Clipboard text={v.prompt || ""} />
              </Tools>
              <Diff a={a.prompt || ""} b={v.prompt || ""} />
              {(a.negative || v.negative) && (
                <Diff a={a.negative || ""} b={v.negative || ""} />
              )}
              {unique([...Object.keys(v), ...Object.keys(a)])
                .filter(
                  (k) =>
                    !["prompt", "negative", "date", "reason"].includes(k) &&
                    a[k] !== v[k]
                )
                .map((k) => (
                  <div key={k}>
                    <b>{k}</b>
                    <Diff a={a[k] || ""} b={v[k] || ""} />
                  </div>
                ))}
              <Tools>
                {images.flatMap((i) =>
                  i.outputs.map((o, j) => (
                    <button
                      key={i.id + j}
                      className="ip-mini"
                      onClick={() => goStudio(i)}
                    >
                      <PromptPicture photo={o} />
                    </button>
                  ))
                )}
              </Tools>
            </section>
          )
        })
        .reverse()}
    </>
  )
}
function Picker({
  items,
  close,
  add,
}: Pick<W, "items"> & { close: () => void; add: (p: Photo[]) => void }) {
  const tiles = references(items).flatMap((i) =>
    inputPhotos(i).map((p, j) => ({
      id: i.id + j,
      photo: p,
      title: i.name,
      info: caption(p),
      search: i.fields.tags,
    }))
  )
  return (
    <Modal title="从参考库选择" close={close}>
      <Gallery
        tiles={tiles}
        actions={(v) => (
          <Action
            active
            on={() => {
              add(v.map((t) => t.photo))
              close()
            }}
          >
            加入所选图片
          </Action>
        )}
      />
    </Modal>
  )
}
function Sources({ p, items, persist }: Detail) {
  const [picker, pick] = useState(false)
  const add = (ps: Photo[]) =>
    persist(
      [
        {
          ...p,
          photos: [...p.photos, ...ps.map((v) => ({ ...v, role: "示例" }))],
        },
      ],
      () =>
        ps.forEach((v) => {
          if (v.src.startsWith("blob:")) URL.revokeObjectURL(v.src)
        })
    )
  return (
    <>
      <Tools>
        <Upload role="示例" add={add} />
        <Action on={() => pick(true)}>从参考库选择</Action>
        <span className="ig-sub">来源示例不参与生成</span>
      </Tools>
      <Gallery
        tiles={sourcePhotos(p).map((photo, i) => ({
          photo,
          id: String(i),
          title: photo.detail || "来源示例",
          badge: photo.src === p.fields.cover ? "封面" : "",
        }))}
        empty="暂无来源示例，实际生成结果请查看成片"
        actions={(v, clear) => (
          <>
            {v.length === 1 && (
              <Action
                on={() =>
                  persist([setFields(p, { cover: v[0].photo.src })], clear)
                }
              >
                设为封面
              </Action>
            )}
            <Action
              on={() =>
                persist(
                  [
                    {
                      ...p,
                      photos: p.photos.filter(
                        (x) => !v.some((t) => t.photo === x)
                      ),
                    },
                  ],
                  clear
                )
              }
            >
              移除示例
            </Action>
          </>
        )}
      />
      {picker && <Picker items={items} add={add} close={() => pick(false)} />}
    </>
  )
}
function References({ p, runs, items, persist, open }: Detail) {
  const [group, name] = useState(
    p.fields.refGroup || refs(p)[0]?.group || "通用"
  )
  const [picker, pick] = useState(false)
  const groups = unique([...refs(p).map((x) => x.group!), p.fields.refGroup])
  const source = refs(p).filter((x) => x.group === group)
  const used = Array.from(
    new Map(
      runs.flatMap((i) => i.photos.map((v) => [keyOf(v), v] as const))
    ).values()
  )
  const [editing, edit] = useState<Photo | null>(null)
  const save = (ps: Photo[]) =>
    persist([
      { ...p, photos: [...p.photos.filter((x) => x.group !== group), ...ps] },
    ])
  const add = (photos: Photo[]) =>
    save([
      ...source,
      ...photos
        .filter((v) => !source.some((x) => keyOf(x) === keyOf(v)))
        .map((v) => ({
          ...v,
          group,
          role: roles.includes(v.role) ? v.role : "姿势",
        })),
    ])
  function move(n: number, d: number) {
    const next = [...source]
    next[n] = source[n + d]
    next[n + d] = source[n]
    save(next)
  }
  return (
    <>
      <section className="ig-card">
        <b>历史输入 · {used.length}</b>
        <Tools>
          {used.map((v) => (
            <button
              className="grid gap-1 text-left"
              key={keyOf(v)}
              onClick={() =>
                open(
                  items.find((i) => i.id === v.origin) ||
                    runs.find((r) => r.photos.includes(v))!
                )
              }
            >
              <div className="ip-mini">
                <PromptPicture photo={v} />
              </div>
              <span className="ig-sub">
                {v.role} · {v.detail}
              </span>
            </button>
          ))}
        </Tools>
        <p className="ig-sub">身份参考随角色切换。历史输入只用于追溯。</p>
      </section>
      <Tools>
        {groups.map((k) => (
          <Action key={k} active={k === group} on={() => name(k)}>
            {k}
            {p.fields.refGroup === k ? " · 默认" : ""}
          </Action>
        ))}
      </Tools>
      <Tools>
        <Input
          className="max-w-52"
          value={group}
          aria-label="组合名称"
          placeholder="填写新组合名称"
          onChange={(e) => name(e.target.value)}
        />
        <Action disabled={!group.trim()} on={() => pick(true)}>
          从参考库添加
        </Action>
        <Action
          disabled={!source.length && p.fields.refGroup !== group}
          on={() =>
            persist([
              setFields(p, {
                refGroup: p.fields.refGroup === group ? "" : group,
              }),
            ])
          }
        >
          {p.fields.refGroup === group ? "取消默认" : "设为默认组合"}
        </Action>
      </Tools>
      <Gallery
        tiles={source.map((photo, i) => ({
          id: photo.src + i,
          photo,
          title: i + 1 + " · " + caption(photo),
          info: [photo.variable, photo.strength, photo.memo]
            .filter(Boolean)
            .join(" · "),
          badge: photo.disabled ? "已停用" : photo.required ? "必需" : "启用",
          footer: (
            <>
              <Action on={() => edit(photo)}>配置</Action>
              <Action disabled={!i} on={() => move(i, -1)}>
                上移
              </Action>
              <Action disabled={i === source.length - 1} on={() => move(i, 1)}>
                下移
              </Action>
            </>
          ),
        }))}
        empty="填写组合名称，从参考库添加图片"
        actions={(v, clear) => (
          <>
            <Action
              on={() => {
                save(
                  source.map((x) =>
                    v.some((t) => t.photo === x)
                      ? { ...x, disabled: x.disabled ? "" : "1" }
                      : x
                  )
                )
                clear()
              }}
            >
              切换启用
            </Action>
            <Action
              on={() => {
                save(source.filter((x) => !v.some((t) => t.photo === x)))
                clear()
              }}
            >
              从组合移除
            </Action>
          </>
        )}
      />
      {picker && <Picker items={items} close={() => pick(false)} add={add} />}
      {editing && (
        <EditFields
          title="参考配置"
          initial={editing}
          fields={{
            role: ["用途", ...roles],
            variable: "绑定变量名",
            memo: "说明或变量值",
            strength: "参考强度（执行端支持时使用）",
            required: ["必需", "是"],
          }}
          close={() => edit(null)}
          submit={(v) =>
            save(
              source.map((x) =>
                x === editing ? { ...x, ...v, role: v.role || x.role } : x
              )
            )
          }
        />
      )}
    </>
  )
}
