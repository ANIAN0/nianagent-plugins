import { mkdir, writeFile, rm } from "node:fs/promises"
import { dirname, join } from "node:path"

function validPart(name) {
  return (
    typeof name === "string" &&
    name.length &&
    name !== "." &&
    name !== ".." &&
    !/[<>:"/\\|?*\x00-\x1f]/.test(name) &&
    !/[. ]$/.test(name) &&
    !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)
  )
}
async function fetchBytes(url, limit, signal) {
  const timeout = AbortSignal.timeout(20000)
  const response = await fetch(url, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (!response.ok)
    throw Object.assign(new Error("skills.sh 返回 HTTP " + response.status), {
      status: response.status,
    })
  let size = 0
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit) throw new Error("Pack 文件超过读取上限。")
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
export async function fetchPack(origin, base, signal) {
  let index, prefix
  for (const path of [".well-known/agent-skills", ".well-known/skills"]) {
    prefix = origin.replace(/\/$/, "") + "/" + path + "/"
    try {
      index = JSON.parse(
        await fetchBytes(prefix + "index.json", 1024 * 1024, signal)
      )
      break
    } catch (e) {
      if (e.status !== 404) throw e
    }
  }
  if (!Array.isArray(index?.skills) || index.skills.length > 500)
    throw new Error("未能读取此 Pack 的成员目录。")
  const issues = []
  const seen = new Set()
  let remaining = 64 * 1024 * 1024
  for (const item of index.skills) {
    const name = item.name
    if (
      !/^[a-z0-9_-]{1,128}$/i.test(name) ||
      !validPart(name) ||
      seen.has(name.toLowerCase())
    ) {
      issues.push("无效或重复的 Pack 成员名：" + String(name))
      continue
    }
    seen.add(name.toLowerCase())
    const dir = join(base, name)
    try {
      if (
        !Array.isArray(item.files) ||
        !item.files.includes("SKILL.md") ||
        item.files.length > 1000
      )
        throw new Error("缺少可读取的原包文件清单。")
      for (const file of item.files) {
        const parts = file.split("/")
        if (!parts.every(validPart)) throw new Error("文件路径无效。")
        const data = await fetchBytes(
          prefix +
            encodeURIComponent(name) +
            "/" +
            parts.map(encodeURIComponent).join("/"),
          Math.min(remaining, 4 * 1024 * 1024),
          signal
        )
        remaining -= data.length
        const target = join(dir, ...parts)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, data, { flag: "wx" })
      }
    } catch (e) {
      await rm(dir, { recursive: true, force: true })
      signal?.throwIfAborted()
      issues.push(name + " · " + e.message)
    }
  }
  return issues
}
