import {
  cp,
  rm,
  mkdtemp,
  lstat,
  mkdir,
  realpath,
  rename,
  symlink,
  readFile,
} from "node:fs/promises"
import { dirname, isAbsolute, join, relative, sep } from "node:path"
import { randomUUID } from "node:crypto"
import { manifest, compareTrees } from "./package-tree.mjs"
import { replaceJson } from "@moon/workbench-shared/atomic-file.mjs"

const info = async (path) =>
  lstat(path, { bigint: true }).catch((error) => {
    if (error.code !== "ENOENT") throw error
  })
const identity = (stat) => stat && [stat.dev, stat.ino].join(":")
const contains = (a, b) => {
  const path = relative(a, b)
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep)
}
export function libraryLocation(directory, root) {
  const journal = join(directory, "library-location.json")
  const read = () =>
    readFile(journal, "utf8")
      .then(JSON.parse)
      .catch((error) => {
        if (error.code !== "ENOENT") throw error
      })
  async function recover() {
    const plan = await read()
    if (plan?.state !== "moving") return
    const destination = await info(plan.destination)
    const source = await info(plan.source)
    if (plan.staged && !destination) {
      if (identity(await info(plan.staged)) !== plan.stagedIdentity)
        throw new Error("迁移暂存目录已变化。")
      await rename(plan.staged, plan.destination)
      return recover()
    }
    if (identity(source) === plan.identity && !destination) {
      await replaceJson(journal, { ...plan, state: "preview" })
      return
    }
    if (identity(destination) !== (plan.stagedIdentity || plan.identity))
      throw new Error("库目录移动中断，请核对来源与目标。")
    if (plan.staged && identity(source) === plan.identity) {
      if ((await compareTrees(plan.source, plan.destination)).length) {
        await replaceJson(journal, { ...plan, state: "cancelled" })
        throw new Error("原库在复制期间已变化，已保留原库与目标副本。")
      }
      await rename(plan.source, plan.backup)
      return recover()
    }
    if (!source)
      await symlink(
        plan.destination,
        plan.source,
        process.platform === "win32" ? "junction" : "dir"
      )
    if ((await realpath(root)) !== plan.destination)
      throw new Error("库目录指向与迁移记录不符。")
    if (plan.backup && identity(await info(plan.backup)) === plan.identity) {
      if (!(await compareTrees(plan.backup, plan.destination)).length)
        await rm(plan.backup, { recursive: true })
      else plan.reason = "检测到原目录改动，已保留：" + plan.backup
    }
    await replaceJson(journal, { ...plan, state: "written" })
  }
  async function preview({ destination }, bindings) {
    if (!isAbsolute(destination)) throw new Error("请输入新目录的绝对路径。")
    await mkdir(root, { recursive: true })
    const source = await realpath(root)
    const parent = await realpath(dirname(destination))
    if (
      parent !== dirname(destination) ||
      contains(source, destination) ||
      contains(destination, source) ||
      contains(root, destination) ||
      contains(destination, root)
    )
      throw new Error("目标须为独立的新目录，且父目录不能改向。")
    if (await info(destination))
      throw new Error("目标目录已存在，请选择未占用的新路径。")
    const st = await info(source),
      host = await info(parent)

    const plan = {
      previewId: randomUUID(),
      source,
      destination,
      identity: identity(st),
      differentVolume: st.dev !== host.dev,
      state: "preview",
      affected: bindings,
      expires: Date.now() + 1800000,
    }
    await replaceJson(journal, plan)
    return {
      previewId: plan.previewId,
      diff: [source + " → " + destination, ...bindings].join("\n"),
    }
  }
  async function apply({ previewId }, bindings) {
    const plan = await read()
    if (!plan || plan.previewId !== previewId)
      throw new Error("请重新预览目录变更。")
    if (plan.state === "written")
      return { outcome: "written", reason: plan.reason || plan.destination }
    if (
      plan.expires < Date.now() ||
      JSON.stringify(bindings) !== JSON.stringify(plan.affected) ||
      (await realpath(root)) !== plan.source ||
      identity(await info(plan.source)) !== plan.identity ||
      (await info(plan.destination)) ||
      (await realpath(dirname(plan.destination))) !== dirname(plan.destination)
    )
      throw new Error("库目录或绑定已变化，请重新预览。")
    if (plan.state !== "preview") throw new Error("请重新预览迁移。")
    if (plan.differentVolume) {
      await manifest(plan.source)
      const staged = await mkdtemp(
        join(dirname(plan.destination), ".moon-library-")
      )
      try {
        await cp(plan.source, staged, { recursive: true })
        if ((await compareTrees(plan.source, staged)).length)
          throw new Error("复制期间库内容变化。")
        plan.staged = staged
        plan.stagedIdentity = identity(await info(staged))
        plan.backup = join(dirname(plan.source), ".moon-library-" + previewId)
        if (await info(plan.backup)) throw new Error("迁移备份路径被占用。")
        await replaceJson(journal, { ...plan, state: "moving" })
      } catch (error) {
        await rm(staged, { recursive: true, force: true })
        throw error
      }
    } else {
      await replaceJson(journal, { ...plan, state: "moving" })
      await rename(plan.source, plan.destination)
    }
    await recover()
    return { outcome: "written", reason: plan.reason || plan.destination }
  }
  return { recover, preview, apply }
}
