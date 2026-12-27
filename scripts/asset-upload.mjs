#!/usr/bin/env node
/**
 * 极简零依赖 S3 / Cloudflare R2 流式上传 CLI（AWS Signature V4）。
 * 凭据严格来自环境变量（建议通过 keydex 注入），绝不落盘。
 *
 * Usage:
 *   node scripts/asset-upload.mjs <file> [--prefix <dir> | --key <objectKey>] [--public-base-url <url> | --private] [--url-only]
 */

import { createHash, createHmac } from "node:crypto"
import { open } from "node:fs/promises"
import { parseArgs } from "node:util"
import { basename, extname, resolve } from "node:path"

const MIME_MAP = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".pdf": "application/pdf",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
}

function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex")
}

// Both passes use explicit offsets on the same handle. Never read beyond
// the size signed for the PUT, even if a writer appends to the file.
async function* fileChunks(file, size) {
  let offset = 0
  while (offset < size) {
    const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, size - offset))
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
    if (!bytesRead) throw new Error("文件在读取过程中被截断。")
    offset += bytesRead
    yield buffer.subarray(0, bytesRead)
  }
}

async function hashFileSha256(file, size) {
  const hash = createHash("sha256")
  for await (const chunk of fileChunks(file, size)) hash.update(chunk)
  return hash.digest("hex")
}

function hmac(key, data) {
  return createHmac("sha256", key).update(data).digest()
}

