import { readFileSync } from "node:fs"
import { createHash, randomUUID } from "node:crypto"
import { workbenchDirectories } from "@moon/workbench-shared/workbench-settings.mjs"
import { basename, dirname, join, resolve } from "node:path"
import { workbenchPort } from "./workbench-port"

export function repoRoot(): string {
  if (process.env.MOON_REPO_ROOT) return resolve(process.env.MOON_REPO_ROOT)
  const cwd = process.cwd()
  if (basename(cwd) === "workbench") {
    return resolve(cwd, "../..")
  }
  return cwd
}

export function workbenchDataRoot() {
  return resolve(process.env.MOON_DATA_DIR || join(repoRoot(), ".dev", "moon", "data"))
}

export function connectionConfig() {
  return process.env.MOON_WORKBENCH_PLUGIN_CONFIG ||
    (process.env.MOON_WORKBENCH_DEV_ID
      ? join(workbenchDataRoot(), "plugins", "configuration.json")
      : undefined)
}

export function developmentEndpoint() {
  const config = connectionConfig()
  const token = process.env.MOON_WORKBENCH_LINK_TOKEN
  if (!config || !token || !process.env.MOON_WORKBENCH_DEV_ID) return
  const key = createHash("sha256").update(token).digest("hex")
  return join(dirname(config), "workbench-invitations", `rpc-${key}.json`)
}

export function runtimeFile() {
  const config = connectionConfig()
  if (!config) return
  let pid = Number(process.env.MOON_WORKBENCH_HOST_PID)
  const endpoint = developmentEndpoint()
  if (endpoint) {
    try {
      pid = JSON.parse(readFileSync(endpoint, "utf8")).pid
      if (!Number.isSafeInteger(pid) || pid <= 0) return
      process.kill(pid, 0)
    } catch (error) {
      if (["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) return
      throw error
    }
  }
  if (Number.isSafeInteger(pid) && pid > 0)
    return join(dirname(config), "workbench-invitations", `runtime-${pid}.json`)
}

export function hostRuntime(): { directories: Record<string, string>; guard: string } | undefined {
  const file = runtimeFile()
  if (file) return JSON.parse(readFileSync(file, "utf8"))
}

export function getSharedCore() {
  const root = workbenchDataRoot()
  const dirs = workbenchDirectories(join(root, "plugins"))
  const current = hostRuntime()?.directories
  const skillPath = resolve(current?.skills || process.env.MOON_SKILLS_DATA_DIR || dirs.skills)
  const conventional = basename(skillPath) === "skill-workbench" && basename(dirname(skillPath)) === "plugins"
  return {
    port: workbenchPort(),
    projectDataRoot: process.env.MOON_PROJECT_DATA_DIR || process.env.MOON_DATA_DIR ||
      (conventional ? dirname(dirname(skillPath)) : undefined),
    dataDirs: {
      notes: resolve(current?.notes || process.env.MOON_NOTES_DATA_DIR || dirs.notes),
      skills: skillPath,
      sessions: resolve(current?.sessions || process.env.MOON_SESSIONS_DATA_DIR || dirs.sessions),
    },
    moonConversationsDir: resolve(
      process.env.MOON_CONVERSATIONS_DIR || join(root, "conversations")
    ),
  }
}

// A desktop link is bound to the process whose data directories the host verified.
export function matchesWorkbenchProcess(expected?: string | string[] | null) {
  return expected == null || expected === String(process.pid)
}

export function newTraceId(): string {
  return randomUUID()
}

// A linked development server survives host switches. Retire the old store
// before opening another directory, even when several requests arrive together.
type Disposable = { close(): void | Promise<void> }
const cache = globalThis as typeof globalThis & {
  moonStores?: Map<string, { directory: string; ready: Promise<Disposable> }>
}
export function directoryRuntime<T extends Disposable>(
  module: "notes" | "skills" | "sessions",
  create: (core: ReturnType<typeof getSharedCore>) => Promise<T>
): Promise<T> {
  const core = getSharedCore()
  const directory = core.dataDirs[module]
  const stores = (cache.moonStores ??= new Map<string, { directory: string; ready: Promise<Disposable> }>())
  const old = stores.get(module)
  if (old?.directory === directory) return old.ready as Promise<T>
  const ready = (async () => {
    const previous = await old?.ready.catch(() => undefined)
    await previous?.close()
    return create(core)
  })()
  stores.set(module, { directory, ready })
  ready.catch(() => {
    if (stores.get(module)?.ready === ready) stores.delete(module)
  })
  return ready
}
