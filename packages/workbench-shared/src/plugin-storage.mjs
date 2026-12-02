import { mkdir, rm } from "node:fs/promises"
import { dirname, isAbsolute, relative, resolve, sep } from "node:path"
import { isDeepStrictEqual } from "node:util"
import lockfile from "proper-lockfile"
import { replaceJson, withAcquiredLock } from "./atomic-file.mjs"
import { readSavedJson } from "./plugin-sdk/json-file.mjs"

export function createPluginStorage(directory) {
  function pathFor(name) {
    const path = resolve(directory, name)
    const rel = relative(directory, path)
    if (
      !rel ||
      isAbsolute(name) ||
      isAbsolute(rel) ||
      rel === ".." ||
      rel.startsWith(".." + sep)
    )
      throw new Error("插件文件须位于插件目录。")
    return path
  }
  async function locked(file, fn) {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    const unlock = await lockfile.lock(file, {
      realpath: false,
      retries: { retries: 20, minTimeout: 10, maxTimeout: 150 },
    })
    return withAcquiredLock(unlock, fn)
  }
  const storage = {
    readJson: (name, fallback, label = name) =>
      readSavedJson(pathFor(name), fallback, label),
    writeJson(name, value, options) {
      const file = pathFor(name)
      return locked(file, async (committed) => {
        await replaceJson(file, value, options)
        committed()
      })
    },
    updateJson(name, fallback, revision, update, options = {}) {
      const file = pathFor(name)
      return locked(file, async (committed) => {
        const current = await readSavedJson(
          file,
          fallback,
          options.label || name
        )
        if (current.revision !== revision)
          throw new Error("数据版本已变化，请刷新。")
        const next = { ...(await update(current)), revision: revision + 1 }
        await replaceJson(file, next, options)
        committed()
        return next
      })
    },
  }
  const file = pathFor(".secrets.json")
  async function groups() {
    const saved = await readSavedJson(file, {}, "插件凭据")
    if (
      !saved ||
      typeof saved !== "object" ||
      Array.isArray(saved) ||
      !Object.values(saved).every(validGroup)
    )
      throw new Error("凭据格式无效，原文件已保留。")
    return Object.assign(Object.create(null), saved)
  }
  function validGroup(group) {
    return (
      group &&
      typeof group === "object" &&
      !Array.isArray(group) &&
      Object.values(group).every((value) => typeof value === "string")
    )
  }
  function migrationSource(name) {
    const path = pathFor(name)
    if (path.toLowerCase() === file.toLowerCase())
      throw new Error("迁移源与目标冲突。")
    return path
  }
  const secrets = {
    async getGroup(id) {
      return (await groups())[id] ?? null
    },
    setGroup(id, value, options) {
      if (!validGroup(value)) throw new Error("凭据组须包含字符串字段。")
      return locked(file, async (committed) => {
        await replaceJson(file, { ...(await groups()), [id]: value }, options)
        committed()
      })
    },
    deleteGroup(id, legacyFile) {
      return locked(file, async (committed) => {
        const saved = await groups()
        if (legacyFile) await rm(migrationSource(legacyFile), { force: true })
        delete saved[id]
        await replaceJson(file, saved)
        committed()
      })
    },
    mask(raw) {
      return !raw
        ? ""
        : raw.length <= 8
          ? "已配置（长度较短）"
          : raw.slice(0, 4) + "…" + raw.slice(-4)
    },
    migrateGroupOnce({ groupId, legacyFile, label, transform }) {
      const legacyPath = migrationSource(legacyFile)
      return locked(file, async (committed) => {
        const saved = await groups()
        if (saved[groupId]) {
          await rm(legacyPath, { force: true })
          return { migrated: false, group: saved[groupId] }
        }
        const old = await readSavedJson(legacyPath, null, label)
        const group = old && (await transform(old))
        if (!group) return { migrated: false, group: null }
        if (!validGroup(group)) throw new Error("旧凭据格式无效。")
        await replaceJson(file, { ...saved, [groupId]: group })
        committed()
        if (!isDeepStrictEqual((await groups())[groupId], group))
          throw new Error("凭据写入未确认。")
        await rm(legacyPath, { force: true })
        return { migrated: true, group }
      })
    },
  }
  return { storage, secrets }
}
