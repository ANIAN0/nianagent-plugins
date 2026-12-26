import { createHash, randomUUID } from "node:crypto"
import {
  lstat,
  mkdir,
  rmdir,
  readFile,
  readdir,
  realpath,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises"
import {
  basename,
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
} from "node:path"
import { replaceJson } from "@moon/workbench-shared/atomic-file.mjs"
import { legacyProjectId, listCreatorProjects } from "./projects"
import { businessSettings } from "@/server/workbench-modules"
import {
  identity,
  manifest,
  validBatch,
  hash,
} from "@moon/workbench-shared/plugins/creator-workbench/resources.mjs"
import {
  lineage,
  type Post,
  child,
  parent,
  leaf,
  reserved,
  within,
  type Root,
  type Tree,
} from "@/creator/model"

export function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status })
}
export const code = (e: unknown) => (e as NodeJS.ErrnoException)?.code
const missing = (e: unknown) => {
  if (code(e) !== "ENOENT") throw e
  return undefined
}
export const image = /\.(png|jpe?g|webp|gif|avif)$/i
const natural = new Intl.Collator("zh-CN", { numeric: true })
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex")

function segment(name: string) {
  if (
    !name ||
    name.startsWith(".") ||
    /[\\/:*?"<>|]|[. ]$/.test(name) ||
    Array.from(name).some((c) => c.charCodeAt(0) < 32) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)
  )
    fail(400, "目录或文件名无效。")
}
export function parts(path: string) {
  const names = path ? path.split("/") : []
  names.forEach(segment)
  return names
}

async function settings() {
  const { directory } = await businessSettings("creator-workbench")
  return join(directory, "creator-root.json")
}
type Spaces = { version: 1; currentRootId: string; roots: Root[] }

async function spaces(): Promise<Spaces> {
  const raw = await readFile(await settings(), "utf8").catch(missing)
  if (raw === undefined) return { version: 1, currentRootId: "", roots: [] }
  const data = JSON.parse(raw)
  if (
    data?.version === 1 &&
    Array.isArray(data.roots) &&
    data.roots.some((root: Root) => root.rootId === data.currentRootId)
  )
    return data
  if (data?.version !== undefined || !data?.rootId || !data.path)
    fail(500, "创作空间配置无效，请核对 creator-root.json。")
  const { workspaceId, ...root } = data
  if (!root.projectId && workspaceId)
    root.projectId = await legacyProjectId(workspaceId)
  return { version: 1, currentRootId: root.rootId, roots: [root] }
}

export async function current(): Promise<Root | null> {
  const { currentRootId, roots } = await spaces()
  return roots.find((root) => root.rootId === currentRootId) ?? null
}

export async function bindProject(
  root: Root,
  projectId: string | null,
  expectedProjectId: string | null,
  signal: AbortSignal
) {
  const state = await spaces()
  const target = state.roots.find((item) => item.rootId === state.currentRootId)
  if (
    !target ||
    target.rootId !== root.rootId ||
    (target.projectId ?? null) !== expectedProjectId
  )
    fail(409, "创作空间或关联项目已更改，请刷新后重试。")
  await checked(target, "")
  if (projectId === null) delete target.projectId
  else {
    const projects = await listCreatorProjects(signal)
    if (!projects.available) fail(503, projects.error || "项目名录读取失败。")
    if (!projects.items.some((p) => p.projectId === projectId && p.available))
      fail(422, "项目不存在或已不可用，请重新选择。")
    target.projectId = projectId
  }
  await replaceJson(await settings(), state)
  return target
}

export async function select(path: string) {
  if (
    !isAbsolute(path) ||
    /^[/\\]{2}/.test(path) ||
    resolve(path) === parse(resolve(path)).root
  )
    fail(400, "请选择本地磁盘上的具体文件夹。")
  const normalized = resolve(path)
  const base = parse(normalized).root
  let dir = base
  for (const name of relative(base, normalized).split(/[/\\]/)) {
    dir = join(dir, name)
    const stat = await lstat(dir)
    if (!stat.isDirectory() || stat.isSymbolicLink())
      fail(403, "请选择真实目录，不支持符号链接或目录联接。")
  }
  const canonical = await realpath(dir)
  const id = await identity(canonical)
  const state = await spaces()
  let root = state.roots.find(
    (item) => item.path === canonical && item.identity === id
  )
  if (!root) {
    root = {
      rootId: randomUUID(),
      path: canonical,
      name: basename(canonical),
      identity: id,
    }
    state.roots.push(root)
  }
  state.currentRootId = root.rootId
  await replaceJson(await settings(), state)
  return root
}

