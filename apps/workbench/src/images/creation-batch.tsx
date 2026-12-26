import { operation as imageOperation } from "./client"
import { filename, verifyArtifacts, experimentSummary } from "./materials"
import { useState } from "react"
import type { Workspace } from "./workspace-types"
import { Tools, Action, Modal } from "./gallery"
import { Choose, Picture } from "./controls"
import { FieldsGrid, Checks, Select } from "./model-fields"
import { providers, blank, type Fields, type Item } from "./model"
import { apply } from "./studio-apply"
import { references } from "./reference-model"
import { decode, stack, layers } from "./generation"
import {
  distinct,
  invalid,
  task,
  forPlatform,
  split,
  web,
  locked,
} from "./creation"
import { unpack } from "./training-files"
import { FileButton } from "./training-data"

export function Batch({
  draft,
  items,
  close,
  problem,
  persist,
  saveRule,
}: {
  draft: Item
  items: Item[]
  close: () => void
  problem: string
  persist: Workspace["persist"]
  saveRule?: (s: string) => void
}) {
  const [v, set] = useState<Fields>(() =>
      decode(draft.fields.rule, { mode: "全组合" })
    ),
    [disabled, skip] = useState<number[]>([])
  const [batch] = useState(() => crypto.randomUUID())
  const update = (x: Fields) => {
    set(x)
    skip([])
  }
  const options: Record<string, [string, Item[]]> = {
    character: ["角色", items.filter((i) => i.kind === "character")],
    prompt: [
      "提示词",
      items.filter(
        (i) => i.kind === "prompt" && i.fields.prompt && !i.fields.fragment
      ),
    ],
    reference: ["参考图与组合", references(items)],
    preset: ["模型与预设", items.filter((i) => i.kind === "preset")],
    provider: [
      "平台",
      providers.map((name) => ({ ...blank("preset"), id: name, name })),
    ],
  }
  const names: Fields = {
    weight: "LoRA 权重",
    seed: "Seed",
    cfg: "CFG",
    steps: "推理步数",
    ...Object.fromEntries(
      distinct(
        Array.from(
          (draft.fields.prompt || "").matchAll(/{{\s*([^{}]+?)\s*}}/g),
          (x) => x[1]
        )
      ).map((k) => ["var." + k, k])
    ),
  }
  const keys = [...Object.keys(options), ...Object.keys(names)]
  const dims = keys.map((k) => split(v[k])),
    pair = v.mode === "按顺序配对",
    count = pair
      ? Math.max(1, ...dims.map((x) => x.length))
      : dims.reduce((n, a) => n * Math.max(1, a.length), 1)
  const mismatch = pair && dims.some((x) => x.length > 1 && x.length !== count)
  const list: Item[] = []
  if (count <= 200 && !mismatch)
    for (let k = 0; k < count; k++) {
      let j = k,
        d = draft
      const params: Fields = {}
      for (const [n, key] of keys.entries()) {
        const a = dims[n]
        if (!a.length) continue
        const value = a[(pair ? k : j) % a.length]
        j = Math.floor(j / a.length)
        if (key === "provider") d = forPlatform(d, value, items)
        else if (options[key]) {
          const i = items.find((x) => x.id === value)
          if (i) d = locked(d, apply(d, i, items))
        } else params[key] = value
      }
      const f = { ...d.fields, ...params }
      if (f.stack) Object.assign(f, stack(f, layers(f)))
      const run = task(
        {
          ...d,
          name: (d.name || f.promptName || "创作") + " · " + (k + 1),
          fields: f,
        },
        batch,
        String(k + 1)
      )
      list.push(run)
    }
  const errors = list.map(
    (i) =>
      invalid(i, items) ||
      (web(i.fields) && ["seed", "cfg", "steps", "weight"].some((k) => v[k])
        ? "网页不支持这些数值对照"
        : v.weight && !i.fields.lora
          ? "未选择 LoRA"
          : "")
  )
  const chosen = list.filter((_, k) => !disabled.includes(k))
  return (
    <Modal title="批量创作与对照" close={close}>
      <Tools>
        <Choose
          label="组合方式"
          value={v.mode}
          options={["全组合", "按顺序配对", "指定组合"]}
          change={(mode) => update({ ...v, mode })}
        />
        <span>多值用逗号分隔，空项沿用草稿</span>
      </Tools>
      <div className="ir-fields">
        {Object.entries(options).map(([k, [name, a]]) => (
          <details key={k}>
            <summary>
              {name} · {split(v[k]).length}
            </summary>
            <Checks
              list={a}
              value={v[k] || ""}
              change={(s) => update({ ...v, [k]: s })}
            />
          </details>
        ))}
      </div>
      <FieldsGrid names={names} f={v} set={update} />
      <Tools>
        <b>
          预计 {count} 个任务 · 已选 {chosen.length}
        </b>
        <Action on={() => skip([])}>全选</Action>
        <Action on={() => skip(list.map((_, k) => k))}>清空选择</Action>
        {saveRule && (
          <Action on={() => saveRule(JSON.stringify(v))}>
            保存组合规则到草稿
          </Action>
        )}
      </Tools>
      {mismatch ? (
        "配对的维度应为单值或数量相同"
      ) : count > 200 ? (
        "单批最多 200 个任务，请减少变量"
      ) : (
        <div className="max-h-64 overflow-auto">
          {list.map((r, k) => (
            <label key={k} className="flex gap-2 border-b py-2 text-sm">
              <input
                type="checkbox"
                checked={!disabled.includes(k)}
                onChange={(e) =>
                  skip(
                    e.target.checked
                      ? disabled.filter((n) => n !== k)
                      : [...disabled, k]
                  )
                }
              />
              <span>
                {[
                  k + 1,
                  r.fields.characterName,
                  r.fields.promptName,
                  r.fields.provider,
                  r.fields.presetName,
                  r.fields.checkpoint && r.fields.checkpoint + " 步",
                  r.fields.weight && "权重 " + r.fields.weight,
                  r.fields.seed && "Seed " + r.fields.seed,
                  r.photos.length + " 张输入",
                ]
                  .filter(Boolean)
                  .join(" · ")}
                <small className="line-clamp-1 block">
                  {r.fields.resolved}
                </small>
                <b className="text-destructive">{errors[k]}</b>
              </span>
            </label>
          ))}
        </div>
      )}
      {problem}
      <Action
        active
        disabled={
          !chosen.length || errors.some((e, k) => !!e && !disabled.includes(k))
        }
        on={() => persist(chosen, close)}
      >
        创建 {chosen.length} 个任务
      </Action>
    </Modal>
  )
}

