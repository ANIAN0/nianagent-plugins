import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import {
  lstat,
  readFile,
  writeFile,
  readdir,
  mkdir,
  rmdir,
  rename,
  unlink,
  copyFile,
  link,
} from "node:fs/promises"
import { hash, identity, manifest, validBatch } from "./resources.mjs"

async function info(path) {
  try {
    return await lstat(path)
  } catch (e) {
    if (e.code !== "ENOENT") throw e
  }
}
async function bytes(file) {
  const stat = await lstat(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 * 1024 * 1024)
    throw new Error("批次文件异常：" + file)
  return readFile(file)
}
async function install(from, to) {
  try {
    await link(from, to)
  } catch (e) {
    if (
      ![
        "EPERM",
        "EACCES",
        "ENOSYS",
        "ENOTSUP",
        "EOPNOTSUPP",
        "EXDEV",
        "EINVAL",
      ].includes(e.code)
    )
      throw e
    await copyFile(from, to, constants.COPYFILE_EXCL)
  }
}
// Only a dead owner's unique marker may be removed. A new owner's marker prevents rmdir.
export async function acquire(dir) {
  const lock = join(dir, ".creator-export.lock")
  const marker = join(lock, process.pid + "-" + randomUUID())
  try {
    await mkdir(lock)
  } catch (e) {
    if (e.code !== "EEXIST") throw e
    const busy = new Error("作品正在导出或恢复，请稍后再试。")
    const stat = await lstat(lock)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw busy
    const names = await readdir(lock)
    if (!names.length && Date.now() - stat.mtimeMs < 30000) throw busy
    for (const name of names) {
      const pid = /^(\d+)-[a-f0-9-]{36}$/.exec(name)
      if (!pid) throw busy
      try {
        process.kill(Number(pid[1]), 0)
        throw busy
      } catch (err) {
        if (err.code !== "ESRCH") throw busy
      }
      await unlink(join(lock, name))
    }
    await rmdir(lock)
    await mkdir(lock)
  }
  try {
    await writeFile(marker, "", { flag: "wx" })
  } catch (e) {
    await rmdir(lock).catch(() => {})
    throw e
  }
  return async () => {
    await unlink(marker)
    await rmdir(lock)
  }
}
async function matches(file, digest) {
  const stat = await info(file)
  return (
    !!stat &&
    stat.isFile() &&
    stat.size <= 128 * 1024 * 1024 &&
    hash(await readFile(file)) === digest
  )
}
async function rollback(dir, stage) {
  const out = join(dir, "images")
  const { before, after, output, workspace } = JSON.parse(
    await bytes(join(stage, "pending.json"))
  )
  if ((await identity(out)) !== output || (await identity(stage)) !== workspace)
    throw new Error("输出或暂存目录已变化。")
  for (const entries of [before, after]) {
    if (!Array.isArray(entries) || (!entries.length && entries === after))
      throw new Error("恢复记录不完整。")
    if (!entries.length) continue
    const record = entries.at(-1)
    if (
      record?.name !== manifest ||
      !/^[a-f0-9]{64}$/.test(record.sha256) ||
      !validBatch(entries.slice(0, -1))
    )
      throw new Error("恢复记录无效。")
  }
  const allowed = new Set([
    "pending.json",
    ...after.map((x) => x.name),
    ...before.map((x) => "old-" + x.name),
  ])
  if ((await readdir(stage)).some((name) => !allowed.has(name)))
    throw new Error("备份含未知文件。")
  for (const x of after)
    if (!(await matches(join(stage, x.name), x.sha256)))
      throw new Error("新批次文件无法校验。")
  for (const x of before) {
    const backup = join(stage, "old-" + x.name)
    if (
      !(await matches(
        (await info(backup)) ? backup : join(out, x.name),
        x.sha256
      ))
    )
      throw new Error("旧批次已被修改。")
  }
  // An interrupted cleanup after committing the manifest is already a complete batch.
  let complete = after.length > 0
  for (const x of after)
    if (!(await matches(join(out, x.name), x.sha256))) complete = false
  if (complete && before.every((x) => after.some((y) => x.name === y.name)))
    return
  if (complete) {
    let moved = true
    for (const x of before)
      if (!(await info(join(stage, "old-" + x.name)))) moved = false
    if (moved) return
  }
  for (const x of after) {
    const file = join(out, x.name)
    if (!(await info(file))) continue
    const prior = before.find((y) => y.name === x.name)
    if (prior && (await matches(file, prior.sha256))) continue
    if (
      !(await matches(file, x.sha256)) ||
      !(await matches(join(stage, x.name), x.sha256))
    )
      throw new Error("输出已被外部修改：" + file)
    await unlink(file)
  }
  for (const x of before) {
    const file = join(out, x.name),
      backup = join(stage, "old-" + x.name)
    if (await matches(file, x.sha256)) continue
    if (!(await matches(backup, x.sha256))) throw new Error("备份无法校验。")
    await install(backup, file)
  }
}
export async function recover(dir) {
  for (const name of await readdir(dir)) {
    if (!/^\.creator-stage-[a-zA-Z0-9]{6}$/.test(name)) continue
    const stage = join(dir, name)
    await identity(stage)
    if (!(await info(join(stage, "pending.json")))) {
      if ((await readdir(stage)).some((x) => x.startsWith("old-")))
        throw new Error("发现旧批次备份，请人工核对：" + stage)
      continue
    }
    try {
      await rollback(dir, stage)
      const { before, after } = JSON.parse(
        await bytes(join(stage, "pending.json"))
      )
      await rename(join(stage, "pending.json"), join(stage, "finished.json"))
      for (const x of [
        ...after,
        ...before.map((x) => ({ ...x, name: "old-" + x.name })),
      ]) {
        const file = join(stage, x.name)
        if (await matches(file, x.sha256)) await unlink(file)
      }
      await unlink(join(stage, "finished.json"))
      await rmdir(stage)
    } catch {
      throw new Error("自动恢复受阻，请核对备份：" + stage)
    }
  }
}
export async function publish(dir, stage, items, replace, check) {
  const out = join(dir, "images")
  if (!(await info(out))) await mkdir(out)
  const output = await identity(out)
  const record = join(out, manifest)
  const before = []
  if (await info(record)) {
    if (!replace) throw new Error("已有导出版本，请明确确认替换。")
    const raw = await bytes(record)
    let old
    try {
      old = JSON.parse(raw)
    } catch {
      throw new Error("批次清单损坏，请核对 images/。")
    }
    if (!validBatch(old)) throw new Error("旧批次清单无效，请核对 images/。")
    for (const { name, sha256 } of old) {
      if (hash(await bytes(join(out, name))) !== sha256)
        throw new Error("原图已被编辑，取消替换：" + name)
      before.push({ name, sha256 })
    }
    before.push({ name: manifest, sha256: hash(raw) })
  }
  const data = JSON.stringify(items, null, 2)
  const after = [
    ...items.map(({ name, sha256 }) => ({ name, sha256 })),
    { name: manifest, sha256: hash(data) },
  ]
  for (const { name } of after)
    if (!before.some((x) => x.name === name) && (await info(join(out, name))))
      throw new Error("目标已存在，保留原文件：" + name)
  await writeFile(join(stage, manifest), data, { flag: "wx" })
  const pending = join(stage, "pending.json")
  await check()
  if ((await identity(out)) !== output) throw new Error("输出目录已变化。")
  await writeFile(
    pending,
    JSON.stringify({ before, after, output, workspace: await identity(stage) }),
    {
      flag: "wx",
    }
  )
  try {
    for (const { name, sha256 } of before) {
      const backup = join(stage, "old-" + name)
      await rename(join(out, name), backup)
      if (hash(await bytes(backup)) !== sha256)
        throw new Error("原图已变化：" + name)
    }
    for (const { name, sha256 } of after) {
      if ((await identity(out)) !== output) throw new Error("输出目录已替换。")
      await install(join(stage, name), join(out, name))
      if (!(await matches(join(out, name), sha256)))
        throw new Error("输出写入不完整：" + name)
    }
    await rename(pending, join(stage, "finished.json"))
  } catch (error) {
    try {
      await rollback(dir, stage)
    } catch {
      throw Object.assign(new Error("恢复受阻，请核对备份：" + stage), {
        retain: true,
      })
    }
    throw error
  }
  return items.map(({ name, width, height }) => ({
    path: join(out, name),
    width,
    height,
  }))
}
