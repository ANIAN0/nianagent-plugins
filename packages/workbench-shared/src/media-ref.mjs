import { createResourceRef, validateResourceRef } from "./resource-ref.mjs"

export const MEDIA_PROVIDER_ID = "media-library"
const prefix = "ml1:"

function invalid() {
  throw new TypeError("无效的媒体库资源标识。")
}

function validate(item) {
  if (
    !/^lib_[a-z0-9]+$/.test(item.libraryId) ||
    (!item.fileRef && !item.relPath)
  )
    invalid()
  for (const value of [
    item.libraryId,
    item.fileRef,
    item.relPath,
    item.version,
    item.sha256,
  ]) {
    if (
      value !== undefined &&
      (typeof value !== "string" || !value.trim() || value.includes("\0"))
    )
      invalid()
  }
  if (item.sha256 && !/^[a-f0-9]{64}$/i.test(item.sha256)) invalid()
  if (
    item.relPath &&
    (/^[\\/]|:/.test(item.relPath) ||
      item.relPath.split(/[\\/]/).includes(".."))
  )
    invalid()
  return item
}

export function encodeMediaRefId(item) {
  validate(item)
  const payload = {
    l: item.libraryId,
    ...(item.fileRef ? { f: item.fileRef } : {}),
    ...(item.relPath ? { r: item.relPath } : {}),
    ...(item.sha256 ? { s: item.sha256 } : {}),
    ...(item.version ? { v: item.version } : {}),
  }
  const id = prefix + Buffer.from(JSON.stringify(payload)).toString("base64url")
  if (id.length > 2048) throw new RangeError("媒体库资源标识过长。")
  return id
}

export function decodeMediaRefId(id) {
  if (typeof id !== "string" || id.length > 2048 || !id.startsWith(prefix))
    invalid()
  const encoded = id.slice(prefix.length)
  const bytes = Buffer.from(encoded, "base64url")
  if (bytes.toString("base64url") !== encoded) invalid()
  const raw = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  )
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) invalid()
  return validate({
    libraryId: raw.l,
    fileRef: raw.f,
    relPath: raw.r,
    sha256: raw.s,
    version: raw.v,
  })
}

export function mediaRefInput(ref) {
  validateResourceRef(ref)
  if (
    ref.provider !== MEDIA_PROVIDER_ID ||
    !["image", "gif", "video"].includes(ref.kind)
  )
    invalid()
  return decodeMediaRefId(ref.id)
}

export function mediaAssetToResourceRef(asset) {
  if (!["image", "gif", "video"].includes(asset.kind)) invalid()
  return createResourceRef({
    provider: MEDIA_PROVIDER_ID,
    kind: asset.kind,
    id: encodeMediaRefId(asset),
    revision: asset.sha256 || asset.version,
    snapshot: {
      title: asset.name || asset.relPath || "media",
      mimeType: asset.mime,
    },
  })
}
