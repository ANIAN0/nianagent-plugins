import { readFile, writeFile, mkdir, stat } from "node:fs/promises"
import { dirname, join } from "node:path"
import { unzipSync } from "fflate"

export const maxArchiveBytes = 64 * 1024 * 1024

export async function extractArchive(file, destination) {
  if ((await stat(file)).size > maxArchiveBytes) throw new Error("归档超过 64 MiB。")
  const seen = new Set()
  let total = 0
  const data = await readFile(file)
  if (data.length < 22) throw new Error("无效的 ZIP 归档。")
  const files = unzipSync(data, {
    filter({ name, originalSize, size }) {
      const parts = name.replace(/\/$/, "").split("/")
      if (
        parts.some(
          (part) =>
            !part ||
            part === "." ||
            part === ".." ||
            /[\\:<>|"?*\x00-\x1f]/.test(part) ||
            /[. ]$/.test(part) ||
            /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part) ||
            part === "__proto__"
        )
      )
        throw new Error("非法归档路径：" + name)
      const key = parts.join("/").normalize("NFC").toLowerCase()
      if (seen.has(key)) throw new Error("重复归档路径：" + name)
      seen.add(key)
      total += Math.max(originalSize, size)
      if (total > maxArchiveBytes || seen.size > 10000)
        throw new Error("超过归档展开上限。")
      return true
    },
  })
  for (const [name, bytes] of Object.entries(files)) {
    const path = join(destination, name)
    if (name.endsWith("/")) await mkdir(path, { recursive: true })
    else {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, bytes, { flag: "wx" })
    }
  }
}
