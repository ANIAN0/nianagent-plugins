import { readFile } from "node:fs/promises"
import { join } from "node:path"

export const workbenchAppPath = "apps/workbench"
export const packagedReleaseFile = "workbench/release-id"
export const activeReleaseFile = "workbench/current"

export function workbenchReleasePath(buildId) {
  if (!/^[A-Za-z0-9_-]{16}$/.test(buildId))
    throw new Error("无效的工作台构建标识")
  return `workbench/r-${buildId}`
}

export async function readWorkbenchRelease(root, marker) {
  const buildId = (await readFile(join(root, marker), "utf8")).trim()
  const directory = workbenchReleasePath(buildId)
  const actual = await readFile(join(root, directory, ".next/BUILD_ID"), "utf8")
  if (buildId !== actual.trim())
    throw new Error("工作台构建标识与安装目录不一致")
  return { buildId, directory }
}
