import { readFile } from "node:fs/promises"
import { replaceJson } from "../atomic-file.mjs"

/** 读取带兜底的 JSON 配置文件：缺失返回 fallback，损坏抛出保留原文的中文错误。 */
export async function readSavedJson(file, fallback, label) {
  try {
    return JSON.parse(await readFile(file, "utf8"))
  } catch (error) {
    if (error.code === "ENOENT") return fallback
    throw new Error(`${label}配置无法读取，原文件已保留。`, { cause: error })
  }
}

export function createJsonStore({ file, fallback, validate, label }) {
  function checked(value) {
    if (validate && validate(value) === false)
      throw new Error(label + "数据格式无效。")
    return value
  }
  return {
    async read() {
      return checked(await readSavedJson(file, fallback, label))
    },
    write(value, options) {
      return replaceJson(file, checked(value), options)
    },
  }
}
