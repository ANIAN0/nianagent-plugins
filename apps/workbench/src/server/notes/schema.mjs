import { join } from "node:path"
import { lstat } from "node:fs/promises"

export const USER_VERSION = 4

// The storage path is independent of the SQLite schema revision.
export async function inspectStores(directories) {
  const file = join(directories.notes, "v4", "workbench.db")
  const info = await lstat(file).catch((error) => {
    if (error.code !== "ENOENT") throw error
  })
  if (!info) return { version: null, readable: true, writable: true }
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("工作台版本数据库必须为真实文件。")
  const { DatabaseSync } = await import("node:sqlite")
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const version = Number(db.prepare("PRAGMA user_version").get().user_version)
    return { version, readable: version === USER_VERSION, writable: version === USER_VERSION }
  } finally {
    db.close()
  }
}
