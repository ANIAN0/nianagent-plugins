import { readFile } from "node:fs/promises"
import { isAbsolute } from "node:path"

const identity = (path) =>
  process.platform === "win32" ? path.toLowerCase() : path

export async function readWorkspaceDocument(file) {
  let document
  try {
    document = JSON.parse(await readFile(file, "utf8"))
  } catch (error) {
    if (error.code === "ENOENT") return null
    throw new Error("工作区文件损坏或无法读取；原文件未覆盖。", {
      cause: error,
    })
  }
  const records = document?.items
  if (
    !(
      document?.version === 1 &&
      Array.isArray(records) &&
      records.every(
        (item) =>
          item &&
          typeof item.id === "string" &&
          /^[a-zA-Z0-9_-]{1,128}$/.test(item.id) &&
          typeof item.name === "string" &&
          !!item.name &&
          typeof item.path === "string" &&
          isAbsolute(item.path)
      ) &&
      new Set(records.map((item) => item.id)).size === records.length &&
      new Set(records.map((item) => identity(item.path))).size ===
        records.length &&
      (document.selectedId === null ||
        records.some((item) => item.id === document.selectedId))
    )
  )
    throw new Error("工作区文件结构损坏；原文件未覆盖。")
  return document
}
