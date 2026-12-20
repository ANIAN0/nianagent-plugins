import {
  mkdir,
  realpath,
  rm,
  rmdir,
  writeFile,
  readFile,
  readdir,
  lstat,
  rename,
  mkdtemp,
} from "node:fs/promises"
import { dirname, join } from "node:path"
import lockfile from "proper-lockfile"
import { withAcquiredLock } from "@moon/workbench-shared/atomic-file.mjs"
import { buildManifest, assertPortableName } from "./storage.mjs"

async function inspect(path) {
  return lstat(path, { bigint: true }).catch((error) => {
    if (error.code !== "ENOENT") throw error
    return null
  })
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
    // An interrupted rename may have left the only original in the workspace.
    for (const entry of await readdir(parent, { withFileTypes: true })) {
      if (
        !entry.isDirectory() ||
        !entry.name.startsWith(prefix) ||
        entry.name.length !== prefix.length + 6
      )
        continue
      const leftover = join(parent, entry.name)
      const original = join(leftover, "original")
      if (await inspect(original)) {
        // Never replace a newer export or discard a backup retained for recovery.
        if (await inspect(skillDir)) continue
        await rename(original, skillDir)
      }
      // Only remove our staging tree. Leave unrelated contents untouched.
      await rm(join(leftover, "new"), { recursive: true, force: true }).catch(() => {})
      await rmdir(leftover).catch(() => {})
    }
    const work = await mkdtemp(join(parent, prefix))
    const stage = join(work, "new"),
      backup = join(work, "original")
    let movedToBackup = false,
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
      if ((await realpath(baseDir)) !== parent)
        throw new Error("导出期间目标目录发生变化，请重试。")
      if (await inspect(skillDir)) {
        await rename(skillDir, backup)
        movedToBackup = true
      }
      try {
        await rename(stage, skillDir)
      } catch (error) {
        if (movedToBackup) {
          try {
            if (await inspect(skillDir)) throw error
            await rename(backup, skillDir)
            movedToBackup = false
          } catch {
            throw new Error("导出中断，请核对目标。原内容已保留在 " + backup, {
              cause: error,
            })
          }
        }
        throw error
      }
      committed()
      movedToBackup = false
    } finally {
      if (!movedToBackup)
        await rm(work, { recursive: true, force: true }).catch(() => {
          cleanupPending = true
        })
    }
    return {
      skillDir,
      writtenFiles: [...files.keys()],
      cleanupPending,
      backupPath: cleanupPending ? work : "",
    }
  })
}