// Validate every existing component before reading or using its parent for writes.
export async function checked(root: Root, path: string) {
  let file = root.path
  if (
    (await realpath(file)) !== file ||
    (await lstat(file)).isSymbolicLink() ||
    (root.identity && (await identity(file)) !== root.identity)
  )
    fail(403, "创作目录已变化，请重新选择。")
  for (const name of parts(path)) {
    file = join(file, name)
    const stat = await lstat(file)
    if (
      stat.isSymbolicLink() ||
      (!stat.isFile() && !stat.isDirectory()) ||
      (stat.isFile() && stat.nlink > 1) ||
      (await realpath(file)) !== file
    )
      fail(403, "不允许访问链接或非普通文件。")
  }
  return file
}

export async function location(root: Root, path: string, expected?: string) {
  let id = "",
    post = false
  for (const current of lineage(path)) {
    if (post || reserved.test(leaf(current)))
      fail(409, "目标层级已变化，请刷新目录。")
    const dir = await checked(root, current)
    if (!(await lstat(dir)).isDirectory()) fail(400, "请选择目录。")
    id = await identity(dir)
    if (current) {
      const entries = await readdir(dir, { withFileTypes: true })
      post = entries.some(
        (x) => x.isFile() && ["index.html", "content.md"].includes(x.name)
      )
      if (
        !post &&
        entries.some((x) => x.isDirectory() && x.name === "images")
      ) {
        const images = await checked(root, child(current, "images"))
        post = (await readdir(images, { withFileTypes: true })).some(
          (x) => x.isFile() && !x.name.startsWith(".") && image.test(x.name)
        )
      }
    }
  }
  if (expected !== undefined && expected !== id)
    fail(409, "目标目录已被替换，请重新选择。")
  return { id, post }
}

