import { randomUUID } from "node:crypto"
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises"
import { join, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { shareImport } from "./share-import.mjs"
import {
  Problem,
  digest,
  original,
  type Asset,
  type Settings,
  type Stored,
  batch, check, cli, mediaVersion,
} from "./media"

type FileData = { bytes: Buffer; mime: string; folder?: string }

function importKey(s: Settings, pending: Map<string, FileData>) {
  return digest(
    Buffer.from(
      JSON.stringify([
        s.library,
        s.managedScope,
        [...pending.keys()]
          .sort()
          .map((hash) => [
            hash,
            pending.get(hash)!.folder,
            pending.get(hash)!.mime,
          ]),
      ])
    )
  )
}

// The CLI fingerprints the full input, including source paths. Keep the
// original missing set and staging directory across partial retries. Use short
// SQLite transactions so external CLI import calls never hold a DB lock.
async function stageImport(
  base: string,
  key: string,
  pending: Map<string, FileData>,
  found: Map<string, Asset>
) {
  const dbPath = join(base, "imports.sqlite")
  let id: string
  let hashes: string[]
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(
      "PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS pending(key TEXT PRIMARY KEY, id TEXT NOT NULL, missing TEXT NOT NULL)"
    )
    const missing = [...pending.keys()]
      .filter((hash) => !found.has(hash))
      .sort()
    db.exec("BEGIN IMMEDIATE")
    if (!missing.length) {
      db.prepare("DELETE FROM pending WHERE key=?").run(key)
      db.exec("COMMIT")
      return
    }
    db.prepare("INSERT OR IGNORE INTO pending VALUES(?,?,?)").run(
      key,
      randomUUID(),
      JSON.stringify(missing)
    )
    const row = db
      .prepare("SELECT id,missing FROM pending WHERE key=?")
      .get(key)
    if (!row) {
      db.exec("ROLLBACK")
      throw new Problem("同一批素材已处理，请刷新后重试", 409)
    }
    id = String(row.id)
    hashes = JSON.parse(String(row.missing))
    if (
      !/^[0-9a-f-]{36}$/.test(id) ||
      !Array.isArray(hashes) ||
      hashes.some((h) => !pending.has(h))
    ) {
      db.exec("ROLLBACK")
      throw new Problem("导入记录异常，请检查暂存目录", 409)
    }
    if (missing.some((h) => !hashes.includes(h))) {
      // A previously reused original disappeared. Never silently widen a replay.
      db.prepare("DELETE FROM pending WHERE key=?").run(key)
      db.exec("COMMIT")
      throw new Problem("已有素材发生变化，请核对原件后重试", 409)
    }
    db.exec("COMMIT")
  } catch (error) {
    try {
      db.exec("ROLLBACK")
    } catch {}
    if ((error as { errcode?: number }).errcode === 5)
      throw new Problem("正在导入其他素材，请稍后重试", 409)
    throw error
  } finally {
    db.close()
  }
  const dir = join(base, "upload-" + id)
  await mkdir(dir, { recursive: true })
  if ((await realpath(dir)) !== dir) throw new Problem("暂存目录路径异常", 409)
  return {
    dir,
    hashes,
    finish(success: boolean) {
      if (!success) return
      const commitDb = new DatabaseSync(dbPath)
      try {
        commitDb.exec("PRAGMA busy_timeout=3000;")
        commitDb.exec("BEGIN IMMEDIATE")
        commitDb.prepare("DELETE FROM pending WHERE key=?").run(key)
        commitDb.exec("COMMIT")
      } catch {
        try {
          commitDb.exec("ROLLBACK")
        } catch {}
      } finally {
        commitDb.close()
      }
    },
  }
}

export async function uploadMany(s: Settings, pending: Map<string, FileData>) {
  if (!pending.size || !s.library) return importFiles(s, pending)
  const key = importKey(s, pending)
  const base = join(s.directory, "staging")
  return shareImport(base, key, () => importFiles(s, pending, key))
}

