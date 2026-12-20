import { useEditorRecovery } from "./drafts"
import { webPrompt } from "./generation"
import { ExecutionInfo, RecipeHistory } from "./creation-library"
import { picks, pickOf, recipeFrom, prepareDraft, field } from "./creation"
import type { Workspace } from "./characters"
import { Action } from "./gallery"
import { WebHandoff } from "./web-handoff"
import { asPreset, params as presetKeys } from "./generation"
import { useState } from "react"
import { Download, Trash2 } from "lucide-react"
import { Button } from "@/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/ui/dialog"
import { Input } from "@/ui/input"
import { Textarea } from "@/ui/textarea"
import {
  useLocalPhotos,
  Field,
  Params,
  PhotoList,
  Picture,
  Text,
  Upload,
} from "./controls"
import {
  blank,
  pendingLabel,
  labels,
  providers,
  roles,
  subjects,
  type Fields,
  type Item,
  type Photo,
} from "./model"

export function Editor({
  persist,
  train,
  initial,
  items,
  close,
  commit,
  remove,
  applyItem,
  view,
  open,
  exportTask,
  problem,
  busy,
  promote,
}: {
  persist: Workspace["persist"]
  train: (p: Photo[]) => void
  initial: Item
  items: Item[]
  close: () => void
  commit: (item: Item) => void
  remove: (item: Item) => void
  applyItem: (item: Item, p?: Photo) => void
  view: (p: Photo) => void
  open: (i: Item) => void
  exportTask: (item: Item) => void
  problem: string
  busy: boolean
  promote: (p: Photo, c?: Item) => void
}) {
  const [item, set] = useState(initial)
  useEditorRecovery(initial, item, set)
  const [provider, switchModel] = useState("Colab")
  const [confirm, ask] = useState(false)
  const [duplicates, reportDuplicates] = useState(0)
  const { fields: f, photos, outputs, kind } = item
  useLocalPhotos(photos, outputs)
  const savedOutputs = new Set(initial.outputs.map((photo) => photo.src))
  const run = kind === "run",
    snapshot = run || kind === "recipe"
  const linked = items.filter(
    (i) =>
      i.kind === "run" &&
      (field(i, kind === "prompt" ? "promptId" : kind) === item.id ||
        i.fields.parent === item.id ||
        i.photos.some((p) => p.origin === item.id)) &&
      i.id !== item.id
  )
  const sourcePreset = items.find(
    (i) => i.kind === "preset" && i.id === f.preset && i.rev
  )
  const parent = items.find((i) => i.id === f.parent)
  const character = items.find((i) => i.id === f.character)
  const setFields = (fields: Fields) => set({ ...item, fields })
  const text = (k: string, title: string, long = false, placeholder = "") => (
    <Text {...{ k, title, long, placeholder, f }} set={setFields} />
  )
  const options =
    kind === "character" ? subjects : kind === "prompt" ? ["示例"] : roles
  const dirty =
    item !== initial ||
    (initial.rev > 0 && items.some((v) => v.id === initial.id && v !== initial))
  const builtin = item.id.startsWith("default-")
  const summary = [
    ["角色", f.characterName],
    [
      "提示词",
      [f.promptName, f.promptRev && "v" + f.promptRev]
        .filter(Boolean)
        .join(" · "),
    ],
    ["模型适配", f.adaptation],
    ["参考组合", f.promptGroup],
    ["实验批次", f.batch],
    ["训练步数", f.checkpoint],
    ["步骤", f.stage],
    ["基础预设", f.presetName],
    [
      "实际权重",
      f.baseWeight && Number(f.weight) !== Number(f.baseWeight)
        ? f.weight + "（覆盖 " + f.baseWeight + "）"
        : "",
    ],
    [
      "执行",
      [f.provider, f.model, f.size, f.count + " 张"]
        .filter(Boolean)
        .join(" · "),
    ],
    ["风格 LoRA", [f.lora, f.weight].filter(Boolean).join(" · ")],
    [
      "参数",
      [
        f.precision,
        f.steps && f.steps + " 步",
        f.cfg && "CFG " + f.cfg,
        f.seed && "Seed " + f.seed,
        f.extra,
      ]
        .filter(Boolean)
        .join(" · "),
    ],
    ["角色参数", f.characterParams],
    [
      "实际提示词",
      ["GPT", "Gemini"].includes(f.provider)
        ? item.meta?.submitted || webPrompt(item)
        : f.resolved || f.prompt,
    ],
    ["负面提示词", f.negative],
  ]
  function dismiss() {
    if (!busy && (!dirty || window.confirm("放弃尚未保存的修改？"))) close()
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) dismiss()
      }}
    >
      <DialogContent variant="reader" className="gap-0">
        <DialogTitle className="truncate border-b px-5 py-4 pr-12">
          {snapshot
            ? item.name
            : (item.rev ? "编辑" : builtin ? "从内置预设新建" : "新建") +
              labels[kind]}
        </DialogTitle>
        <div
          inert={busy}
          className="grid min-h-0 gap-5 overflow-y-auto p-5 [overflow-wrap:anywhere]"
        >
          {(!snapshot || run) && (
            <Field title="名称">
              <Input
                value={item.name}
                className="text-foreground"
                onChange={(e) => set({ ...item, name: e.target.value })}
                placeholder={labels[kind] + "名称"}
              />
            </Field>
          )}
          {kind === "character" && (
            <>
              {text(
                "identity",
                "人物描述",
                true,
                "稳定的五官特征、体型和身份描述"
              )}
              {text("alias", "别名")}
              {text("group", "分组")}
              {text("age", "年龄设定")}
              {text("negative", "角色负面提示词", true)}
              <div className="flex flex-wrap gap-2">
                {providers.map((v) => (
                  <Button
                    size="sm"
                    key={v}
                    variant={provider === v ? "secondary" : "ghost"}
                    onClick={() => switchModel(v)}
                  >
                    {v}
                  </Button>
                ))}
              </div>
              {text(
                "params." + provider,
                provider + " 专属参数",
                true,
                "人物 LoRA、权重、触发词或补充要求"
              )}
            </>
          )}
          {kind === "prompt" && (
            <>
              {text(
                "prompt",
                "提示词原文",
                true,
                "支持 {{角色}}、{{服装}} 等变量"
              )}
              {text("negative", "负面提示词", true)}
              <div className="grid gap-3 sm:grid-cols-2">
                {text("source", "来源")}
                {text("model", "适用模型")}
              </div>
            </>
          )}
          {kind === "preset" && <Params f={f} set={setFields} />}
          {!snapshot && text("tags", "标签", false, "多个标签用逗号分隔")}
          {!snapshot &&
            kind !== "preset" &&
            !(
              kind === "character" &&
              item.rev &&
              initial === items.find((v) => v.id === item.id)
            ) && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong>
                    {kind === "character"
                      ? "原图与设定图"
                      : kind === "prompt"
                        ? "示例图片"
                        : "参考图片"}
                  </strong>
                  <Upload
                    role={options[0]}
                    add={(p) => set({ ...item, photos: [...photos, ...p] })}
                  />
                </div>
                {kind === "character" && (
                  <p className="text-xs text-muted-foreground">
                    在角色详情中选择默认身份参考与训练素材。
                  </p>
                )}
                <PhotoList
                  portrait={kind === "character"}
                  photos={photos}
                  options={options}
                  change={(photos) => set({ ...item, photos })}
                  view={view}
                />
              </>
            )}
          {snapshot && (
            <>
              {run ? (
                <ExecutionInfo
                  i={item}
                  set={set}
                  items={items}
                  open={open}
                  disabled={dirty}
                />
              ) : (
                <RecipeHistory {...{ item, items, applyItem, persist, open }} />
              )}
              {run && !dirty && (
                <div className="ig-tools">
                  <Action
                    on={() =>
                      persist(
                        [
                          recipeFrom(
                            prepareDraft(item, items),
                            item.name,
                            false
                          ),
                        ],
                        close
                      )
                    }
                  >
                    另存生成方案
                  </Action>
                  <Action
                    on={() =>
                      open({
                        ...blank("prompt"),
                        name: item.name,
                        fields: {
                          prompt: f.prompt,
                          negative: f.negative || "",
                        },
                        photos: item.photos,
                      })
                    }
                  >
                    保存提示词
                  </Action>
                </div>
              )}
              {f.promptId &&
                !dirty &&
                items.some((i) => i.id === f.promptId) && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      close()
                      location.hash = "prompt/" + f.promptId
                    }}
                  >
                    查看提示词 · {f.promptName}
                  </Button>
                )}
              {parent && (
                <Button
                  disabled={dirty}
                  variant="outline"
                  onClick={() => open(parent)}
                  className="max-w-full"
                >
                  <span className="truncate">上一步 · {parent.name}</span>
                </Button>
              )}
              {run && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong>
                    {item.shelf === "training" ? "训练预览" : "成片"} ·{" "}
                    {outputs.length}
                  </strong>
                  {!item.shelf && (
                    <Upload
                      role="成片"
                      add={(photos) => {
                        const seen = new Set(outputs.map((o) => o.src))
                        const fresh = photos.filter((p) => {
                          if (seen.has(p.src)) return false
                          seen.add(p.src)
                          return true
                        })
                        reportDuplicates(photos.length - fresh.length)
                        if (fresh.length)
                          set((current) => ({
                            ...current,
                            outputs: [...current.outputs, ...fresh],
                          }))
                      }}
                    >
                      回填成片
                    </Upload>
                  )}
                </div>
              )}
              {run && !item.shelf && ["GPT", "Gemini"].includes(f.provider) && (
                <WebHandoff
                  exported={(v) => {
                    if (dirty) set(v)
                    else persist([v])
                  }}
                  item={item}
                  set={set}
                  add={(p) => set({ ...item, outputs: [...outputs, ...p] })}
                />
              )}
              {run &&
                item.meta?.reviewFrom &&
                Number(item.meta.reviewFrom) > 0 &&
                outputs
                  .slice(Number(item.meta.reviewFrom))
                  .some((p) => !item.meta?.["pick." + p.src]) && (
                  <span role="status">已追加新成片，请复核选片。</span>
                )}
              {run && duplicates > 0 && (
                <span role="status" className="text-xs text-muted-foreground">
                  已跳过 {duplicates} 张重复成片
                </span>
              )}
              {run && (
                <div className="grid gap-3 sm:grid-cols-2">
                  {outputs.map((p, i) => (
                    <div className="grid min-w-0 gap-2" key={i}>
                      <button
                        className="h-56 overflow-hidden rounded-lg bg-muted"
                        onClick={() => view(p)}
                      >
                        <Picture photo={p} className="object-contain" />
                      </button>
                      {savedOutputs.has(p.src) && (
                        <div className="flex flex-wrap gap-1">
                          <Button
                            disabled={dirty}
                            size="sm"
                            onClick={() => applyItem(item, p)}
                          >
                            继续创作
                          </Button>
                          <select
                            aria-label={"选片 " + (i + 1)}
                            className="ir-select max-w-32"
                            value={pickOf(item, p)}
                            onChange={(e) =>
                              set({
                                ...item,
                                meta: {
                                  ...item.meta,
                                  ["pick." + p.src]: e.target.value,
                                  state:
                                    e.target.value === "正式成片"
                                      ? "已完成"
                                      : "待选片",
                                },
                              })
                            }
                          >
                            {picks.map((x) => (
                              <option key={x}>{x}</option>
                            ))}
                          </select>
                          <Action
                            disabled={dirty}
                            on={() => train([{ ...p, origin: item.id }])}
                          >
                            加入训练集
                          </Action>
                          <Button
                            disabled={dirty}
                            size="sm"
                            variant="outline"
                            onClick={() => promote(p)}
                          >
                            存为参考
                          </Button>
                          {character && (
                            <Button
                              disabled={dirty}
                              size="sm"
                              variant="outline"
                              onClick={() => promote(p, character)}
                            >
                              存为设定
                            </Button>
                          )}
                        </div>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          set({
                            ...item,
                            outputs: outputs.filter((_, j) => j !== i),
                          })
                        }
                      >
                        {savedOutputs.has(p.src)
                          ? "从任务移除"
                          : "移除待保存图片"}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
              <dl className="grid grid-cols-[5rem_minmax(0,1fr)] gap-3 text-sm">
                {summary
                  .filter(([, value]) => value)
                  .map(([key, value]) => (
                    <div key={key} className="contents">
                      <dt className="text-muted-foreground">{key}</dt>
                      <dd className="whitespace-pre-wrap">{value}</dd>
                    </div>
                  ))}
              </dl>
              {!!photos.length && (
                <div className="grid grid-cols-3 gap-3 sm:grid-cols-5">
                  {photos.map((p, i) => (
                    <button
                      key={i}
                      onClick={() => view(p)}
                      className="grid gap-1 text-left text-xs"
                    >
                      <span className="aspect-square overflow-hidden rounded-lg">
                        <Picture photo={p} className="object-cover" />
                      </span>
                      <span className="truncate">
                        {i + 1} · {p.role}
                      </span>
                      <span className="truncate text-muted-foreground">
                        {[p.angle, p.age, p.look, p.detail]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
          <Field title={run ? "结果评语 / 耗时 / 费用" : "备注"}>
            <Textarea
              className="text-foreground"
              value={item.note}
              onChange={(e) => set({ ...item, note: e.target.value })}
            />
          </Field>
          {(item.rev > 0 || builtin) && (
            <section className="grid min-w-0 gap-2">
              <strong>
                {run ? "后续创作" : "关联生成记录"} · {linked.length}
              </strong>
              {kind !== "run" && linked.some((i) => i.outputs.length > 0) && (
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                  {linked.flatMap((i) =>
                    i.outputs.map((p, n) => (
                      <button
                        key={i.id + n}
                        className="aspect-square overflow-hidden rounded-lg"
                        title={i.name}
                        onClick={() => view(p)}
                      >
                        <Picture photo={p} className="object-cover" />
                      </button>
                    ))
                  )}
                </div>
              )}
              {linked.map((i) => (
                <button
                  key={i.id}
                  disabled={dirty}
                  className="flex min-w-0 items-center gap-3 rounded-lg border p-2 text-left hover:bg-accent"
                  onClick={() => open(i)}
                >
                  {i.outputs[0] && (
                    <span className="size-14 shrink-0 overflow-hidden rounded-md">
                      <Picture photo={i.outputs[0]} className="object-cover" />
                    </span>
                  )}
                  <span className="flex-1 truncate">{i.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {i.fields.stage} ·{" "}
                    {i.outputs.length
                      ? i.outputs.length + " 张"
                      : pendingLabel(i)}
                  </span>
                </button>
              ))}
            </section>
          )}
        </div>
        <footer className="grid gap-2 border-t p-4">
          {problem && (
            <p role="alert" className="text-destructive">
              {problem}
            </p>
          )}
          {confirm ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="mr-auto">移入回收站？可在回收站中恢复。</span>
              <Button variant="outline" onClick={() => ask(false)}>
                取消
              </Button>
              <Button
                variant="destructive"
                disabled={busy}
                onClick={() => remove(item)}
              >
                移入回收站
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-2">
              {!!item.rev && item.shelf !== "trash" && !dirty && (
                <Button
                  variant="ghost"
                  className="mr-auto text-destructive"
                  aria-label="删除"
                  disabled={busy}
                  onClick={() => ask(true)}
                >
                  <Trash2 />
                </Button>
              )}
              {snapshot && !item.shelf && !dirty && (
                <>
                  <Button
                    variant="outline"
                    onClick={() => open(asPreset(item, items))}
                  >
                    另存预设
                  </Button>
                  {sourcePreset && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        const kept = Object.fromEntries(
                          Object.entries(sourcePreset.fields).filter(
                            ([k]) => !presetKeys.includes(k)
                          )
                        )
                        open({
                          ...sourcePreset,
                          fields: {
                            ...kept,
                            ...asPreset(item, items).fields,
                            reason: "从生成记录保存新版本",
                          },
                        })
                      }}
                    >
                      存为新版本
                    </Button>
                  )}
                  {f.preset && (
                    <Button
                      variant="outline"
                      onClick={() => (location.hash = "preset/" + f.preset)}
                    >
                      预设详情
                    </Button>
                  )}
                  {run && items.some((i) => i.id === f.preset) && (
                    <Button
                      variant="outline"
                      onClick={() =>
                        applyItem({
                          ...item,
                          fields: { ...item.fields, refreshPreset: "1" },
                        })
                      }
                    >
                      用最新预设
                    </Button>
                  )}
                </>
              )}
              {run && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => exportTask(initial)}
                >
                  <Download />
                  导出生成材料
                </Button>
              )}
              {item.id && (
                <Button
                  variant="outline"
                  disabled={busy || dirty}
                  onClick={() => applyItem(item)}
                >
                  {run ? "复用输入" : "用于创作"}
                </Button>
              )}
              <Button variant="outline" disabled={busy} onClick={dismiss}>
                关闭
              </Button>
              {(!snapshot || dirty) && (
                <Button
                  disabled={busy}
                  onClick={() => commit(builtin ? { ...item, id: "" } : item)}
                >
                  {busy ? "保存中…" : builtin ? "另存预设" : "保存"}
                </Button>
              )}
            </div>
          )}
        </footer>
      </DialogContent>
    </Dialog>
  )
}
