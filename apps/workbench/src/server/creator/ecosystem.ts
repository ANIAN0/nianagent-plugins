import {
  createResourceRef,
  isResourceRef,
  type ResourceRef,
} from "@moon/workbench-shared/resource-ref.mjs"
import { current, scan, checked, textFile, fail } from "./files"
import { child, leaf } from "@/creator/model"
import { requireModule } from "../handoff"

function parsePostMarkdown(raw: string, fallbackTitle: string) {
  const lines = raw.replace(/\r\n/g, "\n").split("\n")
  let title = fallbackTitle
  const bodyLines: string[] = []
  const tags = new Set<string>()
  let extractedTitle = false

  for (const line of lines) {
    const trimmed = line.trim()
    if (!extractedTitle && /^#\s+(.+)$/.test(trimmed)) {
      title = trimmed.replace(/^#\s+/, "").trim()
      extractedTitle = true
      continue
    }
    const matches = line.match(/(?:^|\s)#([^\s#]+)/g)
    if (matches) {
      for (const hit of matches) {
        const tag = hit.trim().replace(/^#/, "")
        if (tag) tags.add(tag)
      }
    }
    bodyLines.push(line)
  }

  return {
    title: title || fallbackTitle,
    body: bodyLines.join("\n"),
    tags: [...tags],
  }
}

async function loadPost(
  rootId: string,
  path: string,
  revision: string,
  images: string[]
) {
  await requireModule("creator")
  const root = await current()
  if (!root || root.rootId !== rootId) fail(409, "创作目录已切换。")
  if (
    !path ||
    typeof path !== "string" ||
    !Array.isArray(images) ||
    images.some((name) => typeof name !== "string")
  )
    fail(400, "无效的作品。")
  await checked(root, path)
  const post = (await scan(root, path, "post")).posts.find(
    (p) => p.path === path
  )
  if (!post) fail(404, "作品已移走。")
  const missing = images.filter((name) => !post.images.includes(name))
  if (missing.length) fail(409, "无法交付以下图片：" + missing.join("、"))
  if (post.stale || post.revision !== revision)
    fail(409, "文稿或导出图片已变化，请刷新并重新导出。")
  return { root, post }
}

export async function publication(input: {
  rootId: string
  path: string
  revision: string
  images: string[]
  projectId?: string
}) {
  const { root, post } = await loadPost(
    input.rootId,
    input.path,
    input.revision,
    input.images
  )
  if (root.projectId !== input.projectId) fail(409, "项目关联已变更。")
  const raw = post.md
    ? (await textFile(root, child(post.path, "content.md"))).text
    : ""
  const payload = parsePostMarkdown(raw, leaf(post.path))
  if (!raw.trim() && !input.images.length) fail(409, "作品没有正文或导出图片。")
  const resources = input.images.map((name) =>
    createResourceRef({
      provider: "creator-workbench",
      kind: "image",
      id: JSON.stringify([root.rootId, post.path, name]),
      revision: post.revision,
      snapshot: { title: leaf(name) },
    })
  )
  await loadPost(root.rootId, post.path, post.revision, input.images)
  return {
    target: "social",
    action: "compose",
    payload,
    resources,
    projectId: root.projectId,
  }
}

export async function resolveArtwork(refs: ResourceRef[], projectId?: string) {
  if (!Array.isArray(refs) || refs.length > 256) fail(400, "图片数量无效。")
  if (!refs.length) return []
  const parts = refs.map((ref) => {
    if (
      !isResourceRef(ref) ||
      ref.provider !== "creator-workbench" ||
      ref.kind !== "image" ||
      !ref.revision
    )
      fail(400, "无效的作品引用。")
    let parts: unknown
    try {
      parts = JSON.parse(ref.id)
    } catch {
      fail(400, "作品标识无效。")
    }
    if (
      !Array.isArray(parts) ||
      parts.length !== 3 ||
      parts.some((p) => typeof p !== "string")
    )
      fail(400, "作品标识无效。")
    return parts as [string, string, string]
  })
  const [rootId, path] = parts[0]
  if (
    parts.some(
      ([r, p], i) =>
        r !== rootId || p !== path || refs[i].revision !== refs[0].revision
    )
  )
    fail(409, "请分开导入不同作品。")
  const { root } = await loadPost(
    rootId,
    path,
    refs[0].revision!,
    parts.map((row) => row[2])
  )
  if (root.projectId !== projectId) fail(409, "作品项目已切换。")
  return Promise.all(
    parts.map(async ([, , name]) => ({
      path: await checked(root, child(path, name)),
    }))
  )
}
