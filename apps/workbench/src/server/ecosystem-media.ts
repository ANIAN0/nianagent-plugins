import "server-only"
import {
  isResourceUsableStatus,
  validateResourcePurpose,
  validateResourceResolveResult,
  type ResourceRef,
  type ResourceResolvePurpose,
  type ResourceResolveResult,
} from "@moon/workbench-shared/resource-ref.mjs"
import {
  mediaAssetToResourceRef,
  mediaRefInput,
} from "@moon/workbench-shared/media-ref.mjs"
import {
  MediaCliError,
  mediaBatch,
  runMediaCli,
} from "@moon/workbench-shared/media-cli.mjs"
import { resolveApplication, type NativeApplication } from "./applications"

export type MediaCliAsset = {
  libraryId: string
  relPath: string
  fileRef?: string
  version?: string
  mediaId?: string
  sha256?: string
  size?: number
  path: string
  status: string
  mime: string
  name: string
  kind: string
  width?: number
  height?: number
  candidates?: string[]
  error?: { message: string }
}

// Pin a probed executable per request. Paths come from server settings only.
export async function discoverMediaProvider(
  executable?: string,
  legacyFallback?: string
) {
  const app = await resolveApplication("media-library", { executable })
  return !app && legacyFallback
    ? resolveApplication("media-library", { executable: legacyFallback })
    : app
}

type PickOptions = {
  kind?: "image" | "gif" | "video"
  multiple?: boolean
  formats?: string[]
  libraryId?: string
}

export async function pickMediaAssets(
  app: NativeApplication,
  { kind = "image", multiple = true, formats = [], libraryId }: PickOptions,
  signal?: AbortSignal
): Promise<MediaCliAsset[]> {
  if (
    !["image", "gif", "video"].includes(kind) ||
    (libraryId && !/^lib_[a-z0-9]+$/.test(libraryId)) ||
    (formats.length && kind !== "image") ||
    formats.some((f) => !["jpeg", "png", "webp", "bmp"].includes(f))
  )
    throw new MediaCliError("无效的媒体选择条件。", 400)
  const data = await runMediaCli(
    app,
    [
      "pick",
      ...(multiple ? ["--multiple"] : []),
      "--type",
      kind,
      ...(formats.length && app.capabilities.includes("pickFilters")
        ? ["--formats=" + formats.join(",")]
        : []),
      ...(libraryId ? ["--library", libraryId] : []),
    ],
    undefined,
    signal
  )
  if (
    !Array.isArray(data.items) ||
    (!multiple && data.items.length > 1) ||
    (data.cancelled && data.items.length)
  )
    throw new MediaCliError("媒体库选择响应无效。")
  for (const item of data.items) {
    if (
      !item ||
      !isResourceUsableStatus(item.status) ||
      item.kind !== kind ||
      !item.path ||
      !item.fileRef ||
      !item.sha256
    )
      throw new MediaCliError("所选媒体不可用或类型不匹配。", 409)
    if (formats.length && !formats.some((f) => item.mime === "image/" + f))
      throw new MediaCliError("所选图片不符合格式限制。", 400)
  }
  return data.items
}

function result(
  ref: ResourceRef,
  purpose: ResourceResolvePurpose,
  asset: MediaCliAsset
): ResourceResolveResult {
  const input = mediaRefInput(ref)
  const status = asset.status as ResourceResolveResult["status"]
  validateResourceResolveResult({ ref, purpose, status })
  if (!isResourceUsableStatus(status)) {
    return {
      ref,
      purpose,
      status,
      candidates: asset.candidates,
      message: asset.error?.message,
    }
  }
  if (
    asset.libraryId !== input.libraryId ||
    !asset.path ||
    asset.kind !== ref.kind
  )
    throw new MediaCliError("媒体库返回了不匹配的素材。")
  if (
    (input.sha256 && asset.sha256 !== input.sha256) ||
    (ref.revision &&
      ref.revision !== asset.sha256 &&
      ref.revision !== asset.version)
  )
    return { ref, purpose, status: "modified", message: "原始素材已变更。" }
  return {
    status,
    purpose,
    ref: purpose === "preview" ? ref : mediaAssetToResourceRef(asset),
    path: asset.path,
    mimeType: asset.mime,
    size: asset.size,
    width: asset.width,
    height: asset.height,
    sha256: asset.sha256,
    meta: {
      libraryId: asset.libraryId,
      relPath: asset.relPath,
      fileRef: asset.fileRef,
      version: asset.version,
      mediaId: asset.mediaId,
      name: asset.name,
      kind: asset.kind,
    },
  }
}

export async function pickMediaResources(
  options: PickOptions,
  signal?: AbortSignal
) {
  signal?.throwIfAborted()
  const app = await discoverMediaProvider()
  if (!app) throw new MediaCliError("未发现可用的本地媒体库程序。", 424)
  const assets = await pickMediaAssets(app, options, signal)
  return assets.map((asset) => {
    const ref = mediaAssetToResourceRef(asset)
    return { ref, resolved: result(ref, "read", asset) }
  })
}

export async function resolveMediaResources(
  refs: ResourceRef[],
  purpose: ResourceResolvePurpose,
  options: { maxEdge?: number } = {},
  signal?: AbortSignal
): Promise<ResourceResolveResult[]> {
  validateResourcePurpose(purpose)
  signal?.throwIfAborted()
  const inputs = refs.map(mediaRefInput)
  if (!refs.length) return []
  const app = await discoverMediaProvider()
  signal?.throwIfAborted()
  if (!app) return refs.map((ref) => ({ ref, purpose, status: "offline" }))
  const rows = await mediaBatch(
    app,
    purpose === "preview" ? "thumbnail" : "resolve",
    inputs,
    { maxEdge: options.maxEdge, signal }
  )
  return refs.map((ref, i) => result(ref, purpose, rows[i]))
}
