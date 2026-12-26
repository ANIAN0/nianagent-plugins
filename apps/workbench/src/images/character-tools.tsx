import { useRef, useState } from "react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/ui/alert-dialog"
import { Choose, Field, Picture } from "./controls"
import { Action, Modal, Tools } from "./gallery"
import { MediaPicker } from "./media-picker"
import type { Workspace } from "./workspace-types"
import {
  blank,
  renderPrompt,
  settingTags,
  type Fields,
  type Item,
  type Photo,
} from "./model"
import {
  build,
  fresh,
  isImageFile,
  live,
  photoSet,
  split,
  unique,
} from "./character-model"

export function ImportCharacters({
  existing,
  persist,
  done,
}: {
  existing: Item[]
  persist: Workspace["persist"]
  done: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [groups, group] = useState<Map<string, File[]> | null>(null)
  const [error, fail] = useState("")
  const [busy, lock] = useState(false)
  const candidates = Array.from(groups || []).filter(
    ([name]) => !existing.some((i) => i.name === name)
  )
  const files = candidates.flatMap(([, list]) => list)
  function prepare(list: FileList | null) {
    const map = new Map<string, File[]>()
    for (const file of Array.from(list || [])) {
      if (!isImageFile(file)) continue
      const parts = file.webkitRelativePath.split("/")
      const name = parts.length > 2 ? parts[1] : parts[0]
      if (!map.has(name)) map.set(name, [])
      map.get(name)!.push(file)
    }
    group(map)
    fail("")
  }
  async function submit() {
    lock(true)
    const rows: Item[] = []
    const urls: string[] = []
    try {
      for (const [name, list] of candidates) {
        const item = { ...blank("character"), name }
        const seen = new Set<string>()
        for (const file of list) {
          const hash = await digest(file)
          if (seen.has(hash)) continue
          seen.add(hash)
          const src = URL.createObjectURL(file)
          urls.push(src)
          item.photos.push({ src, detail: file.name, role: "原图", origin: "" })
        }
        rows.push(item)
      }
      group(null)
      persist(rows, () => {
        urls.forEach((url) => URL.revokeObjectURL(url))
        done()
      })
    } catch {
      urls.forEach((url) => URL.revokeObjectURL(url))
      fail("文件读取失败，请重新选择")
    } finally {
      lock(false)
    }
  }
  const issue =
    candidates.length > 200 ||
    candidates.some(([, v]) => v.length > 500) ||
    files.reduce((n, f) => n + f.size, 0) > 63 * 1024 * 1024
      ? "每批最多 200 个角色、每人 500 张，总大小不超过 63 MB，请分批导入。"
      : ""
  return (
    <>
      <input
        hidden
        ref={input}
        type="file"
        multiple
        {...{ webkitdirectory: "" }}
        onChange={(e) => {
          prepare(e.target.files)
          e.target.value = ""
        }}
      />
      <Action on={() => input.current?.click()}>按文件夹导入</Action>
      {groups && (
        <Modal
          title="批量导入角色"
          close={() => {
            if (!busy) group(null)
          }}
        >
          <p>
            按一级子文件夹建档，根目录图片使用根文件夹名。自动跳过同名角色和角色内重复图片。
          </p>
          <div className="grid max-h-72 gap-2 overflow-auto">
            {Array.from(groups).map(([name, list]) => (
              <div key={name}>
                {name} · {list.length} 张{" "}
                {existing.some((i) => i.name === name) ? "（同名，跳过）" : ""}
              </div>
            ))}
          </div>
          <p>
            {error ||
              issue ||
              (!groups.size
                ? "没有找到 JPEG、PNG 或 WebP 图片"
                : "已选 " + files.length + " 张原图")}
          </p>
          <Tools>
            <Action
              active
              disabled={busy || !!issue || !candidates.length}
              on={() => void submit()}
            >
              {busy ? "检查图片中…" : "新建 " + candidates.length + " 个角色"}
            </Action>
          </Tools>
        </Modal>
      )}
    </>
  )
}
async function digest(file: File) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await file.arrayBuffer())
    ),
    (v) => v.toString(16).padStart(2, "0")
  ).join("")
}

