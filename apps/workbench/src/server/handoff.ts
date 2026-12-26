import "server-only"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import {
  mkdir,
  readFile,
  readdir,
  writeFile,
  unlink,
  stat,
} from "node:fs/promises"
import {
  isResourceRef,
  type ResourceRef,
} from "@moon/workbench-shared/resource-ref.mjs"
import type { Transfer } from "@/workbench/handoff"
import { workbenchDataRoot } from "./core"
import { enabledModules, workbenchIsUpdating } from "./workbench-modules"

const ttl = 15 * 60 * 1000
const limit = 5 * 1024 * 1024
const key =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
function reject(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status })
}

export async function readLocalBody(request: Request) {
  if (
    request.headers.get("origin") !== "http://" + request.headers.get("host") ||
    request.headers.get("content-type")?.split(";")[0] !== "application/json"
  )
    reject("只接受工作台同源请求。", 403)
  const stream = request.body?.getReader()
  if (!stream) reject("缺少请求内容。")
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { value, done } = await stream.read()
    if (done) break
    size += value.length
    if (size > limit) {
      await stream.cancel().catch(() => {})
      reject("交付数据超过 5 MiB。", 413)
    }
    chunks.push(value)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"))
  } catch {
    reject("无效的 JSON。")
  }
}

export async function requireModule(id: string) {
  if (
    !(await enabledModules()).some((m) => m.id === id) ||
    (await workbenchIsUpdating(id))
  )
    reject("目标工具已停用或正在更新。", 424)
}

function cleanRef(ref: ResourceRef, target: string) {
  if (
    !isResourceRef(ref) ||
    !["image", "video", "gif"].includes(ref.kind) ||
    ref.provider !==
      (target === "social" ? "creator-workbench" : "media-library")
  )
    reject("交付资源类型不匹配。")
  const { version, provider, kind, id, revision, snapshot } = ref
  return {
    version,
    provider,
    kind,
    id,
    revision,
    snapshot: snapshot
      ? { title: snapshot.title, mimeType: snapshot.mimeType }
      : undefined,
  }
}

async function clean(dir: string) {
  const files = await readdir(dir)
  let live = 0
  for (const name of files) {
    if (!key.test(name)) continue
    const file = join(dir, name)
    try {
      if ((await stat(file)).mtimeMs + ttl <= Date.now()) await unlink(file)
      else live++
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
    }
  }
  return live
}

type RequestData = Pick<Transfer, "target" | "action"> &
  (
    | (Transfer & { op: "create"; id?: never })
    | { op: "read" | "confirm"; id: string }
  )
export async function handoff(input: RequestData) {
  const { op, id, target, action } = input ?? {}
  if (
    !["social", "creator", "images"].includes(target) ||
    action !== (target === "social" ? "compose" : "attach")
  )
    reject("交付目标或动作不匹配。")
  await requireModule(target)
  const dir = join(workbenchDataRoot(), "workbench", "handoff", target)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const count = await clean(dir)
  if (input.op === "create") {
    if (count >= 64) reject("待领取内容过多，请稍后重试。", 429)
    const { payload, resources, projectId } = input
    if (
      !payload ||
      typeof payload.title !== "string" ||
      typeof payload.body !== "string" ||
      !Array.isArray(payload.tags) ||
      payload.tags.some((t) => typeof t !== "string") ||
      !Array.isArray(resources) ||
      resources.length > 256 ||
      (target !== "social" && !resources.length) ||
      (projectId !== undefined &&
        (typeof projectId !== "string" || projectId.length > 256))
    )
      reject("交付内容无效或超过 256 个资源。")
    const token = randomUUID()
    const file = join(dir, token)
    const data = {
      id: token,
      target,
      action,
      projectId,
      expiresAt: Date.now() + ttl,
      payload: { title: payload.title, body: payload.body, tags: payload.tags },
      resources: resources.map((ref) => cleanRef(ref, target)),
    }
    const serialized = JSON.stringify(data)
    if (Buffer.byteLength(serialized) > limit)
      reject("交付数据超过 5 MiB。", 413)
    await writeFile(file, serialized, { flag: "wx", mode: 0o600 })
    setTimeout(() => void unlink(file).catch(() => {}), ttl).unref()
    return { id: token, target, action }
  }
  if (
    typeof id !== "string" ||
    !key.test(id) ||
    !["read", "confirm"].includes(op)
  )
    reject("无效的交付请求。")
  const file = join(dir, id)
  try {
    if (op === "confirm") {
      await unlink(file)
      return { confirmed: true }
    }
    const data = JSON.parse(await readFile(file, "utf8"))
    if (
      data.id !== id ||
      data.target !== target ||
      data.action !== action ||
      data.expiresAt <= Date.now()
    )
      reject("交付已失效。", 410)
    return data
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
    if (op === "confirm") return { confirmed: true }
    reject("交付已接收、过期或目标不匹配，请从来源工具重新发送。", 410)
  }
}

export function localError(e: unknown) {
  const status = Number((e as { status?: number })?.status)
  if (status >= 400 && status < 600 && e instanceof Error)
    return Response.json({ error: e.message }, { status })
  return Response.json(
    { error: "无法处理交付，请检查本地服务和素材状态。" },
    { status: 500 }
  )
}
