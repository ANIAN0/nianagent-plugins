import { iterate, evaluate } from "./iterate.mjs"
import { guide } from "./guide.mjs"
import { tmpdir } from "node:os"
import { copyFile, mkdtemp, realpath, rm, stat } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"

const formats = new Set(
  "arw cr2 cr3 nef nrw orf rw2 raf dng pef srw jpg jpeg".split(" ")
)
const jpeg = (item) => ["jpg", "jpeg"].includes(item.ext)

async function get(route, params, signal) {
  const url = new URL(route, "http://127.0.0.1:41595/api/")
  url.search = new URLSearchParams(params)
  const timeout = AbortSignal.timeout(12000)
  signal?.throwIfAborted()
  const response = await fetch(url, {
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).catch(() => {
    signal?.throwIfAborted()
    throw new Error("无法连接 Eagle，请打开本机 Eagle 和素材库后重试。")
  })
  if (!response.ok) throw new Error("Eagle HTTP " + response.status)
  const reply = await response.json()
  if (reply.status !== "success")
    throw new Error("Eagle 查询失败，请确认当前库支持 Web API V2。")
  return reply.data
}

function folders(nodes, prefix = "") {
  return nodes.flatMap(({ id, name, children }) => [
    { id, name: prefix + name },
    ...folders(children ?? [], prefix + name + "/"),
  ])
}

async function inventory(folderId, signal) {
  const items = new Map()
  let offset = 0
  let total
  do {
    // Some Eagle builds still include unrelated items. Check membership below too.
    const page = await get(
      "v2/item/get",
      { folders: folderId, limit: 500, offset },
      signal
    )
    if (
      !Number.isSafeInteger(page.total) ||
      Number(page.offset) !== offset ||
      (total !== undefined && total !== page.total) ||
      (!page.data.length && offset < page.total)
    )
      throw new Error("Eagle 分页或库内容已变化，请重新读取。")
    total = page.total
    for (const item of page.data) {
      if (item.isDeleted || !item.folders?.includes(folderId)) continue
      const ext = item.ext.toLowerCase()
      if (!formats.has(ext)) continue
      if (items.has(item.id)) throw new Error("分页出现重复素材，请重试。")
      const { id, name, size, tags, rawMetas } = item
      items.set(id, { id, name, size, tags, ext, rawMetas })
    }
    offset += page.data.length
  } while (offset < total)
  return [...items.values()]
}

function conflicts(a, b) {
  if (!a || !b) return false
  const model = (value) =>
    String(value)
      .toLowerCase()
      .trim()
      .replace(/^sony\s+/, "")
  return (
    (a.camera && b.camera && model(a.camera) !== model(b.camera)) ||
    (a.timestamp && b.timestamp && Math.abs(a.timestamp - b.timestamp) > 2000)
  )
}

function groupPhotos(items) {
  const stems = new Map()
  for (const item of items) {
    const key = item.name.toLowerCase()
    if (!stems.has(key)) stems.set(key, [])
    stems.get(key).push(item)
  }
  const groups = []
  for (const files of stems.values()) {
    const jpgs = files.filter(jpeg)
    const raw = files.filter((f) => !jpeg(f))
    if (
      jpgs.length === 1 &&
      raw.length === 1 &&
      !conflicts(raw[0].rawMetas, jpgs[0].rawMetas)
    ) {
      groups.push({
        status: "same-name",
        preview: jpgs[0],
        files,
        meta: raw[0].rawMetas,
      })
    } else {
      for (const file of files)
        groups.push({
          status: files.length > 1 ? "ambiguous" : "single",
          preview: file,
          files: [file],
          meta: file.rawMetas,
        })
    }
  }
  return groups.sort(
    (a, b) =>
      (a.meta?.timestamp ?? Infinity) - (b.meta?.timestamp ?? Infinity) ||
      a.preview.name.localeCompare(b.preview.name) ||
      a.preview.id.localeCompare(b.preview.id)
  )
}

async function thumbnail(root, id, signal) {
  try {
    if (!/^[a-z0-9_-]+$/i.test(id)) return null
    const path = resolve(
      decodeURIComponent(await get("item/thumbnail", { id }, signal))
    )
    const expected = join(root, "images", id + ".info")
    if (
      dirname(path) !== expected ||
      !/_thumbnail\.(png|jpe?g|webp)$/i.test(basename(path))
    )
      return null
    if ((await realpath(path)) !== path || (await stat(path)).size > 8388608)
      return null
    return path
  } catch {
    signal?.throwIfAborted()
    return null
  }
}

async function sourcePath(root, item) {
  if (
    !formats.has(item.ext) ||
    !/^[a-z0-9_-]+$/i.test(item.id) ||
    /[\\/:*?"<>|]/.test(item.name)
  )
    return null
  const path = join(
    root,
    "images",
    item.id + ".info",
    item.name + "." + item.ext
  )
  try {
    if ((await realpath(path)) !== path) return null
    const file = await stat(path)
    return file.isFile() && file.size === item.size ? path : null
  } catch {
    return null
  }
}

async function review(input, exec, signal, quality = false) {
  const {
    folderId,
    offset = 0,
    limit = quality ? 100 : 20,
    images = true,
  } = input
  const max = quality ? 500 : 30
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > max
  )
    throw new Error("offset 从 0 开始，limit 超出允许范围。")
  const info = await get("library/info", {}, signal)
  const folder = folders(info.folders).find((f) => f.id === folderId)
  if (!folder) throw new Error("当前库没有此文件夹，请先调用 eagle_library。")
  const files = await inventory(folderId, signal)
  const groups = groupPhotos(files)
  const page = groups.slice(offset, offset + limit)
  const rows = page.map(({ status, preview, files, meta }, i) => ({
    number: offset + i + 1,
    name: preview.name,
    status,
    meta,
    files: files.map(({ id, ext, size, tags }) => ({ id, ext, size, tags })),
  }))
  const result = {
    library: info.library.name,
    folder,
    files: files.length,
    total: groups.length,
    nextOffset:
      offset + rows.length < groups.length ? offset + rows.length : null,
    rows,
  }
  let image
  if (quality && rows.length) {
    const root = await realpath(info.library.path)
    const inputs = await Promise.all(
      page.map(async ({ preview, meta, status }, i) => ({
        number: rows[i].number,
        time: meta?.timestamp,
        path:
          status === "ambiguous" || !jpeg(preview)
            ? null
            : await sourcePath(root, preview),
      }))
    )
    const output = await exec({
      binary: "python.exe",
      args: ["-E", "-P", "-B", join(import.meta.dirname, "quality.py")],
      stdinText: JSON.stringify(inputs),
      label: "Eagle 画质分析",
      timeoutMs: 210000,
      maxStdoutBytes: 1048576,
      signal,
    })
    if (output.code !== 0)
      throw new Error("JPEG 分析失败，请检查 Python 和 Pillow 或减小批次。")
    const metrics = JSON.parse(output.stdout)
    if (
      metrics.length !== rows.length ||
      metrics.some((m, i) => m.number !== rows[i].number)
    )
      throw new Error("分析结果不完整，请重新读取。")
    result.rows = rows.map(({ number, name, files }, i) => ({
      number,
      name,
      ids: files.map((f) => f.id),
      quality: metrics[i],
    }))
  } else if (images && rows.length) {
    const root = await realpath(info.library.path)
    const inputs = await Promise.all(
      page.map(async ({ preview }, i) => ({
        number: rows[i].number,
        path: await thumbnail(root, preview.id, signal),
      }))
    )
    const output = await exec({
      binary: "python.exe",
      args: ["-E", "-P", "-B", join(import.meta.dirname, "sheet.py")],
      stdinText: JSON.stringify(inputs),
      label: "Eagle 审片",
      timeoutMs: 30000,
      maxStdoutBytes: 4194304,
      signal,
    })
    if (output.code !== 0)
      throw new Error(
        "请检查 Python 和 Pillow 10.1+，可用 images=false 读取清单。"
      )
    const { data, missing } = JSON.parse(output.stdout)
    result.missing = missing
    image = { type: "image", mimeType: "image/jpeg", data }
  }
  if (
    (await get("library/info", {}, signal)).library.path !== info.library.path
  )
    throw new Error("Eagle 已切换素材库，请重新选择文件夹。")
  return { result, image }
}

async function rawOperation(
  input,
  exec,
  signal,
  render = false,
  multiple = false
) {
  const info = await get("library/info", {}, signal)
  if (!folders(info.folders).some((f) => f.id === input.folderId))
    throw new Error("文件夹不存在")
  const ids = render ? [input.id] : input.ids
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 150 ||
    new Set(ids).size !== ids.length
  )
    throw new Error("请指定 1–150 个不同的 RAW ID")
  const groups = groupPhotos(await inventory(input.folderId, signal))
  const root = await realpath(info.library.path)
  const rows = []
  for (const id of ids) {
    const group = groups.find(
      (g) =>
        g.status === "same-name" && g.files.some((f) => f.id === id && !jpeg(f))
    )
    if (!group) throw new Error("找不到唯一的同名配对 " + id)
    if (render && group.meta?.camera !== "Sony ZV-E10")
      throw new Error("当前试渲染只支持 Sony ZV-E10")
    const file = group.files.find((f) => f.id === id)
    if (render && file.ext !== "arw") throw new Error("试渲染需要 ARW 文件")
    const raw = await sourcePath(root, file)
    const jpg = render ? await sourcePath(root, group.preview) : undefined
    if (!raw || (render && !jpg))
      throw new Error("源文件路径或大小已变化 " + id)
    rows.push({
      id,
      raw,
      jpg,
      jpgId: group.preview.id,
      name: group.preview.name,
    })
  }
  const script = join(import.meta.dirname, render ? "develop.py" : "raw.py")
  async function invoke(payload) {
    signal?.throwIfAborted()
    const out = await exec({
      binary: "uv.exe",
      args: ["run", "--no-project", "--offline", "--script", script],
      stdinText: JSON.stringify(payload),
      signal,
      timeoutMs: 210000,
      maxStdoutBytes: 12582912,
      label: "Eagle RAW",
    })
    if (out.code !== 0)
      throw new Error(
        render
          ? "请检查 uv 离线环境、Python 3.12 和 Pillow"
          : "请检查 uv 离线环境、Python 3.12、rawpy 和 Pillow"
      )
    if (
      (await get("library/info", {}, signal)).library.path !== info.library.path
    )
      throw new Error("Eagle 已切换素材库，请重新选择文件夹。")
    return JSON.parse(out.stdout)
  }
  if (render) {
    signal?.throwIfAborted()
    const work = await mkdtemp(join(tmpdir(), "moon-eagle-"))
    try {
      const original = rows[0]
      const pair = {
        ...original,
        raw: join(work, "input.arw"),
        jpg: join(work, "camera.jpg"),
        work,
      }
      for (const field of ["raw", "jpg"]) {
        signal?.throwIfAborted()
        const before = await stat(original[field])
        await copyFile(original[field], pair[field])
        const after = await stat(original[field])
        if (
          before.size !== after.size ||
          before.mtimeMs !== after.mtimeMs ||
          before.ino !== after.ino
        )
          throw new Error("复制期间源文件发生变化，请重新选择")
      }
      async function develop(variant) {
        const { jpeg, ...result } = await invoke({
          ...pair,
          ev: variant.ev,
          profile: variant.profile,
          compare: multiple,
        })
        if (result.error) throw new Error(result.error)
        return {
          result,
          image: { type: "image", mimeType: "image/jpeg", data: jpeg },
        }
      }
      return await (multiple ? iterate(input, develop) : develop(input))
    } finally {
      await rm(work, {
        recursive: true,
        force: true,
        maxRetries: 8,
        retryDelay: 200,
      }).catch(() => {
        throw new Error(
          "临时副本清理失败，请检查系统临时目录中的 moon-eagle- 任务"
        )
      })
    }
  }
  const data = await invoke(rows)
  if (data.length !== rows.length || data.some((d, i) => d.id !== rows[i].id))
    throw new Error("RAW 分析不完整")
  return {
    result: {
      rows: data.map((d, i) => ({
        ...d,
        name: rows[i].name,
        jpgId: rows[i].jpgId,
      })),
    },
  }
}

