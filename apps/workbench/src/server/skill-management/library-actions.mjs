import {
  cp,
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
} from "node:fs/promises"
import { dirname, isAbsolute, join } from "node:path"
import { randomUUID } from "node:crypto"
import { replaceJson } from "@moon/workbench-shared/atomic-file.mjs"
import { compareTrees, manifest } from "./package-tree.mjs"

const read = (path) => readFile(path, "utf8").then(JSON.parse)
const stat = (path) =>
  lstat(path).catch((e) => {
    if (e.code !== "ENOENT") throw e
  })
export function libraryActions(directory, projects, external) {
  const records = join(directory, "library-actions")
  const file = (id) => join(records, id + ".json")
  async function row(id, signal) {
    const data = await projects.catalog(signal)
    const externalItem = id.startsWith("external--")
    const issue = externalItem ? data.externalError : data.authoredError
    if (issue) throw new Error(issue)
    return (externalItem ? data.external : data.authored).find(
      (item) => item.id === id
    )
  }
  async function usage(id, signal) {
    const projectsList = await projects.installations({}, signal)
    const bindings = await projects.bindings(id)
    if (
      bindings.some(
        (b) =>
          !projectsList.some((p) =>
            p.items.some((item) => item.path === b.target)
          )
      )
    )
      throw new Error("有未能定位的历史绑定，请先核对项目安装位置。")
    return projectsList.flatMap((p) =>
      p.items
        .filter((item) => item.libraryId === id)
        .map((item) => ({ ...item, projectId: p.projectId }))
    )
  }
  async function preview({ id, action, directory }, signal) {
    const item = await row(id, signal)
    if (!item) throw Object.assign(new Error("库条目不存在。"), { status: 404 })
    const previewId = randomUUID()
    const affected = action === "delete" ? await usage(id, signal) : []
    let destination = ""
    if (action === "export") {
      if (!directory || !isAbsolute(directory))
        throw new Error("请输入已存在的导出父目录绝对路径。")
      destination = join(await realpath(directory), item.slug)
      if (await stat(destination)) throw new Error("导出位置已有同名目录。")
    }
    const version = id.startsWith("external--")
      ? item.revision
      : (await projects.authoredService()).getSkillDetail(id).skill.revision
    const plan = {
      previewId,
      id,
      action,
      version,
      destination,
      affected,
      time: new Date().toISOString(),
      outcome: "pending",
      reason: "",
      links: {},
    }
    await replaceJson(file(previewId), plan)
    return {
      previewId,
      diff: [
        action === "export"
          ? "导出 " +
            item.name +
            (id.startsWith("external--")
              ? " · 外部库当前内容"
              : " · 当前草稿") +
            "（不覆盖同名目录）"
          : "删除 " + item.name + " 及已列出的项目链接",
        destination,
        ...affected.map((item) => item.path + " · " + item.state),
      ]
        .filter(Boolean)
        .join("\n"),
    }
  }
  async function apply({ previewId }, signal) {
    const path = file(previewId)
    const plan = await read(path)
    if (plan.outcome === "written")
      return { outcome: plan.outcome, reason: plan.reason }
    if (!plan.started && Date.now() - Date.parse(plan.time) > 1800000)
      throw new Error("操作预览已过期。")
    const item = await row(plan.id, signal)
    const externalItem = plan.id.startsWith("external--")
    if (!item && !(plan.removing && plan.action === "delete"))
      throw new Error("条目已发生变化。")
    if (item) {
      const version = externalItem
        ? item.revision
        : (await projects.authoredService()).getSkillDetail(item.id).skill
            .revision
      if (version !== plan.version)
        throw new Error("条目版本已变化，请重新预览。")
    }
    plan.started = true
    await replaceJson(path, plan)
    if (plan.action === "export") {
      const dest = plan.destination
      if (!(await stat(dest))) {
        const work = await mkdtemp(join(dirname(dest), ".moon-export-"))
        try {
          const stage = join(work, item.slug)
          if (externalItem) {
            await manifest(item.source, signal)
            await cp(item.source, stage, { recursive: true })
            if ((await compareTrees(item.source, stage, signal)).length)
              throw new Error("导出期间原包已变化。")
          } else {
            await (
              await projects.authoredService()
            ).exportSkillDirectory(item.id, {
              targetDir: work,
              versionNumber: 0,
              revision: plan.version,
            })
          }
          const info = await lstat(stage, { bigint: true })
          plan.exportIdentity = [info.dev, info.ino].join(":")
          await replaceJson(path, plan)
          if (await stat(dest)) throw new Error("导出位置已被占用。")
          await rename(stage, dest)
        } finally {
          await rm(work, { force: true, recursive: true })
        }
      }
      const info = await lstat(dest, { bigint: true })
      if ([info.dev, info.ino].join(":") !== plan.exportIdentity)
        throw new Error("导出位置已变化。")
      plan.reason = dest
    } else {
      const current = await usage(plan.id, signal)
      for (const pos of current) {
        if (
          !plan.affected.some(
            (old) => old.path === pos.path && old.state === pos.state
          )
        )
          throw new Error("安装状态已变化，请重新预览。")
        if (!["sharedLink", "source"].includes(pos.state))
          throw new Error("请先处理实体副本或异常绑定：" + pos.path)
      }
      const links = plan.affected.filter((p) => p.state === "sharedLink")
      plan.completed ??= []
      for (const pos of links) {
        if (plan.completed.includes(pos.path)) {
          if (current.some((item) => item.path === pos.path))
            throw new Error("项目重新建立了关联，请重新预览。")
          continue
        }
        let token = plan.links[pos.path]
        if (!token) {
          token = (
            await projects.prepare(
              {
                projectId: pos.projectId,
                libraryId: plan.id,
                location: pos.location,
                mode: "unlink",
              },
              signal
            )
          ).previewId
          plan.links[pos.path] = token
          await replaceJson(path, plan)
        }
        await projects.apply(token, signal)
        plan.completed.push(pos.path)
        plan.reason =
          "已解除 " +
          plan.completed.length +
          "/" +
          links.length +
          " 个链接。已处理：" +
          plan.completed.join("、") +
          "。待处理：" +
          links
            .filter((l) => !plan.completed.includes(l.path))
            .map((l) => l.path)
            .join("、")
        await replaceJson(path, plan)
      }
      plan.removing = true
      await replaceJson(path, plan)
      if (item) {
        if (externalItem) await external.remove(item.id, previewId)
        else
          (await projects.authoredService()).deleteSkill(item.id, plan.version)
      }
      await projects.forget(plan.id)
      plan.reason = "已删除库条目"
    }
    plan.outcome = "written"
    await replaceJson(path, plan)
    return { outcome: plan.outcome, reason: plan.reason }
  }
  async function activity() {
    const rows = await external.activity()
    for (const dir of [
      records,
      join(directory, "project-skills", "operations"),
    ]) {
      const names = await readdir(dir).catch((e) => {
        if (e.code === "ENOENT") return []
        throw e
      })
      for (const name of names.filter((n) => /^[a-f0-9-]{36}\.json$/.test(n))) {
        const doc = await read(join(dir, name))
        rows.push({
          id: name.slice(0, -5),
          time: doc.time || new Date(doc.expiresAt - 1800000).toISOString(),
          action: doc.action || doc.mode,
          entry: doc.id || doc.libraryId,
          target: doc.destination || doc.target || "",
          resumable:
            dir === records && doc.started && doc.outcome === "pending",
          outcome: doc.outcome,
          reason:
            doc.action === "delete" && doc.started && doc.outcome === "pending"
              ? (doc.reason || "尚无已确认解除的链接") +
                "。" +
                ((await row(doc.id))
                  ? "库条目仍存在"
                  : "库条目已移除，登记待核对")
              : doc.reason || "",
        })
      }
    }
    return rows.sort((a, b) => b.time.localeCompare(a.time))
  }
  return { preview, apply, activity }
}
