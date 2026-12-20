import { exportImages } from "@moon/workbench-shared/plugins/creator-workbench/export.mjs"
import {
  resource,
  hash,
} from "@moon/workbench-shared/plugins/creator-workbench/resources.mjs"
import { createHash } from "node:crypto"
import { child, parent, lineage, type Root } from "@/creator/model"
import {
  checked,
  current,
  fail,
  location,
  parts,
  rule,
  scan,
  textFile,
} from "./files"

type Input = Record<string, unknown>

function directory(path: unknown) {
  if (typeof path !== "string" || path.length > 2048)
    fail(400, "请输入作品或系列的相对目录。")
  parts(path)
  return path
}

function page<T>(entries: T[], { offset = 0, limit = 50 }: Input) {
  if (
    typeof offset !== "number" ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    fail(400, "分页参数无效。")
  const end = offset + limit
  return {
    items: entries.slice(offset, end),
    total: entries.length,
    nextOffset: end < entries.length ? end : null,
  }
}

export async function readCreator(root: Root, input: Input) {
  const { operation, args = {} } = input
  if (!args || typeof args !== "object" || Array.isArray(args))
    fail(400, "args 必须是对象。")
  const params = args as Input
  const catalog = operation === "list_catalog"
  if (
    typeof operation !== "string" ||
    (!catalog &&
      !["read_rules", "read_post", "list_resources"].includes(operation))
  )
    fail(400, "未知的只读操作。")
  if (
    (!catalog || params.rootId !== undefined) &&
    params.rootId !== root.rootId
  )
    fail(409, "创作空间已改变，请重新调用 list_catalog。")
  const path = directory(
    catalog && params.path === undefined ? "" : params.path
  )
  const target = await location(root, path)
  if (catalog) {
    if (target.post) fail(400, "作品请使用 read_post 读取。")
    const tree = await scan(root, path, "catalog")
    const entries = [
      ...tree.folders
        .filter((p) => p && parent(p) === path)
        .map((path) => ({ kind: "folder", path })),
      ...tree.posts
        .filter((p) => parent(p.path) === path)
        .map((p) => ({
          kind: "post",
          path: p.path,
          md: p.md,
          html: p.html,
          imageCount: p.images.length,
          modified: p.modified,
          stale: p.stale,
        })),
    ]
    return {
      rootId: root.rootId,
      rootPath: root.path,
      path,
      ...page(entries, params),
      unavailable: tree.issues.filter((p) => parent(p) === path).slice(0, 100),
    }
  }
  const slice = (text: string, revision: string) => {
    const { offset = 0, limit = 32000 } = params
    if (params.revision !== undefined && params.revision !== revision)
      fail(409, "内容已改变，请从头读取。")
    if (
      typeof offset !== "number" ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > text.length ||
      typeof limit !== "number" ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 64000
    )
      fail(400, "读取范围无效。")
    let end = Math.min(text.length, offset + limit)
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end++
    return {
      offset,
      total: text.length,
      revision,
      nextOffset: end < text.length ? end : null,
      text: text.slice(offset, end),
    }
  }
  if (operation === "read_rules") {
    const rules = []
    for (const dir of lineage(path)) {
      const data = await rule(root, dir)
      if (data.revision) rules.push({ path: child(dir, "AGENTS.md"), ...data })
    }
    const revision = createHash("sha256")
      .update(JSON.stringify(rules.map((x) => [x.path, x.revision])))
      .digest("hex")
    const { text, ...range } = slice(
      rules.map((x) => x.text).join(""),
      revision
    )
    let index = 0
    return {
      path,
      ...range,
      rules: rules.flatMap((x) => {
        const start = index
        index += x.text.length
        const from = Math.max(0, range.offset - start),
          to = Math.min(x.text.length, range.offset + text.length - start)
        return to > from || (!x.text.length && range.offset === 0)
          ? [{ ...x, offset: from, text: x.text.slice(from, to) }]
          : []
      }),
    }
  }
  const tree = await scan(
    root,
    path,
    operation === "list_resources" ? "resources" : "post"
  )
  if (operation === "list_resources")
    return { path, ...page(tree.resources, params), unavailable: tree.issues }
  const post = tree.posts.find((p) => p.path === path)
  if (!post) fail(404, "未找到作品。")
  const body = post.md ? await textFile(root, child(path, "content.md")) : null
  return {
    path,
    content: body ? slice(body.text, body.revision) : null,
    otherImages: post.extra.map((name) => child(path, name)),
    issues: tree.issues,
    html: post.html ? child(path, "index.html") : null,
    images: post.images.map((name) => child(path, name)),
    stale: post.stale,
  }
}

export async function exportCreator(
  root: Root,
  input: Input,
  requestSignal: AbortSignal
) {
  const path = directory(input.path)
  if (input.replace !== undefined && typeof input.replace !== "boolean")
    fail(400, "replace 必须是布尔值。")
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(150000)])
  const target = await location(root, path)
  if (!target.post || !path) fail(404, "请选择包含 index.html 的作品目录。")
  const dir = await checked(root, path)
  await checked(root, child(path, "index.html")).catch((e) => {
    if ((e as NodeJS.ErrnoException).code === "ENOENT")
      fail(404, "作品缺少 index.html。")
    throw e
  })
  const source = await resource(dir, "index.html").catch((e) => {
    if (e.code === "ENOENT") fail(404, "作品缺少 index.html。")
    fail(422, e.message)
  })
  const expected = hash(source.body)
  const { chromium } = await import("playwright-core").catch(() =>
    fail(503, "缺少浏览器导出组件，请更新共享工作台。")
  )
  try {
    const images = await exportImages({
      dir,
      chromium,
      replace: input.replace === true,
      signal,
      async beforePublish() {
        await location(root, path, target.id)
        if (
          (await current())?.rootId !== root.rootId ||
          hash((await resource(dir, "index.html")).body) !== expected
        )
          fail(409, "空间或 HTML 已更改，已取消本批次，请重新读取。")
      },
    })
    const warnings: string[] = []
    for (const image of images) if (image.warning) warnings.push(image.warning)
    return { rootId: root.rootId, path, images, ...(warnings.length > 0 && { warnings }) }
  } catch (error) {
    if (error instanceof Error && "retain" in error) fail(409, error.message)
    if (signal.aborted)
      fail(408, "图片导出取消或超时，请核对 images/ 后再操作。")
    if (error instanceof Error && !("status" in error)) {
      if (error.message.includes("browserType.launch"))
        fail(
          503,
          "本机浏览器启动失败，请检查 Edge、Chrome 或 CREATOR_BROWSER 配置。"
        )
      fail(
        422,
        error.message.slice(0, 1024) +
          (error.message.includes("明确确认替换")
            ? " 确认后传 replace:true。"
            : "")
      )
    }
    throw error
  }
}
