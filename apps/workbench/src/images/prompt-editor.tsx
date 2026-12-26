import { useState } from "react"
import { Input } from "@/ui/input"
import { Textarea } from "@/ui/textarea"
import { useEditorRecovery } from "./drafts"
import { Choose, Field, Upload, useLocalPhotos } from "./controls"
import { Action, Modal, Tools } from "./gallery"
import type { Workspace } from "./workspace-types"
import {
  blank,
  readParts,
  renderPrompt,
  roles,
  variableNames,
  type Fields,
  type Item,
  type Photo,
} from "./model"
import { normalize, setFields, split, unique } from "./prompt-tools"
import { apply } from "./studio-apply"
import { Nav, PromptPicture, Select, models, sourcePhotos, version } from "./prompts-shared"

export function PromptEditor({
  initial,
  items,
  close,
  persist,
  problem,
  busy,
  after,
}: {
  initial: Item
  items: Item[]
  close: () => void
  persist: Workspace["persist"]
  problem: string
  busy: boolean
  after: (p: Item) => void
}) {
  const [p, set] = useState(initial),
    [more, advanced] = useState(!!initial.id),
    [model, choose] = useState(initial.fields.model || "")
  useEditorRecovery(initial, p, set)
  const [page, tab] = useState("内容")
  const [message, tell] = useState("")
  const f = p.fields,
    parts = readParts(f),
    fragment = !!f.fragment
  useLocalPhotos(p.photos, [])
  const update = (fields: Fields) => set(setFields(p, fields))
  const variables = variableNames(
    [
      f.prompt,
      ...parts.map((i) => i.text),
      ...Object.entries(f)
        .filter(([k]) => k.startsWith("adapt."))
        .map(([, v]) => v),
    ].join(" ")
  )
  const edit = (k: string, label: string, long = false, placeholder = "") => {
    const props = {
      value: f[k] || "",
      placeholder,
      onChange: (e: { target: { value: string } }) =>
        update({ [k]: e.target.value }),
    }
    return (
      <Field title={label}>
        {long ? (
          <Textarea
            className={k === "prompt" ? "min-h-44" : "min-h-20"}
            {...props}
          />
        ) : (
          <Input {...props} />
        )}
      </Field>
    )
  }
  function add(photos: Photo[]) {
    set({ ...p, photos: [...p.photos, ...photos] })
  }
  function save(again = false) {
    const item = {
      ...p,
      id: p.id || crypto.randomUUID(),
      name:
        p.name.trim() ||
        f.prompt?.trim().slice(0, 36) ||
        p.photos[0]?.detail ||
        "",
    }
    const duplicate = items.find(
      (i) =>
        i.kind === "prompt" &&
        i.id !== p.id &&
        !i.shelf &&
        f.prompt &&
        normalize(i.fields.prompt) === normalize(f.prompt) &&
        normalize(i.fields.negative) === normalize(f.negative)
    )
    if (
      duplicate &&
      !window.confirm(
        "与「" + duplicate.name + "」正负词相同，仍要单独保存吗？"
      )
    )
      return
    if (!item.name || (!f.prompt?.trim() && (!p.photos.length || fragment)))
      return tell("请填写提示词或添加来源示例")
    persist([item], () => {
      if (again) {
        set(blank("prompt"))
        tell("已保存，可继续收集")
        tab("内容")
      } else {
        close()
        after(item)
      }
    })
  }
  const fragments = items.filter(
    (i) => i.kind === "prompt" && i.fields.fragment && !i.shelf && i.id !== p.id
  )
  const swap = (i: number, d: number) => {
    const next = [...parts]
    next[i] = parts[i + d]
    next[i + d] = parts[i]
    update({ parts: JSON.stringify(next) })
  }
  const preview = apply(setFields(blank("recipe"), { model }), p, items)
  return (
    <Modal
      title={(p.rev ? "编辑" : "新建") + (fragment ? "片段" : "提示词")}
      close={() => {
        if (!busy && (p === initial || window.confirm("放弃未保存的修改？")))
          close()
      }}
    >
      <div
        className="grid gap-3"
        onPaste={(e) => {
          const files = Array.from(e.clipboardData.files).filter((f) =>
            f.type.startsWith("image/")
          )
          if (files.length) {
            e.preventDefault()
            add(
              files.map((file) => ({
                src: URL.createObjectURL(file),
                role: "示例",
                detail: file.name,
                origin: "",
              }))
            )
          }
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          add(
            Array.from(e.dataTransfer.files)
              .filter((f) => f.type.startsWith("image/"))
              .map((file) => ({
                src: URL.createObjectURL(file),
                role: "示例",
                detail: file.name,
                origin: "",
              }))
          )
        }}
      >
        <Input
          aria-label="提示词名称"
          placeholder="名称，留空取原文开头"
          value={p.name}
          onChange={(e) => set({ ...p, name: e.target.value })}
        />
        {!fragment && (
          <Nav
            names={["内容", "变量", "组合片段", "模型适配", "实际预览"]}
            value={page}
            set={tab}
          />
        )}
        {page === "内容" && (
          <>
            {edit(
              "prompt",
              "提示词原文",
              true,
              "粘贴原文，支持 {{服装}}、{{场景}} 等变量"
            )}
            {edit("negative", "负面提示词", true)}
            <div className="grid gap-3 sm:grid-cols-2">
              {edit("folder", "收藏夹")}
              {edit("tags", "标签", false, "用逗号分隔")}
              {edit("source", "来源链接或路径")}
              {edit("model", "适用模型")}
            </div>
            <Tools>
              <Upload role="示例" add={add}>
                来源示例
              </Upload>
              <span className="ig-sub">可拖放或粘贴图片</span>
              <Action on={() => advanced(!more)}>
                {more ? "收起附加信息" : "更多信息"}
              </Action>
            </Tools>
            <Tools>
              {sourcePhotos(p).map((v, i) => (
                <button
                  title="移除示例"
                  className="relative size-20 overflow-hidden rounded-lg"
                  key={i}
                  onClick={() =>
                    set({ ...p, photos: p.photos.filter((x) => x !== v) })
                  }
                >
                  <PromptPicture photo={v} />
                  <span className="absolute top-1 right-1 rounded bg-black/60 px-1 text-white">
                    ×
                  </span>
                </button>
              ))}
            </Tools>
            {more && (
              <>
                {edit("author", "原作者")}
                {edit("translation", "中文翻译", true)}
                <Field title="备注">
                  <Textarea
                    value={p.note}
                    onChange={(e) => set({ ...p, note: e.target.value })}
                  />
                </Field>
              </>
            )}
          </>
        )}
        {page === "变量" && (
          <>
            <p>
              在原文插入双花括号标记。角色由创作页选择，其他变量可填写默认值或在参考组合中绑定。
            </p>
            <Tools>
              {["角色", "服装", "场景", "光线", "景别"].map((k) => (
                <Action
                  key={k}
                  on={() =>
                    update({ prompt: (f.prompt || "") + " {{" + k + "}}" })
                  }
                >
                  + {k}
                </Action>
              ))}
            </Tools>
            {variables
              .filter((k) => k !== "角色")
              .map((k) => (
                <section key={k} className="ig-card">
                  <Tools>
                    <b>{k}</b>
                    <label>
                      <input
                        type="checkbox"
                        checked={!!f["optional." + k]}
                        onChange={(e) =>
                          update({
                            ["optional." + k]: e.target.checked ? "1" : "",
                          })
                        }
                      />{" "}
                      可选
                    </label>
                  </Tools>
                  {edit("var." + k, "默认值")}
                  {edit("options." + k, "候选项（逗号分隔，可在批量实验展开）")}
                </section>
              ))}
          </>
        )}
        {page === "组合片段" && (
          <>
            <Select
              label="添加片段"
              empty="选择片段固定当前版本"
              items={fragments}
              value=""
              set={(id) => {
                const part = fragments.find((i) => i.id === id)
                if (part)
                  update({
                    parts: JSON.stringify([
                      ...parts,
                      {
                        id,
                        name: part.name,
                        rev: version(part),
                        text: part.fields.prompt,
                      },
                    ]),
                  })
              }}
            />
            {!fragments.length && "可先在提示词库新建片段。"}
            {parts.map((v, i) => {
              const patch = (changes: Fields) =>
                update({
                  parts: JSON.stringify(
                    parts.map((x, n) => (n === i ? { ...x, ...changes } : x))
                  ),
                })
              const latest = fragments.find((x) => x.id === v.id)
              return (
                <section className="ig-card" key={i}>
                  <Tools>
                    <b>
                      {v.name} · {v.rev}
                    </b>
                    <Action on={() => patch({ off: v.off ? "" : "1" })}>
                      {v.off ? "启用" : "停用"}
                    </Action>
                    <Action
                      on={() => patch({ negative: v.negative ? "" : "1" })}
                    >
                      {v.negative ? "负向" : "正向"}
                    </Action>
                    <Action disabled={!i} on={() => swap(i, -1)}>
                      上移
                    </Action>
                    <Action
                      disabled={i === parts.length - 1}
                      on={() => swap(i, 1)}
                    >
                      下移
                    </Action>
                    <Action
                      on={() =>
                        update({
                          parts: JSON.stringify(
                            parts.filter((_, n) => n !== i)
                          ),
                        })
                      }
                    >
                      移除
                    </Action>
                    {latest && version(latest) !== v.rev && (
                      <Action
                        on={() =>
                          patch({
                            text: latest.fields.prompt,
                            rev: version(latest),
                          })
                        }
                      >
                        升级到 {version(latest)}
                      </Action>
                    )}
                  </Tools>
                  {v.text}
                </section>
              )
            })}
          </>
        )}
        {(page === "模型适配" || page === "实际预览") && (
          <>
            <Choose
              label="目标模型"
              options={unique([
                "通用原版",
                ...models(items).map((i) => i.fields.model),
                f.model,
              ])}
              value={model || "通用原版"}
              change={(v) => choose(v === "通用原版" ? "" : v)}
            />
            {page === "模型适配" ? (
              model ? (
                <>
                  {edit("adapt." + model, "专属原文（留空使用通用原版）", true)}
                  {edit("adapt." + model + ".negative", "专属负面提示词", true)}
                </>
              ) : (
                "选择模型配置专属版本"
              )
            ) : (
              <>
                <p className="ip-copy">{renderPrompt(preview.fields)}</p>
                <p className="ip-copy">{preview.fields.negative}</p>
              </>
            )}
          </>
        )}
        {p.rev > 0 && edit("reason", "本次修改说明")}
      </div>
      <div className="sticky bottom-0 grid gap-2 border-t bg-popover py-3">
        {(message || problem) && <p role="status">{problem || message}</p>}
        <Tools>
          <span className="ig-sub">
            {p.rev ? "修改模板时自动保存新版本" : "支持先存图，再补充提示词"}
          </span>
          <div className="ml-auto" />
          {!p.rev && !fragment && (
            <Action disabled={busy} on={() => save(true)}>
              保存并继续收集
            </Action>
          )}
          <Action active disabled={busy} on={() => save()}>
            保存
          </Action>
        </Tools>
      </div>
    </Modal>
  )
}
