import { libraryActions } from "./library-actions.mjs"
import { libraryLocation } from "./library-location.mjs"
import { withLibrary } from "./library-lock.mjs"
import { skillWorkbenchOperations } from "@moon/workbench-shared/plugins/skill-workbench/contract.mjs"
import { skillCapabilityOperations } from "@moon/workbench-shared/plugins/skill-workbench/resource-contract.mjs"
import { createProjectSkills } from "./project-skills.mjs"
import { createSkillResourceResolver } from "./resource-resolver.mjs"
import { externalLibrary } from "./external-library.mjs"
import { createPluginStorage } from "@moon/workbench-shared/plugin-storage.mjs"
import { readRegisteredProjects } from "@moon/workbench-shared/project-registry.mjs"
import { readWorkspaceDocument } from "@moon/workbench-shared/workspace-document.mjs"
import Ajv from "ajv"
import { getSharedCore } from "../core"
import { getSkillsRuntime } from "../skills-runtime"

const validators = new Map()
const ajv = new Ajv({ ownProperties: true })
function createManagement() {
  const { dataDirs, projectDataRoot } = getSharedCore()
  const directory = dataDirs.skills
  const { storage } = createPluginStorage(directory)
  const authored = async () => (await getSkillsRuntime()).service
  const external = externalLibrary(directory, authored)
  const projects = createProjectSkills(
    directory,
    (signal) =>
      readRegisteredProjects(projectDataRoot, readWorkspaceDocument, signal),
    authored,
    external
  )
  const actions = libraryActions(directory, projects, external)
  const location = libraryLocation(directory, external.globalDirectory)
  const resolver = createSkillResourceResolver({ authored, external, projects })
  const locked = (fn) => withLibrary(directory, fn)
  const allOperationDefs = {
    ...skillWorkbenchOperations,
    ...skillCapabilityOperations,
  }
  // These operations use the remote market or independently versioned preferences.
  // Library readers share the migration lock: some reads initialize directories.
  const outsideLibrary = new Set([
    "marketSearch",
    "preferences",
    "saveLabels",
    "savePreset",
    "openSkillPage",
  ])
  const operation = (name, fn) => ({
    ...allOperationDefs[name],
    execute: async (input, _context, signal) => ({
      value: await (outsideLibrary.has(name)
        ? fn(input, signal)
        : locked(() => fn(input, signal))),
    }),
  })

  const emptyPreferences = { revision: 0, tags: {}, presets: {} }
  const prefsFile = "library-preferences.json"
  const savePreference = (kind, key, values, revision) => {
    if (!key.trim() || ["__proto__", "constructor", "prototype"].includes(key))
      throw new Error("名称无效。")
    return storage.updateJson(prefsFile, emptyPreferences, revision, (doc) => {
      const next = { ...doc[kind] }
      if (values.length) next[key] = values
      else delete next[key]
      return { ...doc, [kind]: next }
    })
  }

  const operations = {
    previewLibraryAction: operation("previewLibraryAction", actions.preview),
    applyLibraryAction: operation("applyLibraryAction", actions.apply),
    activity: operation("activity", actions.activity),
    previewLocation: operation("previewLocation", async (input) =>
      location.preview(input, await projects.bindingPaths())
    ),
    applyLocation: operation("applyLocation", async (input) =>
      location.apply(input, await projects.bindingPaths())
    ),
    marketSearch: operation("marketSearch", async ({ query }, signal) => {
      const url = new URL("https://skills.sh/api/search")
      url.searchParams.set("q", query)
      let response
      try {
        response = await fetch(url, {
          signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(20000)])
            : AbortSignal.timeout(20000),
        })
      } catch (err) {
        if (err?.name === "TimeoutError" || err?.name === "AbortError") {
          throw Object.assign(
            new Error(
              "连接 skills.sh 市场超时，请检查当前网络或代理设置后重试。"
            ),
            { status: 504, code: "MARKET_TIMEOUT" }
          )
        }
        throw Object.assign(
          new Error("无法连接 skills.sh 市场：" + (err?.message || "网络异常")),
          { status: 503 }
        )
      }
      if (!response.ok)
        throw Object.assign(
          new Error("skills.sh 搜索失败（HTTP " + response.status + "）。"),
          { status: 503 }
        )
      const body = await response.json()
      if (!Array.isArray(body.skills))
        throw new Error("市场返回了未知的数据格式。")
      return body.skills
        .filter(
          (item) =>
            typeof item.name === "string" &&
            /^[\w.-]+\/[\w.-]+\/[\w.-]+$/.test(item.id)
        )
        .map((item) => ({
          name: item.name,
          source: item.source,
          url: "https://skills.sh/" + item.id,
        }))
    }),
    preferences: operation("preferences", () =>
      storage.readJson(prefsFile, emptyPreferences)
    ),
    saveLabels: operation("saveLabels", ({ revision, id, tags }) =>
      savePreference("tags", id, tags, revision)
    ),
    savePreset: operation("savePreset", ({ revision, name, members }) =>
      savePreference("presets", name, members, revision)
    ),
    listInstallations: operation("listInstallations", projects.installations),
    previewUpdate: operation("previewUpdate", projects.previewUpdate),
    applyUpdate: operation("applyUpdate", projects.applyUpdate),
    libraryList: operation("libraryList", (_input, signal) =>
      projects.catalog(signal)
    ),
    previewImport: operation("previewImport", external.preview),
    importResult: operation("importResult", external.importResult),
    updateResult: operation("updateResult", external.updateResult),
    applyImport: operation("applyImport", external.apply),
    libraryDetail: operation("libraryDetail", external.detail),
    sharedSources: operation("sharedSources", () => projects.sharedSources()),
    listProjectSkills: operation("listProjectSkills", (_input, signal) =>
      projects.list(signal)
    ),
    previewInstall: operation("previewInstall", projects.prepare),
    applyInstall: operation("applyInstall", ({ previewId }, signal) =>
      projects.apply(previewId, signal)
    ),
    installResult: operation("installResult", ({ previewId }) =>
      projects.result(previewId)
    ),
    skillInspect: operation("skillInspect", (input, signal) =>
      resolver.inspect(input, signal)
    ),
    openSkillPage: operation("openSkillPage", (input) =>
      resolver.openPage(input)
    ),
    resourceResolve: operation("resourceResolve", ({ ref, purpose }, signal) =>
      resolver.resolveOne(ref, purpose, signal)
    ),
    resourceResolveMany: operation("resourceResolveMany", (input, signal) =>
      resolver.resolveMany(input, signal)
    ),
  }
  return {
    async execute(name, input, signal) {
      if (!Object.hasOwn(operations, name))
        throw Object.assign(new Error("未知的技能库操作。"), { status: 404 })
      if (!validators.has(name))
        validators.set(name, ajv.compile(operations[name].input))
      if (!validators.get(name)(input))
        throw Object.assign(new Error("操作参数与接口契约不符。"), {
          status: 400,
        })
      const changes = /^(apply|save)/.test(name)
      const runtime = changes ? await getSkillsRuntime() : null
      try {
        return await operations[name].execute(input, undefined, signal)
      } finally {
        runtime?.notify()
      }
    },
    deleteAuthored: (id, revision) =>
      locked(async () => {
        if (
          (await projects.bindings(id)).length ||
          (await projects.hasSource(id))
        )
          throw Object.assign(
            new Error("请在技能库中预览删除，先核对关联的项目。"),
            { status: 409 }
          )
        return (await authored()).deleteSkill(id, revision)
      }),
  }
}

let current
function managementForDirectory() {
  const directory = getSharedCore().dataDirs.skills
  if (current?.directory !== directory)
    current = { directory, api: createManagement() }
  return current.api
}

export const management = {
  execute: (...args) => managementForDirectory().execute(...args),
  deleteAuthored: (...args) => managementForDirectory().deleteAuthored(...args),
}
