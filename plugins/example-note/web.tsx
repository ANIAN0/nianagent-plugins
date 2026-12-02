import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import ReactMarkdown from "react-markdown"
import type {
  PluginDeliveryProps,
  PluginWebFactory,
} from "@moon/plugin-sdk"
import "./note.css"

function NotePreview({ title, text, close }: { title: string; text: string; close(): void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (!dialog.open) dialog.showModal()
    return () => {
      if (dialog.open) dialog.close()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className="note-preview"
      aria-label={title}
      onCancel={close}
    >
      <h4>{title}</h4>
      <ReactMarkdown>{text}</ReactMarkdown>
      <button type="button" onClick={close}>
        关闭
      </button>
    </dialog>
  )
}

const note: PluginWebFactory = (sdk) => {
  function NoteDelivery({
    delivery,
    deliveries = [delivery],
  }: PluginDeliveryProps) {
    const [preview, setPreview] = useState<{ title: string; text: string }>()
    const [saving, setSaving] = useState(false)
    const [feedback, setFeedback] = useState("")
    const save = async (text: string) => {
      setSaving(true)
      setFeedback("")
      try {
        await sdk.call("bookmark", { text })
        setFeedback("已保存到短记录数据目录。")
      } catch (error) {
        setFeedback(error instanceof Error ? error.message : "保存未完成。")
      } finally {
        setSaving(false)
      }
    }
    return (
      <div className="note-deliveries">
        {deliveries.map((record, index) => {
          const { title, text } = JSON.parse(record.payload) as {
            title: string
            text: string
          }
          return (
            <article key={record.originId || index}>
              <h4>{title}</h4>
              <p>{text}</p>
              <button type="button" onClick={() => setPreview({ title, text })}>
                预览
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void save(text)}
              >
                保存
              </button>
            </article>
          )
        })}
        {preview !== undefined &&
          createPortal(
            <NotePreview title={preview.title} text={preview.text} close={() => setPreview(undefined)} />,
            sdk.portalContainer
          )}
        {feedback && <p role="status">{feedback}</p>}
      </div>
    )
  }

  return {
    id: sdk.pluginId,
    apiVersion: 1,
    deliveries: [{ id: "note", version: 1, component: NoteDelivery }],
  }
}

export default note
