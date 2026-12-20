import { dirname } from "node:path"
import {
  checkSkillIdentity,
  withLibrary,
} from "../skill-management/library-lock.mjs"
import { externalLibrary } from "../skill-management/external-library.mjs"
import { SkillWorkbenchStore } from "./storage.mjs"
import { createSkillService } from "./service.mjs"
import { buildSharedTools } from "./tools.mjs"

export { SkillStoreError } from "./storage.mjs"

export async function openSkillDomain(directory, changed) {
  const store = new SkillWorkbenchStore(directory)
  await store.open()
  const base = createSkillService(store, { changed })
  const root = dirname(directory)
  const external = externalLibrary(root, async () => base)
  const service = {
    ...base,
    createSkill: (input) =>
      withLibrary(root, async () => {
        checkSkillIdentity(input, base.listSkills(), await external.list())
        return base.createSkill(input)
      }),
    updateSkillMeta: (id, input) =>
      withLibrary(root, async () => {
        if (input.name !== undefined)
          checkSkillIdentity(
            { name: input.name },
            base.listSkills(),
            await external.list(),
            id
          )
        return base.updateSkillMeta(id, input)
      }),
  }
  const toolsByName = new Map(
    buildSharedTools(service).map((tool) => [tool.name, tool])
  )
  return { service, toolsByName, close: () => store.close() }
}
