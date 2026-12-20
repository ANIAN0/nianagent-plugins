import {
  mkdir,
  realpath,
  rm,
  writeFile,
  readFile,
  readdir,
  lstat,
  rename,
  mkdtemp,
} from "node:fs/promises"
import { dirname, join } from "node:path"
import { createHash } from "node:crypto"
import lockfile from "proper-lockfile"
import { withAcquiredLock } from "@moon/workbench-shared/atomic-file.mjs"
import { buildManifest, assertPortableName } from "./storage.mjs"

async function inspect(path) {
  return lstat(path, { bigint: true }).catch((error) => {
    if (error.code !== "ENOENT") throw error
    return null
  })
}

// Include empty directories and links without traversing link targets.
async function fingerprint(path) {
  const hash = createHash("sha256")
  async function visit(file) {
    const stat = await inspect(file)
    if (!stat) throw new Error("导出目录发生变化，请重试。")
    hash.update(
      JSON.stringify([
        file.slice(path.length),
        String(stat.dev),
        String(stat.ino),
        String(stat.size),
        String(stat.mtimeNs),
      ])
    )
    if (stat.isDirectory() && !stat.isSymbolicLink())
      for (const child of (await readdir(file)).sort())
        await visit(join(file, child))
  }
  if (!(await inspect(path))) return null
  await visit(path)
  return hash.digest("hex")
}

export async function exportSkillSnapshot(baseDir, slug, compiledMd, assets) {
  assertPortableName(slug)
  const files = buildManifest(compiledMd, assets)
  await mkdir(baseDir, { recursive: true })
  const parent = await realpath(baseDir)
  const skillDir = join(parent, slug)
  const release = await lockfile.lock(skillDir, {
    realpath: false,
    lockfilePath: join(parent, ".moon-export-" + slug + ".lock"),
  })
  return withAcquiredLock(release, async (committed) => {
    const prefix = ".moon-export-" + slug + "-"
    // A terminated process may have moved the previous directory aside.
    // Never erase or silently overwrite a stranded backup on the next run.
    for (const name of await readdir(parent, { withFileTypes: true })) {
      if (
        !name.isDirectory() ||
        !name.name.startsWith(prefix) ||
        name.name.length !== prefix.length + 6
      )
        continue
      const stranded = join(parent, name.name, "original")
      if (await inspect(stranded))
        throw new Error("上次导出保留了原目录，请先核对并移出备份：" + stranded)
    }
    const before = await fingerprint(skillDir)
    const work = await mkdtemp(join(parent, prefix))
    const stage = join(work, "new"),
      backup = join(work, "original")
    let preserve = false,
      cleanupPending = false
    try {
      await mkdir(stage)
      for (const [relPath, content] of files) {
        const file = join(stage, relPath)
        await mkdir(dirname(file), { recursive: true })
        await writeFile(file, content, { encoding: "utf8", flag: "wx" })
        if ((await readFile(file, "utf8")) !== content)
          throw new Error("导出校验失败：" + relPath)
      }
      if (
        (await realpath(baseDir)) !== parent ||
        (await fingerprint(skillDir)) !== before
      )
        throw new Error("导出期间目标已变化，请核对后重试。")
      if (before) {
        await rename(skillDir, backup)
        preserve = true
      }
      try {
        if (await inspect(skillDir))
          throw new Error("目标位置已被其他操作占用。")
        await rename(stage, skillDir)
      } catch (error) {
        if (preserve) {
          try {
            if (await inspect(skillDir)) throw error
            await rename(backup, skillDir)
            preserve = false
          } catch {
            throw new Error("导出中断，请核对目标。原内容已保留在 " + backup, {
              cause: error,
            })
          }
        }
        throw error
      }
      committed()
      preserve = Boolean(
        before && (await fingerprint(backup).catch(() => null)) !== before
      )
    } finally {
      if (!preserve)
        await rm(work, { recursive: true, force: true }).catch(() => {
          cleanupPending = true
        })
    }
    return {
      skillDir,
      writtenFiles: [...files.keys()],
      cleanupPending: cleanupPending || preserve,
      backupPath: preserve ? backup : cleanupPending ? work : "",
    }
  })
}
