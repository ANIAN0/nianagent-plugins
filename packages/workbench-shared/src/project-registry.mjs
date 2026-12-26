import lockfile from "proper-lockfile"
import {
  createProjectRegistry as createSharedProjectRegistry,
  readRegisteredProjects,
} from "@moon/plugin-sdk/project-registry"
import { replaceJson, withAcquiredLock } from "./atomic-file.mjs"

export { readRegisteredProjects }

export function createProjectRegistry(directory, workspaces) {
  return createSharedProjectRegistry(directory, workspaces, {
    lock: lockfile.lock,
    replaceJson,
    withAcquiredLock,
  })
}
