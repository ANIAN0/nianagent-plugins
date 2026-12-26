import { statusOf, mark } from "./creation"
import { useState } from "react"
import { Action, Tools } from "./gallery"
import { exportTasks, operation, webPrompt } from "./client"
import { type Item, type Photo } from "./model"
import {
  isSupportedMediaFile,
  isVideoFile,
  Picture,
  Text,
} from "./controls"

export function WebHandoff({
  item,
  set,
  add,
  exported,
}: {
  item: Item
  set: (v: Item) => void
  add: (p: Photo[]) => void
  exported: (i: Item) => void
}) {
  const [note, tell] = useState("")
  const link = item.meta?.conversation ?? item.fields.conversation
  const home =
    item.fields.provider === "GPT"
      ? "https://chatgpt.com/"
      : "https://gemini.google.com/app"
  const resume = link?.startsWith(home) && link !== home
  const text = webPrompt(item),
    provider = item.fields.provider
  function receive(files: FileList) {
    const list = [...files].filter(isSupportedMediaFile)
    if (list.length)
      add(
        list.map((f) => ({
          src: URL.createObjectURL(f),
          detail: f.name,
          origin: item.id,
          role: "成片",
          ...(isVideoFile(f) ? { mediaType: "video" } : {}),
        }))
      )
    tell(
      list.length
        ? "已添加 " + list.length + " 项成片，请保存"
        : "请提供 JPEG/PNG/WebP 图片或 MP4/WebM/MOV 视频"
    )
  }
  return (
    <div className="im-box">
      <Tools>
        <strong>{provider} 网页</strong>
        <Action
          active
          on={async () => {
            const enabled = item.photos.filter((p) => !p.disabled)
            if (enabled.some((p) => p.crop)) return tell("含局部裁剪图，请使用 ZIP 导出")
            if (enabled.some((p) => p.src.startsWith("blob:"))) return tell("请先保存全部参考图")
            const ids = item.photos
              .filter((p) => !p.disabled && !p.src.startsWith("blob:"))
              .map((p) => p.src)
            if (!ids.length) {
              tell("当前没有已保存的参考图可复制")
              return
            }
            try {
              const res = await operation<{ count: number }>("copyAssets", {
                ids,
              })
              if (statusOf(item) === "待执行")
                exported(mark(item, { state: "已导出" }))
              tell(`已复制 ${res.count} 张有序参考图，切到 ${provider} 按 Ctrl+V 粘贴`)
            } catch (e) {
              tell(e instanceof Error ? e.message : "复制参考图失败")
            }
          }}
        >
          复制参考图 ({item.photos.filter((p) => !p.disabled).length})
        </Action>
        <Action
          active
          on={async () => {
            try {
              await navigator.clipboard.writeText(text)
              tell("已复制网页提示词")
            } catch {
              tell("请展开下方内容手动复制")
            }
          }}
        >
          复制网页提示词
        </Action>
        <Action
          on={async () => {
            try {
              await exportTasks([item], false, true)
              if (statusOf(item) === "待执行")
                exported(mark(item, { state: "已导出" }))
              tell("已导出按顺序编号的输入图片和网页提示词")
            } catch (e) {
              tell(String(e))
            }
          }}
        >
          下载网页素材
        </Action>
        <a
          target="_blank"
          rel="noreferrer"
          className="text-primary underline"
          href={resume ? link : home}
        >
          {resume ? "继续原对话" : "打开 " + provider} ↗
        </a>
      </Tools>
      <div className="flex gap-2 overflow-x-auto">
        {item.photos.map((p, k) => (
          <div key={k} className="w-24 shrink-0" title={p.detail}>
            <div className="h-24 overflow-hidden rounded">
              <Picture photo={p} className="object-contain" />
            </div>
            {k + 1} · {p.role}
          </div>
        ))}
      </div>
      <details>
        <summary>网页提示词及 {item.photos.length} 张输入说明</summary>
        <p className="whitespace-pre-wrap">{text}</p>
      </details>
      <Text
        title="对话链接"
        k="conversation"
        f={{ conversation: item.fields.conversation || "", ...item.meta }}
        set={(meta) => set({ ...item, meta })}
      />
      <details>
        <summary>记录实际提交内容与本轮修改</summary>
        <Text
          title="实际提交文本"
          k="submitted"
          long
          f={{ submitted: text, ...item.meta }}
          set={(meta) => set({ ...item, meta })}
        />
        <Text
          title="本轮修改说明"
          k="modifications"
          long
          f={item.meta || {}}
          set={(meta) => set({ ...item, meta })}
        />
      </details>
      <div
        tabIndex={0}
        className="rounded-lg border border-dashed p-4 text-center focus:ring"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          receive(e.dataTransfer.files)
        }}
        onPaste={(e) => receive(e.clipboardData.files)}
      >
        拖入成片或点击此处粘贴
      </div>
      {note}
    </div>
  )
}
