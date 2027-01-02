import { mkdir, readFile, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

export async function registerDevelopment(identity, token) {
  if (!/^workbench-dev-[a-f0-9]{32}$/.test(identity) || !token) {
    throw new Error("工作台开发实例信息无效")
  }
  const directory = join(homedir(), ".moon", "workbench-dev")
  const file = join(directory, `${identity}.key`)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  try {
    await writeFile(file, token, { flag: "wx", mode: 0o600 })
  } catch (error) {
    // Next can restart a worker while the managed session stays alive.
    if (error.code !== "EEXIST" || (await readFile(file, "utf8")) !== token) {
      throw error
    }
  }
  return file
}
