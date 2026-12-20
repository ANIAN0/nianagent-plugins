import { Zip, ZipPassThrough } from "fflate"
// Feed one item at a time. Browser Blob storage holds finished chunks.
export function archive() {
  const parts: Blob[] = []
  let size = 0,
    count = 0,
    done = false
  const writer = new Zip((error, data, last) => {
    if (error) throw error
    size += data.byteLength
    if (size >= 0xffff0000) throw Error("超过 ZIP 容量，请分批导出")
    parts.push(new Blob([new Uint8Array(data)]))
    done = last
  })
  return {
    add(path: string, bytes: Uint8Array) {
      if (++count >= 65535) throw Error("文件过多，请分批导出")
      const entry = new ZipPassThrough(path)
      writer.add(entry)
      entry.push(bytes, true)
    },
    finish() {
      writer.end()
      if (!done) throw Error("打包未完成")
      return new Blob(parts, { type: "application/zip" })
    },
  }
}