function encodeRfc3986Path(objectKey) {
  return objectKey
    .split("/")
    .map((segment) =>
      encodeURIComponent(segment).replace(
        /[!'()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
      )
    )
    .join("/")
}

function sanitizeFileName(name) {
  return (
    name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "file"
  )
}

function options() {
  const { values, positionals, tokens } = parseArgs({
    allowPositionals: true,
    tokens: true,
    options: {
      help: { type: "boolean", short: "h" },
      private: { type: "boolean" },
      "url-only": { type: "boolean" },
      prefix: { type: "string" },
      key: { type: "string" },
      "public-base-url": { type: "string" },
    },
  })
  if (values.help) {
    console.log(
      "Usage: node scripts/asset-upload.mjs <file> [--prefix <dir> | --key <objectKey>] [--public-base-url <url> | --private] [--url-only]"
    )
    process.exit(0)
  }
  const used = new Set()
  for (const token of tokens) {
    if (token.kind !== "option") continue
    if (used.has(token.name)) throw new Error("选项重复：" + token.rawName)
    used.add(token.name)
    if (
      typeof token.value === "string" &&
      (!token.value.trim() || token.value.startsWith("-"))
    )
      throw new Error("选项值无效：" + token.rawName)
  }
  if (positionals.length !== 1 || !positionals[0].trim())
    throw new Error("请指定且仅指定一个文件。")
  if (values.key && values.prefix)
    throw new Error("--key 与 --prefix 不能同时使用。")
  if (values.private && values["public-base-url"])
    throw new Error("私有上传不能指定公开域名。")
  return { ...values, file: positionals[0] }
}

function baseUrl(raw, endpoint = false) {
  const url = URL.parse(raw)
  const local =
    url && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  if (
    !url ||
    !/^https?:\/\/[^/?#@]+(?:\/[^?#]*)?$/i.test(raw) ||
    /[\\\s\x00-\x1f\x7f]/.test(raw) ||
    /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(raw) ||
    (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
    (endpoint && url.pathname !== "/")
  )
    throw new Error(
      endpoint
        ? "S3_ENDPOINT 必须为安全的服务根地址。"
        : "公开地址无效，请检查协议、域名和路径。"
    )
  return url
}

function validateKey(key) {
  if (
    !key.isWellFormed() ||
    Buffer.byteLength(key) > 1024 ||
    /[\\\x00-\x1f\x7f-\x9f]/.test(key) ||
    key.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new Error("对象键或前缀无效，请检查路径段、字符和长度。")
}

function requireEnv(name) {
  const val = process.env[name]?.trim()
  if (!val) throw new Error(`缺少必填环境变量：${name}`)
  return val
}

function signPut(
  targetUrl,
  {
    size,
    contentType,
    payloadHash,
    amzDate,
    dateStamp,
    region,
    accessKeyId,
    secretAccessKey,
  }
) {
  const canonicalUri = targetUrl.pathname
  const host = targetUrl.host

  const canonicalHeaders =
    `content-length:${size}\n` +
    `content-type:${contentType}\n` +
    `host:${host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`
  const signedHeaders =
    "content-length;content-type;host;x-amz-content-sha256;x-amz-date"

  const canonicalRequest = [
    "PUT",
    canonicalUri,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n")

  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n")

  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp)
  const kRegion = hmac(kDate, region)
  const kService = hmac(kRegion, "s3")
  const kSigning = hmac(kService, "aws4_request")
  const signature = createHmac("sha256", kSigning)
    .update(stringToSign)
    .digest("hex")

  return (
    `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`
  )
}

async function main() {
  const opts = options()
  const endpoint = baseUrl(requireEnv("S3_ENDPOINT"), true)
  const region = process.env.S3_REGION?.trim() || "auto"
  if (!/^[a-z0-9-]+$/.test(region)) throw new Error("S3_REGION 无效。")
  const scope = opts.private ? "S3_PRIVATE_" : "S3_"
  const bucket = requireEnv(scope + "BUCKET")
  const accessKeyId = requireEnv(scope + "ACCESS_KEY_ID")
  const secretAccessKey = requireEnv(scope + "SECRET_ACCESS_KEY")
  if (
    !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) ||
    bucket.includes("..") ||
    /^\d+(\.\d+){3}$/.test(bucket)
  )
    throw new Error("存储桶名称无效。")
  const other = opts.private ? "S3_" : "S3_PRIVATE_"
  if (
    bucket === process.env[other + "BUCKET"]?.trim() ||
    accessKeyId === process.env[other + "ACCESS_KEY_ID"]?.trim()
  )
    throw new Error("公开和私有上传必须使用不同的桶及访问密钥。")
  const publicBase = opts.private
    ? null
    : baseUrl(opts["public-base-url"] ?? requireEnv("S3_PUBLIC_BASE_URL"))
  if (publicBase?.origin === endpoint.origin)
    throw new Error("公开地址不能与 S3 API 同源。")

  const absFile = resolve(opts.file)
  const prefix = opts.prefix ?? process.env[scope + "PREFIX"] ?? "uploads"
  const name = sanitizeFileName(basename(absFile))
  // Validate the complete key before opening the file. Date and digest have fixed widths.
  const makeKey = (date, hash) =>
    opts.key ??
    `${prefix}/${date.slice(0, 4)}/${date.slice(4, 6)}/${hash.slice(0, 12)}-${name}`
  validateKey(makeKey("000000", "000000000000"))
  const file = await open(absFile, "r")
  try {
    const info = await file.stat()
    if (!info.isFile()) throw new Error("目标必须是普通文件。")
    const payloadHash = await hashFileSha256(file, info.size)
    const current = await file.stat()
    if (
      current.size !== info.size ||
      current.mtimeMs !== info.mtimeMs ||
      current.ctimeMs !== info.ctimeMs
    )
      throw new Error("文件在计算摘要期间发生变化，已停止上传。")
    const ext = extname(absFile).toLowerCase()
    const contentType = MIME_MAP[ext] || "application/octet-stream"

    const now = new Date()
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "")
    const dateStamp = amzDate.slice(0, 8)
    const objectKey = makeKey(dateStamp, payloadHash)
    const encoded = encodeRfc3986Path(objectKey)
    const targetUrl = new URL("/" + bucket + "/" + encoded, endpoint)
    const authorization = signPut(targetUrl, {
      size: info.size,
      contentType,
      payloadHash,
      amzDate,
      dateStamp,
      region,
      accessKeyId,
      secretAccessKey,
    })
    const body = fileChunks(file, info.size)
    try {
      const signal = AbortSignal.timeout(15 * 60 * 1000)
      const response = await fetch(targetUrl, {
        method: "PUT",
        headers: {
          "content-length": String(info.size),
          "content-type": contentType,
          "x-amz-content-sha256": payloadHash,
          "x-amz-date": amzDate,
          authorization,
        },
        body,
        duplex: "half",
        redirect: "error",
        signal,
      }).catch(() => {
        throw new Error(
          signal.aborted
            ? "上传超时，请核对对象状态。"
            : "上传请求失败，请检查网络与服务地址。"
        )
      })
      await response.body?.cancel().catch(() => {})
      if (!response.ok) throw new Error("上传失败，HTTP " + response.status)
    } finally {
      await body.return()
    }
    const publicUrl = publicBase
      ? publicBase.href.replace(/\/+$/, "") + "/" + encoded
      : null
    const uri = "s3://" + bucket + "/" + encoded

    if (opts["url-only"]) {
      console.log(publicUrl || uri)
      return
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          visibility: opts.private ? "private" : "public",
          url: publicUrl,
          uri,
          bucket,
          key: objectKey,
          size: info.size,
          contentType,
          sha256: payloadHash,
        },
        null,
        2
      )
    )
  } finally {
    await file.close()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
