import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises"
import { dirname, extname, isAbsolute, join, relative, sep } from "node:path"
import { randomUUID } from "node:crypto"

export const defaultCharacterId = "shima-rin-chibi"
const idPattern = /^[a-z0-9][a-z0-9-]{0,63}$/
const memberPattern = /^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(png|webp|wav)$/
const states = ["idle", "thinking", "working", "attention", "success", "error", "sleep", "poked", "petted"]
const themeKeys = ["ringIdle", "ringWork", "ringAlert"]
const maxManifest = 96 * 1024
const maxMedia = 2 * 1024 * 1024

function check(condition, message) {
  if (!condition) throw new TypeError(message)
}

function text(value, max) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max
}

const identifier = (value) => typeof value === "string" && idPattern.test(value)

async function localFile(root, path, max) {
  const file = await realpath(join(root, path))
  const rel = relative(root, file)
  check(rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep), "角色包文件超出了目录。")
  const info = await stat(file)
  check(info.isFile() && info.size <= max, "角色素材格式无效或超过大小限制。")
  const data = await readFile(file)
  check(data.length <= max, "角色素材超过大小限制。")
  return data
}

async function mediaBytes(root, path) {
  const data = await localFile(root, path, maxMedia)
  const ext = extname(path)
  const format = data.toString("ascii", 8, 12)
  const riff = data.toString("ascii", 0, 4) === "RIFF"
  check(
    (ext === ".png" && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) ||
    (ext === ".webp" && riff && format === "WEBP") ||
    (ext === ".wav" && riff && format === "WAVE"),
    "角色素材与文件扩展名不匹配。"
  )
  return data
}

async function available(root, path) {
  try {
    await mediaBytes(root, path)
    return true
  } catch {
    return false
  }
}