async function inspect(
  root: Root,
  path: string,
  dir: string,
  files: string[],
  dirs: string[],
  issues: string[]
): Promise<Post | undefined> {
  const md = files.includes("content.md"),
    html = files.includes("index.html")
  const all = dirs.includes("images")
    ? (
        await readdir(await checked(root, child(path, "images")), {
          withFileTypes: true,
        })
      )
        .filter(
          (e) => e.isFile() && !e.name.startsWith(".") && image.test(e.name)
        )
        .map((e) => "images/" + e.name)
        .sort(natural.compare)
    : []
  if (!md && !html && !all.length) return
  if (dirs.some((x) => !reserved.test(x)))
    issues.push(path + " 含子目录，已按作品处理，请检查目录层级")
  const stamps: string[] = [await identity(dir)]
  let modified = 0,
    source = 0,
    oldest = Infinity,
    stale = false
  let images = all,
    extra: string[] = []
  const record = child(path, "images/" + manifest)
  const raw = dirs.includes("images")
    ? await lstat(join(dir, "images", manifest)).catch(missing)
    : undefined
  if (raw) {
    try {
      const batch = JSON.parse((await textFile(root, record, true)).text)
      if (!validBatch(batch)) throw new Error()
      const names: string[] = batch.map(
        (i: { name: string }) => "images/" + i.name
      )
      images = names.filter((x) => all.includes(x))
      extra = all.filter((x) => !names.includes(x))
      stale = images.length !== names.length
      stamps.push(JSON.stringify(names))
      for (const item of batch) {
        const name = "images/" + item.name
        if (!images.includes(name)) continue
        const file = await checked(root, child(path, name))
        const stat = await lstat(file)
        if (
          stat.size > 128 * 1024 * 1024 ||
          (await fingerprint(file, stat)) !== item.sha256
        )
          stale = true
      }
      const sources = batch[0].sources
      if (!sources?.["index.html"]) stale = true
      else
        for (const [name, digest] of Object.entries(sources)) {
          try {
            const file = await checked(root, child(path, name))
            const stat = await lstat(file)
            if (
              stat.size > 64 * 1024 * 1024 ||
              (await fingerprint(file, stat)) !== digest
            )
              stale = true
            stamps.push(name + ":" + stat.mtimeMs + ":" + stat.ctimeMs)
            modified = Math.max(modified, stat.mtimeMs)
          } catch {
            stale = true
          }
        }
    } catch {
      issues.push(path + " 导出清单或图片异常，请核对 images/")
      stale = true
    }
  } else stale = all.length > 0
  async function stamp(name: string) {
    const stat = await lstat(join(dir, name))
    stamps.push(
      name + ":" + stat.size + ":" + stat.mtimeMs + ":" + stat.ctimeMs
    )
    modified = Math.max(modified, stat.mtimeMs)
    if (images.includes(name)) oldest = Math.min(oldest, stat.mtimeMs)
    else if (!name.startsWith("images/"))
      source = Math.max(source, stat.mtimeMs)
  }
  for (const name of [
    ...files.filter(
      (f) =>
        f === "content.md" ||
        f === "index.html" ||
        /\.(css|png|jpe?g|gif|avif|svg|webp|woff2?|ttf|otf)$/i.test(f)
    ),
    ...all,
  ])
    await stamp(name)
  async function assets(base: string) {
    for (const entry of await readdir(await checked(root, child(path, base)), {
      withFileTypes: true,
    })) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue
      const name = child(base, entry.name)
      if (entry.isDirectory()) await assets(name)
      else if (entry.isFile()) await stamp(name)
    }
  }
  if (dirs.includes("assets"))
    try {
      await assets("assets")
    } catch {
      issues.push(path + " 素材读取失败")
      stale = true
    }
  return {
    path,
    md,
    html,
    images,
    extra,
    modified,
    stale: stale || oldest < source,
    revision: digest(Buffer.from(JSON.stringify(stamps))),
  }
}
const fingerprints = new Map<string, string>()
async function fingerprint(
  file: string,
  stat: { size: number; mtimeMs: number; ctimeMs: number }
) {
  const key = JSON.stringify([file, stat.size, stat.mtimeMs, stat.ctimeMs])
  let value = fingerprints.get(key)
  if (!value) {
    value = hash(await readFile(file)) as string
    if (fingerprints.size >= 4096)
      fingerprints.delete(fingerprints.keys().next().value!)
    fingerprints.set(key, value)
  }
  return value
}
export async function scan(
  root: Root,
  base = "",
  mode: "full" | "catalog" | "post" | "resources" = "full"
): Promise<Tree> {
  const tree: Tree = {
    root,
    folders: [],
    resources: [],
    posts: [],
    issues: [],
    identities: Object.create(null),
  }
  async function visit(path: string, library = false) {
    const dir = await checked(root, path)
    const raw = await readdir(dir, { withFileTypes: true })
    if (
      !library &&
      raw.some((e) => e.isDirectory() && e.name.startsWith(".creator-stage-"))
    )
      tree.issues.push(
        path + " 有导出暂存目录，若导出已中断请重新导出以恢复或核对备份"
      )
    const entries = raw
      .filter((e) => !e.name.startsWith(".") && !e.isSymbolicLink())
      .sort((a, b) => natural.compare(a.name, b.name))
    const files = entries.filter((e) => e.isFile()).map((e) => e.name)
    const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name)
    if (!library) {
      tree.identities[path] = await identity(dir)
      const post =
        path && (await inspect(root, path, dir, files, dirs, tree.issues))
      if (post) {
        tree.posts.push(post)
        return
      }
      tree.folders.push(path)
      if (mode === "post" || (mode === "catalog" && path !== base)) return
    } else tree.resources.push(...files.map((name) => child(path, name)))
    for (const name of dirs) {
      const sub = child(path, name)
      if (
        !library &&
        reserved.test(name) &&
        (mode === "catalog" || !["templates", "resources"].includes(name))
      )
        continue
      try {
        await visit(sub, library || reserved.test(name))
      } catch {
        tree.issues.push(sub)
      }
    }
  }
  if (mode === "resources") {
    for (const dir of lineage(base))
      for (const bucket of ["templates", "resources"]) {
        const path = child(dir, bucket)
        try {
          await visit(path, true)
        } catch (e) {
          if (code(e) !== "ENOENT") tree.issues.push(path)
        }
      }
  } else await visit(base)
  return tree
}

