"use client"
import { useEffect, useState } from "react"
import { Button } from "@/ui/button"
import { localRequest, sendTransfer, pendingId, type Transfer } from "./handoff"
import type { Post } from "@/social/types"
import type { ResourceRef } from "@moon/workbench-shared/resource-ref.mjs"

export function useIncoming() {
  const [id, set] = useState("")
  useEffect(() => {
    function read() {
      set(pendingId())
    }
    read()
    window.addEventListener("handoff-confirmed", read)
    return () => window.removeEventListener("handoff-confirmed", read)
  }, [])
  return id
}

export async function archive(post: Post, target: "creator" | "images") {
  const assets = post.assets ?? []
  if (!assets.length || assets.length !== post.assetsTotal)
    throw new Error("请先下载完整素材。")
  const resources = await localRequest<ResourceRef[]>("resources", {
    op: "archive",
    rootId: post.rootId,
    dir: post.archiveRelDir,
    assets: assets.map(({ state, filename, sha256 }) => ({
      state,
      filename,
      sha256,
    })),
  })
  if (
    target === "images" &&
    (resources.some((r) => r.kind === "gif") ||
      new Set(resources.map((r) => r.kind)).size !== 1)
  )
    throw new Error("影像工作台仅支持同一批图片或视频，请从媒体库分开选择。")
  return sendTransfer({
    target,
    action: "attach",
    payload: { title: post.title || "", body: "", tags: [] },
    resources,
  })
}

export function SendPublication({ input }: { input: object }) {
  const [url, setUrl] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        type="button"
        variant="outline"
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          setError("")
          setUrl("")
          try {
            const data = await localRequest<Transfer>("resources", {
              ...input,
              op: "compose",
            })
            setUrl(await sendTransfer(data))
          } catch (e) {
            setError(e instanceof Error ? e.message : "交付失败")
          } finally {
            setBusy(false)
          }
        }}
      >
        {busy ? "正在准备…" : "发送到社媒"}
      </Button>
      {url && (
        <a
          className="self-center text-sm underline"
          href={url}
          target="_blank"
          rel="noreferrer"
        >
          打开发布草稿
        </a>
      )}
      {error && (
        <span className="text-destructive break-all" role="alert">
          {error}
        </span>
      )}
    </div>
  )
}
