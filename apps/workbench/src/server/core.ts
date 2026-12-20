import { randomUUID } from "node:crypto"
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

export function getSharedCore() {
  const root = workbenchDataRoot()
  const dirs = workbenchDirectories(join(root, "plugins"))
  const skillPath = resolve(process.env.MOON_SKILLS_DATA_DIR || dirs.skills)
  const conventional = basename(skillPath) === "skill-workbench" && basename(dirname(skillPath)) === "plugins"
  return {
    port: workbenchPort(),
    projectDataRoot: process.env.MOON_PROJECT_DATA_DIR || process.env.MOON_DATA_DIR ||
      (conventional ? dirname(dirname(skillPath)) : undefined),
    dataDirs: {
      notes: resolve(process.env.MOON_NOTES_DATA_DIR || dirs.notes),
      skills: skillPath,
      sessions: resolve(process.env.MOON_SESSIONS_DATA_DIR || dirs.sessions),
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
