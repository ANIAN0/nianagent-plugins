import { join } from "node:path"
import { mkdir } from "node:fs/promises"
import lockfile from "proper-lockfile"
import { withAcquiredLock } from "@moon/workbench-shared/atomic-file.mjs"
import { libraryLocation } from "./library-location.mjs"
import { SkillStoreError } from "../skills/storage.mjs"

export async function withLibrary(directory, action) {
  await mkdir(directory, { recursive: true })
  const unlock = await lockfile.lock(join(directory, "library-access"), {
    realpath: false,
    retries: { retries: 30, minTimeout: 50, maxTimeout: 200 },
  })
  return withAcquiredLock(unlock, async () => {
    await libraryLocation(directory, join(directory, "library")).recover()
    return action()
  })
}

const key = (value) =>
  String(value ?? "")
    .trim()
    .normalize("NFKC")
    .toLowerCase()
export function checkSkillIdentity(input, authored, external, self) {
  for (const [source, rows] of [
    ["自建库", authored],
    ["外部库", external],
  ]) {
    for (const row of rows) {
      if (self && row.id === self) continue
      for (const field of ["name", "slug"]) {
        if (!key(input[field]) || key(input[field]) !== key(row[field]))
          continue
        throw new SkillStoreError(
          "CONFLICT",
          (field === "name" ? "名称" : "安装标识") +
            "已被" +
            source +
            "中的「" +
            row.name +
            "」占用（" +
            (row.origin || row.slug) +
            "）。",
          409
        )
      }
    }
  }
}
