import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import lockfile from "proper-lockfile"
import { withAcquiredLock } from "@moon/workbench-shared/atomic-file.mjs"

const imports = (globalThis.__moonImageImports ??= new Map())

// Share one lookup/import across routes. Separate processes recheck the library
// after the previous owner of this batch finishes cleaning its staging files.
/**
 * @template T
 * @param {string} base
 * @param {string} key
 * @param {() => Promise<T>} action
 * @returns {Promise<T>}
 */
export function shareImport(base, key, action) {
  const path = join(base, key)
  const current = imports.get(path)
  if (current) return current
  const task = (async () => {
    await mkdir(base, { recursive: true })
    const release = await lockfile.lock(path, {
      realpath: false,
      retries: { retries: 600, minTimeout: 50, maxTimeout: 500 },
    })
    return withAcquiredLock(release, action)
  })().finally(() => imports.delete(path))
  imports.set(path, task)
  return task
}