let cache: { key: string; until: number; result: Promise<Tree> } | undefined
export function invalidate() {
  cache = undefined
}
export function catalogTree(root: Root) {
  if (cache?.key === root.rootId && cache.until > Date.now())
    return cache.result
  const entry = { key: root.rootId, until: Infinity, result: scan(root) }
  cache = entry
  entry.result.then(
    () => {
      entry.until = Date.now() + 1200
    },
    () => {
      if (cache === entry) invalidate()
    }
  )
  return entry.result
}

export async function textFile(root: Root, path: string, batch = false) {
  const file = batch
    ? join(await checked(root, parent(path)), manifest)
    : await checked(root, path)
  const info = await lstat(file)
  if (!info.isFile() || info.nlink !== 1) fail(403, "请使用独立普通文件。")
  if (info.size > 4 * 1024 * 1024)
    fail(413, "文稿超过 4 MiB，请用本地编辑器打开。")
  const raw = await readFile(file)
  return {
    text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      raw
    ),
    revision: digest(raw),
  }
}
export async function rule(root: Root, path: string) {
  await checked(root, path)
  return (
    (await textFile(root, child(path, "AGENTS.md")).catch(missing)) || {
      text: "",
      revision: "",
    }
  )
}
export async function save(
  root: Root,
  path: string,
  text: string,
  revision: string,
  id: string
) {
  if (Buffer.byteLength(text) > 4 * 1024 * 1024) fail(413, "规范超过 4 MiB。")
  const dir = await checked(root, path)
  const tmp = join(dir, ".creator-" + randomUUID() + ".tmp")
  const file = join(dir, "AGENTS.md")
  try {
    await location(root, path, id)
    await writeFile(tmp, text, { flag: "wx" })
    await location(root, path, id)
    if ((await rule(root, path)).revision !== revision)
      fail(409, "规范已被其他程序修改，已保留草稿，请核对磁盘版本。")
    await rename(tmp, file)
  } finally {
    await unlink(tmp).catch(missing)
  }
  return { text, revision: digest(Buffer.from(text)) }
}
export async function change(
  root: Root,
  action: string,
  path: string,
  target: string,
  id: string,
  parentId: string,
  post: boolean
) {
  if (
    !["create", "move", "rename"].includes(action) ||
    !target ||
    parts(target).some((x) => reserved.test(x)) ||
    (action === "create" && parent(target) !== path)
  )
    fail(400, "请选择普通目录，避开保留名称。")
  const verify = async () => {
    const source = await location(root, path, id)
    if (
      source.post !== post ||
      (source.post && action === "create") ||
      (await location(root, parent(target), parentId)).post
    )
      fail(409, "目录类型已变化，请刷新后重试。")
  }
  await verify()
  const dest = join(await checked(root, parent(target)), leaf(target))
  if (await lstat(dest).catch(missing)) fail(409, "目标已存在，请换一个名称。")
  if (action === "create") {
    await mkdir(dest)
    const created = await identity(dest)
    try {
      await writeFile(join(dest, "AGENTS.md"), "# " + leaf(target) + "\n", {
        flag: "wx",
      })
    } catch (e) {
      try {
        if ((await identity(dest)) !== created) throw e
        await rmdir(dest)
      } catch {
        fail(409, "规范初始化失败，目录已保留，请核对 " + target)
      }
      throw e
    }
  } else {
    if (
      !path ||
      parts(path).some((x) => reserved.test(x)) ||
      within(target, path) ||
      (action === "rename" && parent(path) !== parent(target)) ||
      (action === "move" && leaf(path) !== leaf(target))
    )
      fail(400, "无效的移动或改名。")
    const source = await checked(root, path)
    if (!(await lstat(source)).isDirectory() || dirname(dest) === source)
      fail(400, "仅支持管理文件夹。")
    await verify()
    if (await lstat(dest).catch(missing)) fail(409, "目标已存在。")
    if (await lstat(join(source, ".creator-export.lock")).catch(missing))
      fail(409, "作品存在导出锁，请在导出完成或恢复后再操作。")
    await rename(source, dest)
  }
  return { path: target }
}
