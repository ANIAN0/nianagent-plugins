import { readLocalBody, requireModule, localError } from "@/server/handoff"
import { publication, resolveArtwork } from "@/server/creator/ecosystem"
import {
  pickMediaResources,
  resolveMediaResources,
} from "@/server/ecosystem-media"
import { mediaAssetToResourceRef } from "@moon/workbench-shared/media-ref.mjs"
import { management } from "@/server/skill-management/management.mjs"
import { fail } from "@/server/creator/files"
import type { Asset } from "@/social/types"

async function handle(req: Request) {
  const input = await readLocalBody(req)
  const { op, target } = input
  const signal = req.signal
  switch (op) {
    case "compose":
      return publication(input)
    case "artwork":
      await requireModule("social")
      return resolveArtwork(input.resources, input.projectId)
    case "skills": {
      await requireModule("creator")
      await requireModule("skills")
      const { value } = await management.execute("libraryList", {}, signal)
      return {
        items: [...value.authored, ...value.external].map(
          ({ id, name, slug }: { id: string; name: string; slug: string }) => ({
            id,
            name: name || slug,
          })
        ),
        warning: [value.authoredError, value.externalError]
          .filter(Boolean)
          .join("；"),
      }
    }
    case "pick": {
      if (target !== "creator" && target !== "social") fail(400, "无效目标。")
      await requireModule(target)
      const video = input.kind === "video"
      return (
        await pickMediaResources(
          {
            kind: video ? "video" : "image",
            multiple: !video,
            formats: video ? [] : ["jpeg", "png", "webp"],
          },
          signal
        )
      ).map((item) => item.resolved)
    }
    case "resolve":
      await requireModule("creator")
      if (!Array.isArray(input.resources) || input.resources.length > 256)
        fail(400, "资源列表无效。")
      return resolveMediaResources(input.resources, "attach", {}, signal)
    case "archive": {
      await requireModule("social")
      const { rootId, dir, assets } = input
      if (
        typeof rootId !== "string" ||
        !/^lib_[a-z0-9]+$/.test(rootId) ||
        typeof dir !== "string" ||
        !dir ||
        !Array.isArray(assets) ||
        !assets.length ||
        assets.length > 256
      )
        fail(409, "请先将完整素材下载到已登记的媒体库。")
      const refs = assets.map((a: Asset) => {
        if (!a.filename || /[\\/]/.test(a.filename) || a.state !== "done")
          fail(409, "素材尚未下载完整。")
        const kind = /\.(mp4|mov|m4v|webm)$/i.test(a.filename)
          ? "video"
          : /\.gif$/i.test(a.filename)
            ? "gif"
            : "image"
        return mediaAssetToResourceRef({
          kind,
          libraryId: rootId,
          relPath: dir.replaceAll("\\", "/") + "/" + a.filename,
          sha256: a.sha256 || undefined,
          name: a.filename,
        })
      })
      const rows = await resolveMediaResources(refs, "attach", {}, signal)
      const missing = rows.filter(
        (r) => !r.path || !["available", "moved"].includes(r.status)
      )
      if (missing.length)
        fail(
          409,
          "请核对素材：" +
            missing
              .map((r) => r.ref.snapshot?.title + " (" + r.status + ")")
              .join("、")
        )
      return rows.map((r) => r.ref)
    }
    default:
      fail(400, "无效的资源操作。")
  }
}
export async function POST(req: Request) {
  try {
    return Response.json(await handle(req), {
      headers: { "Cache-Control": "no-store" },
    })
  } catch (e) {
    return localError(e)
  }
}