export function activate(host) {
  async function execute(spec) {
    try {
      return await host.processes.exec(spec)
    } catch (error) {
      spec.signal?.throwIfAborted()
      if (/timeout|超时/i.test(error.message))
        throw new Error("处理超时，请缩小批次或检查渲染环境")
      throw new Error(
        spec.binary === "uv.exe"
          ? "请检查 uv.exe、Python 3.12 和脚本离线缓存"
          : "请检查 python.exe、Python 3.11+ 与 Pillow 10.1+"
      )
    }
  }
  function operation(run) {
    return {
      async execute(input, _context, signal) {
        try {
          const { result, image, images } = await run(input, signal)
          const content = [{ type: "text", text: JSON.stringify(result) }]
          if (image) content.push(image)
          if (images) content.push(...images)
          return { content }
        } catch (error) {
          signal?.throwIfAborted()
          return {
            isError: true,
            content: [
              {
                type: "text",
                text:
                  error instanceof SyntaxError ||
                  error.code ||
                  /[\\/\r\n]/.test(error.message)
                    ? "读取或处理失败，请检查图库和本机依赖，参阅 eagle_help 的 troubleshooting"
                    : error.message,
              },
            ],
          }
        }
      },
    }
  }
  return {
    close() {},
    operations: {
      tool_eagle_evaluate: operation((input) => ({ result: evaluate(input) })),
      tool_eagle_help: operation(guide),
      tool_eagle_iterate: operation((input, signal) =>
        rawOperation(input, execute, signal, true, true)
      ),
      tool_eagle_raw: operation((input, signal) =>
        rawOperation(input, execute, signal)
      ),
      tool_eagle_develop: operation((input, signal) =>
        rawOperation(input, execute, signal, true)
      ),
      tool_eagle_library: operation(async (_, signal) => {
        const info = await get("library/info", {}, signal)
        return {
          result: {
            library: info.library.name,
            folders: folders(info.folders),
            tagGroups: info.tagsGroups,
          },
        }
      }),
      tool_eagle_quality: operation((input, signal) =>
        review(input, execute, signal, true)
      ),
      tool_eagle_review: operation((input, signal) =>
        review(input, execute, signal)
      ),
    },
  }
}
