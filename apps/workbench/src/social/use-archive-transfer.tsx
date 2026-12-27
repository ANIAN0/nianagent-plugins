import { useState } from "react"
import { DropdownMenuItem } from "@/ui/dropdown-menu"
import { archive } from "@/workbench/transfer-actions"
import type { Post } from "./types"

export function useArchiveTransfer() {
  const [transfer, setTransfer] = useState({
    url: "",
    text: "",
    pending: false,
  })
  async function send(post: Post, target: "creator" | "images") {
    setTransfer({ url: "", text: "正在核对素材…", pending: true })
    try {
      const url = await archive(post, target)
      setTransfer({
        url,
        text:
          target === "creator"
            ? "打开创作工作台接收素材"
            : "打开影像工作台接收素材",
        pending: false,
      })
    } catch (e) {
      setTransfer({
        url: "",
        text: e instanceof Error ? e.message : "交付失败",
        pending: false,
      })
    }
  }

  const status = transfer.text && (
    <div role="status" className="break-all px-4 py-2 text-sm">
      {transfer.url ? (
        <a
          href={transfer.url}
          target="_blank"
          rel="noreferrer"
          className="underline"
        >
          {transfer.text}
        </a>
      ) : (
        transfer.text
      )}
    </div>
  )

  function menuItems(post: Post) {
    return (
      <>
        <DropdownMenuItem
          disabled={transfer.pending}
          onClick={() => void send(post, "creator")}
        >
          发送到创作工作台
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={transfer.pending}
          onClick={() => void send(post, "images")}
        >
          发送到影像工作台
        </DropdownMenuItem>
      </>
    )
  }

  return { status, menuItems }
}