async function loadPackage(root, folder, builtin, proposed) {
  const dir = await realpath(join(root, folder))
  check(relative(root, dir) === folder && identifier(folder), "角色目录名无效。")
  const manifest = proposed ?? JSON.parse(await localFile(dir, "manifest.json", maxManifest))
  check(manifest?.manifestVersion === 1 && manifest.id === folder &&
    typeof manifest.version === "string" && /^\d+\.\d+\.\d+$/.test(manifest.version) &&
    text(manifest.name, 80), "角色包标识、名称或版本无效。")
  const { naturalSize, anchor, theme, preview } = manifest
  check([naturalSize?.width, naturalSize?.height].every((size) => Number.isInteger(size) && size >= 32 && size <= 1536), "角色尺寸无效。")
  check([anchor?.x, anchor?.y].every((point) => Number.isFinite(point) && point >= 0 && point <= 1), "角色锚点无效。")
  check(themeKeys.every((key) => typeof theme?.[key] === "string" && /^#[0-9a-f]{6}$/i.test(theme[key])), "角色主题色无效。")
  check(memberPattern.test(preview) && !preview.endsWith(".wav"), "角色预览路径无效。")
  check(Array.isArray(manifest.actions) && manifest.actions.length >= 1 && manifest.actions.length <= 24, "角色动作数量无效。")
  const { stylePrompt, referenceSheets = [] } = manifest
  check(stylePrompt === undefined || stylePrompt === "" || text(stylePrompt, 4000), "角色画风提示词无效。")
  check(Array.isArray(referenceSheets) && referenceSheets.length <= 8 &&
    referenceSheets.every((path) => typeof path === "string" && memberPattern.test(path) && !path.endsWith(".wav")),
    "三视图素材路径无效。")
  const ids = new Set()
  const actions = []
  const members = new Set()
  if (await available(dir, preview)) members.add(preview)
  const references = []
  for (const path of new Set(referenceSheets)) {
    if (await available(dir, path)) {
      members.add(path)
      references.push(path)
    }
  }
  for (const action of manifest.actions) {
    const media = action?.media
    check(identifier(action?.id) && !ids.has(action.id) && text(action.name, 80) &&
      text(action.group, 32), "角色动作标识、名称或分组无效。")
    check(["image", "strip"].includes(media?.kind) && memberPattern.test(media.src) &&
      !media.src.endsWith(".wav"), "角色动作素材无效。")
    if (media.kind === "strip")
      check(Number.isInteger(media.frames) && media.frames >= 2 && media.frames <= 16 &&
        Number.isFinite(media.fps) && media.fps > 0 && media.fps <= 12 &&
        typeof media.loop === "boolean", "角色动作帧配置无效。")
    check(action.sound === undefined || (memberPattern.test(action.sound) &&
      action.sound.endsWith(".wav")), "角色音效路径无效。")
    check(action.quotes === undefined || (Array.isArray(action.quotes) && action.quotes.length <= 12 &&
      action.quotes.every((quote) => text(quote, 120))), "角色动作台词无效。")
    check(action.prompt === undefined || action.prompt === "" || text(action.prompt, 2000), "角色动作提示词无效。")
    ids.add(action.id)
    const usable = await available(dir, media.src)
    const sound = action.sound && await available(dir, action.sound) ? action.sound : undefined
    if (usable) members.add(media.src)
    if (sound) members.add(sound)
    actions.push({
      id: action.id, name: action.name, group: action.group,
      media: media.kind === "strip" ? { kind: media.kind, src: media.src, frames: media.frames, fps: media.fps, loop: media.loop }
        : { kind: media.kind, src: media.src },
      available: usable,
      ...(sound && { sound }),
      ...(action.quotes && { quotes: action.quotes }),
      ...(action.prompt !== undefined && { prompt: action.prompt }),
    })
  }
  const map = manifest.stateMap
  check(map && typeof map === "object" && !Array.isArray(map) &&
    Object.keys(map).every((key) => states.includes(key)) &&
    Object.values(map).every((ids) => Array.isArray(ids) && ids.length <= 12 && ids.every(identifier)),
  "角色状态映射无效。")
  const usable = new Set(actions.filter((action) => action.available).map((action) => action.id))
  const idle = (map.idle ?? []).filter((id) => usable.has(id))
  check(idle.length || (!builtin && manifest.draft === true), "角色包缺少可用的待机动作。")
  const stateMap = Object.fromEntries(states.map((state) => {
    const candidates = [...new Set((map[state] ?? []).filter((id) => usable.has(id)))]
    return [state, candidates.length ? candidates : idle]
  }))
  const fallbackPreview = actions.find((action) => action.id === idle[0])?.media.src ?? preview
  return {
    dir, members, source: manifest, ready: idle.length > 0,
    manifest: { manifestVersion: 1, id: folder, name: manifest.name, version: manifest.version,
      naturalSize, anchor, theme, preview: members.has(preview) ? preview : fallbackPreview, actions, stateMap, builtin, ready: idle.length > 0, stylePrompt: stylePrompt ?? "", referenceSheets: references },
  }
}

const defaultActions = [
  ["idle", "待机", "idle", "自然待机，身体放松，正面略偏向镜头"],
  ["thinking", "思考", "work", "略歪头思考，视线向上"],
  ["working", "工作", "work", "集中注意力，做角色日常工作的动作"],
  ["attention", "提醒", "status", "抬手提醒，表情专注"],
  ["success", "完成", "status", "轻快庆祝，保持身体比例"],
  ["error", "告警", "status", "温和的惊讶或失败表情"],
  ["sleep", "休眠", "idle", "闭眼小憩，姿态放松"],
  ["poked", "轻点", "interaction", "受到轻轻触碰时的反馈"],
  ["petted", "抚摸", "interaction", "受到抚摸时的放松反馈"],
]

function scaffold(id, name, naturalSize, stylePrompt) {
  return {
    manifestVersion: 1, id, name, version: "1.0.0", draft: true,
    naturalSize: naturalSize ?? { width: 512, height: 512 },
    anchor: { x: 0.5, y: 0.9 },
    theme: { ringIdle: "#659b86", ringWork: "#e7a454", ringAlert: "#db6b71" },
    preview: "actions/idle.png", referenceSheets: [], stylePrompt: stylePrompt ?? "",
    actions: defaultActions.map(([id, name, group, prompt]) => ({
      id, name, group, prompt, media: { kind: "image", src: `actions/${id}.png` },
    })),
    stateMap: Object.fromEntries(states.map((state) => [state, [state]])),
  }
}

function encodeManifest(value) {
  const data = JSON.stringify(value, null, 2) + "\n"
  check(Buffer.byteLength(data) <= maxManifest, "角色清单超过大小限制。")
  return data
}

function inspectImage(buffer, ext) {
  if (ext === ".png" && buffer.length >= 33 &&
      buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
      buffer.readUInt32BE(8) === 13 && buffer.toString("ascii", 12, 16) === "IHDR") {
    return [buffer.readUInt32BE(16), buffer.readUInt32BE(20)]
  }
  check(ext === ".webp" && buffer.length >= 30 && buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.readUInt32LE(4) + 8 === buffer.length && buffer.toString("ascii", 8, 12) === "WEBP", "素材不是有效的 PNG 或 WebP 图像。")
  const kind = buffer.toString("ascii", 12, 16)
  if (kind === "VP8X") return [1 + buffer.readUIntLE(24, 3), 1 + buffer.readUIntLE(27, 3)]
  if (kind === "VP8L" && buffer[20] === 0x2f) {
    const bits = buffer.readUInt32LE(21)
    return [1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff)]
  }
  check(kind === "VP8 " && buffer.subarray(23, 26).equals(Buffer.from([157, 1, 42])), "无法读取 WebP 尺寸。")
  return [buffer.readUInt16LE(26) & 0x3fff, buffer.readUInt16LE(28) & 0x3fff]
}

function validateWave(buffer) {
  check(buffer.length >= 44 && buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.readUInt32LE(4) + 8 === buffer.length && buffer.toString("ascii", 8, 12) === "WAVE", "音效不是有效的 WAV 文件。")
  let alignment = 0
  let dataLength = 0
  for (let offset = 12; offset + 8 <= buffer.length;) {
    const tag = buffer.toString("ascii", offset, offset + 4)
    const bytes = buffer.readUInt32LE(offset + 4)
    const start = offset + 8
    check(start + bytes <= buffer.length, "WAV 数据块不完整。")
    if (tag === "fmt " && bytes >= 16) {
      const channels = buffer.readUInt16LE(start + 2)
      const rate = buffer.readUInt32LE(start + 4)
      const bits = buffer.readUInt16LE(start + 14)
      alignment = buffer.readUInt16LE(start + 12)
      check(buffer.readUInt16LE(start) === 1 && [1, 2].includes(channels) &&
        rate >= 8000 && rate <= 48000 && [8, 16, 24, 32].includes(bits) &&
        alignment === channels * bits / 8 && buffer.readUInt32LE(start + 8) === rate * alignment,
        "音效应为 8–48 kHz 的单声道或立体声 PCM WAV。")
    }
    if (tag === "data") dataLength = bytes
    offset = start + bytes + (bytes & 1)
  }
  check(alignment > 0 && dataLength > 0 && dataLength % alignment === 0, "WAV 缺少有效的音频数据。")
}

export function createCharacterCatalog(builtinDirectory, userDirectory) {
  let packs = new Map()
  let issues = []
  async function writableRoot() {
    await mkdir(userDirectory, { recursive: true })
    const canonical = await realpath(userDirectory)
    const expected = join(await realpath(dirname(userDirectory)), "characters")
    check(relative(expected, canonical) === "", "自定义角色目录不能重定向到其他位置。")
    return canonical
  }
  const catalog = {
    async refresh() {
      const next = new Map()
      const invalid = []
      for (const [directory, builtin] of [[builtinDirectory, true], [userDirectory, false]]) {
        try {
          const root = await realpath(directory)
          const folders = (await readdir(root, { withFileTypes: true }))
            .filter((item) => item.isDirectory() && idPattern.test(item.name))
            .map((item) => item.name).sort().slice(0, 32)
          for (const folder of folders) {
            try {
              check(!next.has(folder), "角色 ID 与现有角色重复。")
              next.set(folder, await loadPackage(root, folder, builtin))
            } catch (error) {
              invalid.push({ id: folder, message: error instanceof TypeError ? error.message : "清单或素材无法读取。" })
            }
          }
        } catch (error) {
          if (error.code !== "ENOENT") invalid.push({ id: builtin ? "内置角色" : "自定义角色", message: "角色目录无法读取。" })
        }
      }
      packs = next
      issues = invalid
    },
    list: () => ({ packs: Array.from(packs.values(), (pack) => pack.manifest), issues }),
    get: (id) => packs.get(id),
    candidates(id) {
      return [...new Set([packs.get(id), packs.get(defaultCharacterId), ...packs.values()])].filter(Boolean)
    },
    async save({ id, name, mode = "create", copyFrom, naturalSize, stylePrompt, prompts }, beforeCommit) {
      check(identifier(id) && text(name, 80), "角色 ID 或名称无效。")
      await catalog.refresh()
      const existing = packs.get(id)
      check(!existing?.manifest.builtin && !(existing && copyFrom), "内置角色只读，复制时需使用新的角色 ID。")
      check(mode === "edit" ? existing && !copyFrom : !existing, "新角色需使用唯一的 ID；编辑时须指定已有自定义角色。")
      const source = copyFrom && packs.get(copyFrom)
      check(!copyFrom || source, "找不到要复制的角色。")
      const base = existing ?? source
      const manifest = base
        ? { ...structuredClone(base.source), id, name }
        : scaffold(id, name, naturalSize, stylePrompt)
      if (stylePrompt !== undefined) manifest.stylePrompt = stylePrompt
      if (naturalSize) {
        check(!base || (naturalSize.width === base.source.naturalSize.width &&
          naturalSize.height === base.source.naturalSize.height), "已有角色的画布尺寸不能在编辑时更改。")
        manifest.naturalSize = naturalSize
      }
      for (const [id, prompt] of Object.entries(prompts ?? {})) {
        const action = manifest.actions.find((item) => item.id === id)
        check(action, "提示词引用了未知动作。")
        action.prompt = prompt
      }
      const content = encodeManifest(manifest)
      if (existing) return commit(existing, manifest, content, beforeCommit)
      const root = await writableRoot()
      const visible = (await readdir(root, { withFileTypes: true })).filter((row) => row.isDirectory() && identifier(row.name))
      check(visible.length < 32 && !visible.some((row) => row.name === id), "角色 ID 已存在或自定义角色已达上限。")
      const stage = await mkdtemp(join(root, ".character-"))
      try {
        for (const path of source?.members ?? []) {
          await mkdir(dirname(join(stage, path)), { recursive: true })
          await writeFile(join(stage, path), await mediaBytes(source.dir, path), { flag: "wx" })
        }
        await writeFile(join(stage, "manifest.json"), content, { flag: "wx" })
        // Validate a proposed manifest before assigning its final directory name.
        await rename(stage, join(root, id))
        try {
          const pack = await loadPackage(root, id, false)
          await catalog.refresh()
          return { pack: pack.manifest }
        } catch (error) {
          await rm(join(root, id), { recursive: true, force: true })
          throw error
        }
      } finally {
        await rm(stage, { recursive: true, force: true })
      }
    },
    async upload({ id, kind, actionId, referenceIndex, extension, data }, beforeCommit) {
      await catalog.refresh()
      const existing = packs.get(id)
      check(existing && dirname(existing.dir) === await writableRoot() && !existing.manifest.builtin, "请选择可写的自定义角色。")
      check(typeof data === "string" && data.length <= 2_796_204 &&
        data.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(data), "素材编码无效或超过 2 MiB。")
      const buffer = Buffer.from(data, "base64")
      check(buffer.length <= maxMedia && buffer.toString("base64") === data, "素材编码无效或超过 2 MiB。")
      const manifest = structuredClone(existing.source)
      const action = manifest.actions.find((item) => item.id === actionId)
      check(kind === "reference" || action, "找不到对应的角色动作。")
      check(kind === "sound" ? extension === "wav" : ["png", "webp"].includes(extension), "素材类型不支持此格式。")
      if (kind === "sound") validateWave(buffer)
      else {
        const [width, height] = inspectImage(buffer, "." + extension)
        const frames = kind === "action" && action.media.kind === "strip" ? action.media.frames : 1
        check(width >= 32 && height >= 32 && width * height <= 3_000_000 && width % frames === 0,
          "图像尺寸无效或无法均分动作帧。")
        if (kind === "action") {
          const size = manifest.naturalSize
          check(width / frames === size.width && height === size.height,
            `动作素材应为 ${size.width * frames}×${size.height} 像素。`)
        }
      }
      const path = `asset-${randomUUID()}.${extension}`
      let previous
      if (kind === "reference") {
        const references = manifest.referenceSheets ??= []
        const index = referenceIndex ?? references.length
        check(Number.isInteger(index) && index >= 0 && index <= references.length && index < 8, "三视图位置无效或已达上限。")
        previous = references[index]
        references[index] = path
      } else if (kind === "action") {
        previous = action.media.src
        action.media.src = path
        if (manifest.preview === previous) manifest.preview = path
      } else {
        previous = action.sound
        action.sound = path
      }
      await writeFile(join(existing.dir, path), buffer, { flag: "wx" })
      let result
      try {
        result = await commit(existing, manifest, encodeManifest(manifest), beforeCommit, { path, kind })
      } catch (error) {
        await rm(join(existing.dir, path), { force: true })
        throw error
      }
      if (/^asset-[a-f0-9-]+\.(png|webp|wav)$/.test(previous ?? "") && !packs.get(id)?.members.has(previous)) {
        await rm(join(existing.dir, previous), { force: true }).catch(() => {})
      }
      return result
    },
    async read(id, path) {
      const pack = packs.get(id)
      check(pack?.members.has(path), "找不到已登记的角色素材。")
      const mime = { ".png": "image/png", ".webp": "image/webp", ".wav": "audio/wav" }
      const data = await mediaBytes(pack.dir, path)
      return { url: `data:${mime[extname(path)]};base64,${data.toString("base64")}` }
    },
  }
  async function commit(existing, manifest, content, beforeCommit, asset) {
    const root = await writableRoot()
    check(dirname(existing.dir) === root, "自定义角色目录无效。")
    const proposed = await loadPackage(root, manifest.id, false, manifest)
    const apply = await beforeCommit?.(proposed, asset)
    const temp = join(existing.dir, `.manifest-${randomUUID()}.tmp`)
    try {
      await writeFile(temp, content, { flag: "wx" })
      await rename(temp, join(existing.dir, "manifest.json"))
    } finally {
      await rm(temp, { force: true })
    }
    await catalog.refresh()
    // A disconnected entry reads the committed character the next time it reconnects.
    try {
      await apply?.()
    } catch {
      return { pack: proposed.manifest, warning: "角色已保存，桌宠尚未确认更新，请重新应用角色。" }
    }
    return { pack: proposed.manifest }
  }
  return catalog
}
