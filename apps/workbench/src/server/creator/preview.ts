import { randomBytes } from "node:crypto"
import { extname } from "node:path"
import { readFile, stat } from "node:fs/promises"
import { child, type Root } from "@/creator/model"
import { checked, fail } from "./files"
import {
  creatorPreviewId,
  previewHostHeader,
  previewPathHeader,
} from "@/server/preview-routing"
import { workbenchPort } from "@/server/workbench-port"

import {
  resource,
  mime as types,
} from "@moon/workbench-shared/plugins/creator-workbench/resources.mjs"
type Session = { rootId: string; path: string; expires: number }
const sessions = new Map<string, Session>()
const mime: Record<string, string> = types
export function renew(root: Root, path: string, id: string) {
  const session = sessions.get(id)
  if (
    !session ||
    session.rootId !== root.rootId ||
    session.path !== path ||
    session.expires < Date.now()
  )
    fail(404, "预览已失效。")
  session.expires = Date.now() + 1800000
  return { ok: true }
}
export async function preview(root: Root, path: string) {
  await checked(root, child(path, "index.html"))
  for (const [id, s] of sessions)
    if (s.expires < Date.now()) sessions.delete(id)
  while (sessions.size >= 64) sessions.delete(sessions.keys().next().value!)
  const id = randomBytes(16).toString("hex")
  sessions.set(id, { rootId: root.rootId, path, expires: Date.now() + 1800000 })
  return {
    id,
    url:
      "http://creator-" + id + ".localhost:" + workbenchPort() + "/index.html",
  }
}

export async function content(request: Request, root: Root) {
  const port = workbenchPort()
  const sid = creatorPreviewId(request.headers.get(previewHostHeader), port)
  const session = sid && sessions.get(sid)
  const path = request.headers.get(previewPathHeader)
  if (
    !sid ||
    !session ||
    session.expires < Date.now() ||
    session.rootId !== root.rootId ||
    !path?.startsWith("/")
  )
    fail(404, "预览已过期，请重新打开。")
  const file = decodeURIComponent(path.slice(1))
  const dir = await checked(root, session.path)
  await checked(root, child(session.path, file))
  const { type, body } = await resource(dir, file).catch(() =>
    fail(403, "资源不可用或超过 64 MiB。")
  )
  return response(body, type, {
    "content-security-policy": [
      "sandbox",
      "default-src 'none'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "font-src 'self' data:",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors http://127.0.0.1:" + port + " http://localhost:" + port,
    ].join("; "),
    "access-control-allow-origin": "null",
  })
}
export async function binary(
  file: string,
  type = mime[extname(file).toLowerCase()],
  extra: Record<string, string> = {}
) {
  const info = await stat(file)
  if (!info.isFile() || !type) fail(404, "文件不可用。")
  if (info.size > 64 * 1024 * 1024) fail(413, "文件超过 64 MiB，请在本机打开。")
  return response(await readFile(file), type, extra)
}
function response(body: Buffer, type: string, extra: Record<string, string>) {
  return new Response(new Uint8Array(body), {
    headers: {
      "content-type": type,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      ...extra,
    },
  })
}
