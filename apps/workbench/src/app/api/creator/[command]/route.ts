import { stat } from "node:fs/promises"
import { openSystemPath } from "@/server/open-system-path"
import { binary, content, preview, renew } from "@/server/creator/preview"
import {
  bindProject,
  catalogTree,
  invalidate,
  location,
  change,
  checked,
  code,
  current,
  fail,
  image,
  rule,
  save,
  select,
  textFile,
} from "@/server/creator/files"
import { leaf } from "@/creator/model"
import { listCreatorProjects } from "@/server/creator/projects"
import { events } from "@/server/creator/events"
import { exportCreator, readCreator } from "@/server/creator/tools"

export const runtime = "nodejs"
type Context = { params: Promise<{ command: string }> }
const json = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { "x-creator-api": "1", "cache-control": "no-store" },
  })
function field(obj: Record<string, unknown>, key: string) {
  const value = obj[key]
  if (typeof value !== "string") fail(400, "缺少参数 " + key)
  return value
}

async function handle(request: Request, context: Context) {
  const { command } = await context.params
  const action = request.method + " " + command
  if (action === "GET capabilities") return json({ api: 1 })
  if (action === "GET root") return json(await current())
  if (action === "GET projects")
    return json(await listCreatorProjects(request.signal))
  const input =
    request.method === "GET"
      ? Object.fromEntries(new URL(request.url).searchParams)
      : request.headers.get("content-type")?.split(";")[0] ===
          "application/json"
        ? await request.json()
        : null
  if (!input || typeof input !== "object") fail(400, "需要 JSON 参数。")
  if (action === "POST root") {
    if (input.previous !== ((await current())?.rootId ?? ""))
      fail(409, "空间已被其他窗口更改，请刷新。")
    return json(await select(field(input, "path")))
  }
  if (action === "PUT project") {
    if (!field(input, "rootId").trim()) fail(400, "需要创作空间 ID。")
    for (const key of ["projectId", "expectedProjectId"]) {
      if (input[key] !== null && !field(input, key).trim())
        fail(400, "无效参数 " + key)
    }
  }
  const root = await current()
  if (!root) fail(404, "请先选择创作目录。")
  if (action === "GET content") return content(request, root)
  if (action === "POST read") return json(await readCreator(root, input))
  if (root.rootId !== input.rootId)
    fail(409, "当前创作空间已切换，请重新加载。")
  if (action === "PUT project")
    return json(
      await bindProject(
        root,
        input.projectId,
        input.expectedProjectId,
        request.signal
      )
    )
  if (action === "POST export")
    return json(await exportCreator(root, input, request.signal))
  if (action === "GET tree") return json(await catalogTree(root))
  if (action === "GET events") return events(root, request.signal)
  const path = field(input, "path")
  switch (action) {
    case "POST validate": {
      const item = await location(root, path, field(input, "id"))
      if (item.post !== input.post) fail(409, "目标类型已变化，请重新选择。")
      return json({ ok: true })
    }
    case "GET rules":
      return json(await rule(root, path))
    case "PUT rules":
      return json(
        await save(
          root,
          path,
          field(input, "text"),
          field(input, "revision"),
          field(input, "id")
        )
      )
    case "POST folders":
      return json(
        await change(
          root,
          field(input, "action"),
          path,
          field(input, "target"),
          field(input, "id"),
          field(input, "parentId"),
          input.post === true
        )
      )
    case "POST renew":
      return json(renew(root, path, field(input, "id")))
    case "POST preview":
      return json(await preview(root, path))
    case "GET file":
      if (leaf(path) === "content.md") return json(await textFile(root, path))
      if (image.test(path)) return binary(await checked(root, path))
      fail(403, "不支持的文件类型。")
    case "POST open": {
      const dir = await checked(root, path)
      if (!(await stat(dir)).isDirectory()) fail(400, "仅能打开目录。")
      await openSystemPath(dir)
      return json({ ok: true })
    }
    default:
      fail(404, "未知操作。")
  }
}

// Keep compare-and-write operations serialized across tabs in this local server.
let writes: Promise<void> = Promise.resolve()
async function route(request: Request, context: Context) {
  try {
    const { command } = await context.params
    if (
      request.method === "GET" ||
      !["folders", "rules", "root", "project"].includes(command)
    ) {
      try {
        return await handle(request, context)
      } finally {
        if (command === "export") invalidate()
      }
    }
    const task = writes.then(() => handle(request, context)).finally(invalidate)
    writes = task.then(
      () => {},
      () => {}
    )
    return await task
  } catch (error) {
    const status = (error as { status?: number }).status
    if (status && error instanceof Error)
      return json({ error: error.message }, status)
    switch (code(error)) {
      case "ENOENT":
      case "ENOTDIR":
        return json({ error: "目录或文件已移走，请刷新或重新选择。" }, 404)
      case "EACCES":
      case "EPERM":
        return json({ error: "没有权限访问此路径，或文件正被占用。" }, 403)
      case "EEXIST":
      case "ENOTEMPTY":
        return json({ error: "名称已存在。" }, 409)
      case "ERR_ENCODING_INVALID_ENCODED_DATA":
        return json({ error: "请使用 UTF-8 编码。" }, 400)
    }
    if (error instanceof SyntaxError || error instanceof URIError)
      return json({ error: "参数格式错误。" }, 400)
    return json({ error: "无法完成文件操作，请检查目录后重试。" }, 500)
  }
}
export { route as GET, route as POST, route as PUT }