async function importFiles(
  s: Settings,
  pending: Map<string, FileData>,
  key?: string
) {
  const out = new Map<string, Asset>()
  if (!pending.size) return out
  const managed = !!key
  if (managed) {
    // Resolve content across the whole library before staging anything for import.
    const hashes = [...pending.keys()]
    const sized = (await mediaVersion(s)).capabilities.includes("locateSize")
    const matches = await batch(
      s,
      "locate",
      hashes.map((sha256) => ({
        libraryId: s.library,
        relPath: "",
        sha256,
        ...(sized ? { size: pending.get(sha256)!.bytes.length } : {}),
      }))
    )
    for (const [i, match] of matches.entries()) {
      if (match.status === "missing") continue
      if (match.status === "ambiguous")
        throw new Problem(
          "媒体库已有多份相同图片，请从媒体库选择需要的原件",
          409
        )
      if (check(match, pending.get(hashes[i])!.mime.split("/")[0]).sha256 !== hashes[i])
        throw new Problem("媒体库摘要不匹配", 409)
      out.set(hashes[i], match)
    }
  }
  const base = join(s.directory, managed ? "staging" : "files")
  await mkdir(base, { recursive: true })
  const stage = key ? await stageImport(base, key, pending, out) : undefined
  if (managed && !stage) return out
  const dir = stage?.dir ?? base
  const staged: string[] = []
  let complete = false
  const sources: Asset[] = []
  try {
    for (const sha256 of stage?.hashes ?? pending.keys()) {
      const { bytes, mime } = pending.get(sha256)!
      if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Problem("无效的素材摘要")
      const name =
        sha256 +
        "." +
        ({
          "image/jpeg": "jpg",
          "image/webp": "webp",
          "video/mp4": "mp4",
          "video/webm": "webm",
          "video/quicktime": "mov",
        }[mime] || "png")
      const path = join(dir, name)
      if (stage) {
        const previous = await lstat(path).catch((e) => {
          if (e.code !== "ENOENT") throw e
        })
        if (previous) {
          if (!previous.isFile() || previous.nlink !== 1)
            throw new Problem("暂存文件异常", 409)
          await unlink(path)
        }
        staged.push(path)
      }
      await writeFile(path, bytes, { flag: "wx" })
        .then(() => {
          if (!managed) s.created?.add(path)
        })
        .catch(async (e) => {
          if (e.code !== "EEXIST" || digest(await readFile(path)) !== sha256)
            throw e
        })
      const row = {
        libraryId: "",
        path,
        relPath: name,
        name,
        kind: mime.startsWith("video/") ? "video" : "image",
        mime,
        sha256,
        status: "available",
      }
      if (!managed) out.set(sha256, row)
      else sources.push(row)
    }
    const groups = new Map<string, Asset[]>()
    for (const asset of sources) {
      const folder = pending.get(asset.sha256!)?.folder
      const scope =
        s.managedScope && folder
          ? s.managedScope + "/" + folder
          : s.managedScope
      const group = groups.get(scope) || []
      group.push(asset)
      groups.set(scope, group)
    }
    for (const [scope, group] of groups) {
      for (let i = 0; i < group.length; i += 128) {
        const chunk = group.slice(i, i + 128)
        const items = chunk.map((a) => ({ source: a.path }))
        const result = await cli<{ items: Asset[] }>(s, ["import"], {
          libraryId: s.library,
          scope,
          requestId:
            "image-" + digest(Buffer.from(JSON.stringify([scope, items]))),
          items,
        })
        for (const [index, file] of chunk.entries()) {
          const a = check(result.items[index], file.kind)
          if (a.sha256 !== file.sha256) throw new Problem("导入校验失败", 409)
          out.set(a.sha256!, a)
        }
      }
    }
    complete = true
  } finally {
    if (stage) {
      try {
        for (const path of staged) await unlink(path).catch(() => {})
        await rmdir(dir).catch(() => {})
      } finally {
        stage.finish(complete)
      }
    }
  }
  return out
}

export async function upload(s: Settings, bytes: Buffer, mime: string) {
  const key = digest(bytes)
  return (await uploadMany(s, new Map([[key, { bytes, mime }]]))).get(key)!
}

export async function rollbackFiles(db: DatabaseSync, s: Settings) {
  for (const file of s.created ?? []) {
    const id = file.slice(file.lastIndexOf(sep) + 1).split(".")[0]
    if (
      !db
        .prepare("SELECT 1 FROM media_assets WHERE checksum=? AND library=''")
        .get(id) &&
      (await realpath(file).catch(() => "")) === file &&
      digest(await readFile(file)) === id
    )
      await unlink(file)
  }
}

export async function cleanLocal(db: DatabaseSync, s: Settings, ids: string[]) {
  const base = join(s.directory, "files")
  const kept: string[] = []
  for (const id of new Set(ids)) {
    const row = db
      .prepare(
        "SELECT data FROM media_assets WHERE id=? AND library='' AND NOT EXISTS(SELECT 1 FROM links WHERE asset=?)"
      )
      .get(id, id)
    if (!row) continue
    const a = JSON.parse(String(row.data)) as Stored
    if (
      a.mode !== "managed" ||
      a.libraryId ||
      !a.sha256 ||
      !["jpg", "png", "webp", "mp4", "webm", "mov"].some(
        (ext) => a.path === join(base, a.sha256 + "." + ext)
      )
    )
      continue
    try {
      if ((await realpath(base)) !== base) throw Error()
      const info = await lstat(a.path)
      if (
        !info.isFile() ||
        info.nlink !== 1 ||
        (await realpath(a.path)) !== a.path
      )
        throw Error()
      await original(a)
      await unlink(a.path)
      db.prepare("DELETE FROM media_assets WHERE id=? AND library=''").run(id)
    } catch {
      kept.push(a.name)
    }
  }
  return kept
}