export function Batch({
  items,
  persist,
  characters,
  close,
}: Workspace & { characters: Item[]; close: () => void }) {
  const [ids, set] = useState<string[]>([])
  const [weights, weight] = useState("")
  const [count, num] = useState("1")
  const [preset, model] = useState("")
  const prompts = items.filter(
    (i) =>
      i.kind === "prompt" && !i.fields.fragment && !!i.fields.prompt && !i.shelf
  )
  const models = items.filter((i) => i.kind === "preset" && !i.shelf)
  const ws = weights.trim() ? unique(split(weights)) : [""]
  const total = characters.length * ids.length * ws.length
  const jobs =
    total <= 200
      ? characters.flatMap((c) =>
          ids.flatMap((key) =>
            ws.map((w) => {
              const draft = build(
                c,
                items,
                models.find((v) => v.id === preset),
                prompts.find((v) => v.id === key)
              )
              const f: Fields = {
                ...draft.fields,
                count,
                stage: "批量生成",
              }
              if (w) f.weight = w
              f.resolved = renderPrompt(f)
              return {
                ...draft,
                kind: "run" as const,
                name: [c.name, f.promptName || key, w]
                  .filter(Boolean)
                  .join(" · "),
                fields: f,
              }
            })
          )
        )
      : []
  const invalid = jobs.some((i) => /{{[^{}]+}}/.test(i.fields.resolved))
    ? "含未填变量，请到创作页填写"
    : jobs.some((i) => weights.trim() && !i.fields.lora)
      ? "当前模型未配置 LoRA"
      : ""
  return (
    <Modal title="批量创作" close={close}>
      <p>{characters.map((c) => c.name).join("、")}</p>
      <div className="grid max-h-64 gap-2 overflow-auto sm:grid-cols-2">
        {prompts.map((p) => (
          <label key={p.id}>
            <input
              type="checkbox"
              checked={ids.includes(p.id)}
              onChange={() =>
                set(
                  ids.includes(p.id)
                    ? ids.filter((k) => k !== p.id)
                    : [...ids, p.id]
                )
              }
            />{" "}
            {p.name}
          </label>
        ))}
      </div>
      <Field title="生成预设">
        <Choose
          label="生成预设"
          value={models.find((i) => i.id === preset)?.name || "使用角色推荐或默认模型"}
          options={["使用角色推荐或默认模型", ...models.map((i) => i.name)]}
          change={(name) => {
            const found = models.find((i) => i.name === name)
            model(found?.id || "")
          }}
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field title="LoRA 权重">
          <Input
            placeholder="留空沿用预设，多个权重用逗号分隔"
            value={weights}
            onChange={(e) => weight(e.target.value)}
          />
        </Field>
        <Field title="每组张数">
          <Input
            type="number"
            min="1"
            max="99"
            value={count}
            onChange={(e) => num(e.target.value)}
          />
        </Field>
      </div>
      <Tools>
        {total} 个待回填任务 · 预计 {total * Number(count)} 张{" "}
        {invalid || (total > 200 ? "每批最多 200 个任务" : "")}
        <Action
          active
          disabled={
            !!invalid ||
            !jobs.length ||
            !/^([1-9]\d?)$/.test(count) ||
            !ws.length ||
            ws.some((w) => !Number.isFinite(+w))
          }
          on={() => persist(jobs, close)}
        >
          创建任务
        </Action>
      </Tools>
    </Modal>
  )
}

export type Removal = {
  title: string
  description: string
  action: string
  confirm: () => void
}
export function ConfirmRemoval({
  request,
  close,
}: {
  request: Removal
  close: () => void
}) {
  return (
    <AlertDialog
      open
      onOpenChange={(next) => {
        if (!next) close()
      }}
    >
      <AlertDialogContent size="sm" className="w-[calc(100vw-2rem)]">
        <AlertDialogHeader className="min-w-0">
          <AlertDialogTitle className="max-w-full wrap-anywhere">
            {request.title}
          </AlertDialogTitle>
          <AlertDialogDescription>{request.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={request.confirm}>
            {request.action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