type Match = {
  hash: string
  actual?: string
  expected?: string
  file: File
  src: string
  id: string
  why: string
}
export function Recover({
  list,
  persist,
  problem,
  close,
}: {
  list: Item[]
  persist: Workspace["persist"]
  problem: string
  close: () => void
}) {
  const [rows, set] = useState<Match[]>([]),
    [note, tell] = useState(""),
    [busy, lock] = useState(false)
  const release = () => rows.forEach((r) => URL.revokeObjectURL(r.src))
  async function load(files: File[]) {
    lock(true)
    tell("")
    release()
    set([])
    try {
      const all = await unpack(files),
        path = (f: File) => f.webkitRelativePath || f.name
      const mapping = new Map<string, string>(),
        details = new Map<string, string>(),
        strict = new Set<string>(),
        roots = new Set<string>()
      let skipped = 0
      const manifests = all.filter((f) =>
        /(^|\/)(task|results?|run_manifest|manifest)\.json$/i.test(path(f))
      )
      for (const file of manifests) {
        const m = JSON.parse(await file.text()),
          root = path(file).replace(/[^/]+$/, "")
        if (m.kind === "training" || /train/i.test(m.task_type))
          throw Error("训练预览请在模型训练中导入")
        const key = m.recordId || m.taskId || m.id
        await verifyArtifacts(all, m, root)
        if (m.artifacts) roots.add(root)
        if (m.artifacts && !key) throw Error("标准结果清单缺少生成记录编号")
        if (key) mapping.set(root + "outputs/", key)
        for (const o of m.artifacts || m.outputs || m.results || []) {
          const dest = typeof o === "string" ? o : o.path || o.src || o.file
          if (!dest) continue
          const id = o.recordId || o.taskId || key
          if (id) {
            if (mapping.has(root + dest) && mapping.get(root + dest) !== id)
              throw Error("同名文件对应多条记录，请分开导入")
            mapping.set(root + dest, id)
          }
          if (m.artifacts) {
            strict.add(root + dest)
            if (!list.some((i) => i.id === id))
              throw Error("结果清单不属于当前所选记录")
          }
          if (m.run_id) details.set(root + dest, experimentSummary(m))
        }
        for (const r of m.metrics?.runs || []) {
          if (!r.file) continue
          const p = root + filename(r.file)
          const possible = list.filter(
            (i) =>
              !i.outputs.length &&
              i.fields.adapter === r.adapter &&
              Number(i.fields.weight) === r.scale &&
              Number(i.fields.seed) === r.seed &&
              (!m.base_model || String(m.base_model).includes(i.fields.model))
          )
          if (!key && possible.length === 1 && !mapping.has(p))
            mapping.set(p, possible[0].id)
          details.set(
            p,
            [
              experimentSummary(m),
              r.adapter,
              "权重 " + r.scale,
              "Seed " + r.seed,
              r.elapsed_sec !== undefined ? r.elapsed_sec + " 秒" : "",
            ].join(" · ")
          )
        }
      }
      const hashes = new Map<string, string>()
      const ids = [...new Set(list.flatMap((i) => i.outputs.map((o) => o.src)))]
      for (let i = 0; i < ids.length; i += 256) {
        for (const a of await imageOperation<{ id: string; hash: string }[]>(
          "fingerprints",
          { ids: ids.slice(i, i + 256) }
        ))
          hashes.set(a.id, a.hash)
      }
      const next: Match[] = [],
        seen = new Set<string>()
      for (const file of all.filter(
        (f) =>
          /\.(png|webp|jpe?g)$/i.test(f.name) && !/(^|\/)inputs\//.test(path(f))
      )) {
        if (
          !strict.has(path(file)) &&
          [...roots].some((root) => path(file).startsWith(root))
        ) {
          skipped++
          continue
        }
        const hash = Array.from(
          new Uint8Array(
            await crypto.subtle.digest("SHA-256", await file.arrayBuffer())
          ),
          (x) => x.toString(16).padStart(2, "0")
        ).join("")

        const p = path(file),
          mapped = mapping.get(p) || mapping.get(p.replace(/[^/]+$/, ""))
        const target = list.find(
          (i) => i.id === mapped || (!mapped && p.includes(i.id))
        )
        const uniqueKey = (target?.id || "") + ":" + hash
        if (target && seen.has(uniqueKey)) {
          skipped++
          continue
        }
        seen.add(uniqueKey)
        const duplicate = (target ? [target] : []).some((i) =>
          i.outputs.some((o) => (hashes.get(o.src) || o.src) === hash)
        )
        next.push({
          hash,
          file,
          actual: details.get(p),
          expected: strict.has(p) ? mapped : undefined,
          src: URL.createObjectURL(file),
          id: duplicate ? "" : target?.id || "",
          why: duplicate
            ? "已有相同图片，默认跳过"
            : target
              ? strict.has(p)
                ? "清单及校验值匹配"
                : details.has(p)
                  ? "历史实验匹配，请核对"
                  : "记录编号匹配"
              : "需要手动指定",
        })
      }
      release()
      set(next)
      tell(
        (next.length ? "已读取 " + next.length + " 张图片" : "未找到输出图片") +
          (skipped
            ? "，跳过同任务重复或不在包清单内的图片 " + skipped + " 张"
            : "")
      )
    } catch (e) {
      tell(String(e))
    } finally {
      lock(false)
    }
  }
  const changes = list
    .filter((i) => rows.some((r) => r.id === i.id))
    .map((i) => ({
      ...i,
      meta: {
        ...i.meta,
        ...Object.fromEntries(
          rows
            .filter((r) => r.id === i.id && r.actual)
            .map((r) => ["experiment." + filename(r.file.name), r.actual!])
        ),
      },
      outputs: [
        ...i.outputs,
        ...rows
          .filter((r) => r.id === i.id)
          .map((r) => ({
            src: r.src,
            origin: i.id,
            role: "成片",
            detail: r.file.name,
          })),
      ],
    }))
  const done = () => {
    release()
    close()
  }
  return (
    <Modal title="批量回填" close={done}>
      <Tools>
        <FileButton title="选择图片、清单或 ZIP" run={load} />
        <FileButton folder title="导入结果目录" run={load} />
      </Tools>
      <p>{busy ? "正在核对图片…" : note}</p>
      {rows.length > 0 && (
        <p>
          已关联 {rows.filter((r) => r.id).length} 张 · 跳过{" "}
          {rows.filter((r) => !r.id).length} 张 · 未补齐{" "}
          {
            list.filter(
              (i) =>
                i.outputs.length + rows.filter((r) => r.id === i.id).length <
                (Number(i.fields.count) || 1)
            ).length
          }{" "}
          条
        </p>
      )}
      {rows.map((r) => (
        <div key={r.src} className="flex items-center gap-3">
          <div className="size-20 shrink-0 overflow-hidden rounded">
            <Picture
              photo={{
                src: r.src,
                detail: r.file.name,
                origin: "",
                role: "成片",
              }}
            />
          </div>
          <div className="min-w-0 grow">
            <span className="block truncate">{r.file.name}</span>
            <small className="block break-words">{r.actual}</small>
            <Select
              label={r.why}
              list={r.expected ? list.filter((i) => i.id === r.expected) : list}
              value={r.id}
              empty="跳过"
              change={(i) =>
                set(rows.map((x) => (x === r ? { ...x, id: i?.id || "" } : x)))
              }
            />
          </div>
        </div>
      ))}
      {problem}
      <Action
        active
        disabled={!changes.length || busy}
        on={() => {
          const assigned = new Set<string>()
          for (const r of rows)
            if (r.id) {
              const k = r.id + ":" + r.hash
              if (assigned.has(k))
                return tell(
                  "同一任务重复分配了相同图片，请跳过一份：" + r.file.name
                )
              assigned.add(k)
            }
          persist(changes, done)
        }}
      >
        确认回填 {changes.length} 个任务
      </Action>
    </Modal>
  )
}
