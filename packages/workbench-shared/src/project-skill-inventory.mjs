import { lstat, readdir, realpath } from "node:fs/promises"
import { join } from "node:path"

export async function inspectSkills(root, signal, sources) {
  const rows = []
  const problems = []
  for (const base of [".agents/skills", ".claude/skills"]) {
    const folder = join(root, base)
    let entries
    try {
      entries = await readdir(folder, { withFileTypes: true })
    } catch (error) {
      if (error.code !== "ENOENT") problems.push(base + " 无法读取")
      continue
    }
    for (const entry of entries) {
      signal?.throwIfAborted()
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      const path = join(folder, entry.name)
      let canonical = path
      let state = entry.isSymbolicLink() ? "unknownLink" : "local"
      try {
        canonical = await realpath(path)
        if (sources.has(canonical))
          state = entry.isSymbolicLink() ? "sharedLink" : "source"
        const file = await lstat(join(canonical, "SKILL.md")).catch((error) => {
          if (error.code !== "ENOENT") throw error
        })
        if (!file?.isFile()) state = "missingManifest"
      } catch (error) {
        state = error.code === "ENOENT" ? "broken" : "unreadable"
      }
      rows.push({
        name: entry.name,
        path,
        state,
        resolved: canonical,
        location: base,
      })
    }
  }
  return { items: rows, error: problems.join("；") }
}
