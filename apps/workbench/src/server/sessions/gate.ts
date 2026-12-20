import { randomUUID } from "node:crypto"
import {
  rm,
  readFile,
  writeFile,
  mkdir,
  realpath,
  rename,
} from "node:fs/promises"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import {
  SessionPolicySnapshot,
  SessionRecord,
  SessionServiceError,
  SessionSource,
  SessionWorkbenchConfig,
} from "./types"

const HARD_EXCLUDED_NAMES = new Set([
  "auth.json",
  ".env",
  ".sandbox-secrets",
  "mcp_config.json",
  "user_settings.pb",
])

export const DEFAULT_SESSION_CONFIG: SessionWorkbenchConfig = {
  sources: {
    moon: true,
    codex: true,
    antigravity: true,
  },
  excludePaths: [],
  l3Visibility: {
    allowToolDetail: true,
    allowArtifacts: true,
    allowThinking: false,
  },
  overlayCopyMode: "id",
}

function normalizePathForCompare(p: string): string {
  const resolved = resolve(p).replace(/[\\/]+$/, "")
  return process.platform === "win32" ? resolved.toLowerCase() : resolved
}

export function isSubPath(targetPath: string, parentPath: string): boolean {
  const normTarget = normalizePathForCompare(targetPath)
  const normParent = normalizePathForCompare(parentPath)
  if (!normParent) return false
  if (normTarget === normParent) return true
  const sep = process.platform === "win32" ? "\\" : "/"
  return normTarget.startsWith(normParent + sep)
}

export function isHardExcludedFile(filePath: string): boolean {
  const name = basename(filePath).toLowerCase()
  if (HARD_EXCLUDED_NAMES.has(name)) return true
  if (name.startsWith(".env.")) return true
  if (name.endsWith(".pb")) return true
  return false
}

export async function isSafeRealPathUnder(
  targetPath: string,
  allowedRoots: string[]
): Promise<boolean> {
  if (isHardExcludedFile(targetPath)) return false
  try {
    const realTarget = await realpath(targetPath)
    if (isHardExcludedFile(realTarget)) return false
    for (const root of allowedRoots) {
      try {
        const realRoot = await realpath(root)
        if (isSubPath(realTarget, realRoot)) return true
      } catch {
        // Root does not exist; ignore
      }
    }
    return false
  } catch {
    return false
  }
}

export class SessionPolicyGate {
  private readonly configFile: string
  private moduleEnabled: boolean
  private config: SessionWorkbenchConfig = structuredClone(
    DEFAULT_SESSION_CONFIG
  )
  private policyVersion = 1
  private loaded = false
  private policyChange = new AbortController()
  private pendingSave = Promise.resolve()

  get policyChangeSignal(): AbortSignal {
    return this.policyChange.signal
  }

  async waitForPolicyChange(
    version: number,
    signal: AbortSignal
  ): Promise<boolean> {
    if (version === this.policyVersion) {
      const wake = AbortSignal.any([
        this.policyChange.signal,
        signal,
        AbortSignal.timeout(20_000),
      ])
      if (!wake.aborted)
        await new Promise<void>((resolve) =>
          wake.addEventListener("abort", () => resolve(), { once: true })
        )
    }
    return version !== this.policyVersion
  }

  private notifyPolicyChange(): void {
    this.policyVersion += 1
    this.policyChange.abort()
    this.policyChange = new AbortController()
  }

  constructor(dataDir: string, initialModuleEnabled: boolean) {
    this.configFile = join(dataDir, "sessions-config.json")
    this.moduleEnabled = initialModuleEnabled
  }

  async load(): Promise<void> {
    if (this.loaded) return
    try {
      const raw = JSON.parse(await readFile(this.configFile, "utf8"))
      this.config = this.sanitizeConfig(raw)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new SessionServiceError(
          "workbench_unavailable",
          "无法读取会话访问策略，请修复 sessions-config.json 或恢复读取权限后重试。",
          503
        )
      }
      this.config = structuredClone(DEFAULT_SESSION_CONFIG)
    }
    this.loaded = true
  }

  private sanitizeConfig(raw: unknown): SessionWorkbenchConfig {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new Error("会话策略格式错误。")
    const obj = raw as Record<string, unknown>
    function booleanGroup<T extends Record<string, boolean>>(
      rawGroup: unknown,
      defaults: T
    ): T {
      const result = { ...defaults }
      if (rawGroup === undefined) return result
      if (!rawGroup || typeof rawGroup !== "object" || Array.isArray(rawGroup))
        throw new Error("会话策略开关格式错误。")
      const group = rawGroup as Record<string, unknown>
      for (const key of Object.keys(defaults)) {
        if (!Object.hasOwn(group, key)) continue
        if (typeof group[key] !== "boolean")
          throw new Error("会话策略开关格式错误。")
        Object.assign(result, { [key]: group[key] })
      }
      return result
    }

    const paths = obj.excludePaths === undefined ? [] : obj.excludePaths
    if (
      !Array.isArray(paths) ||
      paths.length > 64 ||
      !paths.every(
        (path): path is string =>
          typeof path === "string" && path.trim().length > 0
      )
    )
      throw new Error("会话排除路径格式错误。")

    return {
      sources: booleanGroup(obj.sources, DEFAULT_SESSION_CONFIG.sources),
      l3Visibility: booleanGroup(obj.l3Visibility, {
        ...DEFAULT_SESSION_CONFIG.l3Visibility,
      }),
      excludePaths: [...new Set(paths.map((path) => resolve(path.trim())))],
      overlayCopyMode: obj.overlayCopyMode === "prompt" ? "prompt" : "id",
    }
  }

  isModuleEnabled(): boolean {
    return this.moduleEnabled
  }

  setModuleEnabled(enabled: boolean): void {
    if (this.moduleEnabled !== enabled) {
      this.moduleEnabled = enabled
      this.notifyPolicyChange()
    }
  }

  getSnapshot(): SessionPolicySnapshot {
    return {
      moduleEnabled: this.moduleEnabled,
      config: structuredClone(this.config),
      policyVersion: this.policyVersion,
    }
  }

  updateConfig(
    patch: Partial<SessionWorkbenchConfig>,
    expected?: number
  ): Promise<SessionWorkbenchConfig> {
    return this.saveConfig(patch, expected).then(({ config }) => config)
  }

  saveConfig(patch: Partial<SessionWorkbenchConfig>, expected?: number) {
    const save = this.pendingSave.then(async () => {
      await this.load()
      if (expected !== undefined && expected !== this.policyVersion)
        throw new SessionServiceError(
          "source_changed",
          "设置已在其他窗口更新，请重新读取后再修改。",
          409
        )
      const before = this.policyVersion
      const config = await this.persistConfig(patch)
      return { config, indexChanged: before !== this.policyVersion }
    })
    this.pendingSave = save.then(
      () => {},
      () => {}
    )
    return save
  }

  private async persistConfig(
    patch: Partial<SessionWorkbenchConfig>
  ): Promise<SessionWorkbenchConfig> {
    await this.load()
    const merged: SessionWorkbenchConfig = {
      sources: {
        ...this.config.sources,
        ...(patch.sources ?? {}),
      },
      excludePaths:
        patch.excludePaths !== undefined
          ? patch.excludePaths
          : this.config.excludePaths,
      l3Visibility: {
        ...this.config.l3Visibility,
        ...(patch.l3Visibility ?? {}),
      },
      overlayCopyMode: patch.overlayCopyMode ?? this.config.overlayCopyMode,
    }
    const config = this.sanitizeConfig(merged)
    await mkdir(dirname(this.configFile), { recursive: true })
    const tmp = `${this.configFile}.${randomUUID()}.tmp`
    try {
      await writeFile(tmp, JSON.stringify(config, null, 2), "utf8")
      await rename(tmp, this.configFile)
    } finally {
      await rm(tmp, { force: true }).catch(() => {})
    }
    // The copy preference has no effect on indexed rows or access policy.
    const changed = (["sources", "excludePaths", "l3Visibility"] as const).some(
      (key) => JSON.stringify(this.config[key]) !== JSON.stringify(config[key])
    )
    this.config = config
    if (changed) this.notifyPolicyChange()
    return structuredClone(this.config)
  }

  assertModuleEnabled(): void {
    if (!this.moduleEnabled) {
      throw new SessionServiceError(
        "module_disabled",
        "会话工作台（session-workbench）已停用。",
        503
      )
    }
  }

  isSourceEnabled(source: SessionSource): boolean {
    return this.config.sources[source] === true
  }

  isPathExcluded(cwdOrPath: string): boolean {
    if (!cwdOrPath || !isAbsolute(cwdOrPath)) return false
    for (const excluded of this.config.excludePaths) {
      if (isSubPath(cwdOrPath, excluded)) return true
    }
    return false
  }

  assertSessionAccessible(
    session: Pick<SessionRecord, "source" | "cwd" | "sourcePath">
  ): void {
    this.assertModuleEnabled()
    if (!this.isSourceEnabled(session.source)) {
      throw new SessionServiceError(
        "source_disabled",
        `会话来源 ${session.source} 已在策略中关闭。`,
        403
      )
    }
    if (
      (session.cwd && this.isPathExcluded(session.cwd)) ||
      (session.sourcePath && this.isPathExcluded(session.sourcePath))
    ) {
      throw new SessionServiceError(
        "path_excluded",
        "该会话所在目录已被排除。",
        403
      )
    }
  }

  assertL3TargetAllowed(
    targetType: "tool_call" | "artifact" | "thinking"
  ): void {
    this.assertModuleEnabled()
    if (
      targetType === "tool_call" &&
      !this.config.l3Visibility.allowToolDetail
    ) {
      throw new SessionServiceError(
        "detail_disabled_by_policy",
        "策略已关闭工具完整详情（allowToolDetail=false）。",
        403
      )
    }
    if (targetType === "artifact" && !this.config.l3Visibility.allowArtifacts) {
      throw new SessionServiceError(
        "detail_disabled_by_policy",
        "策略已关闭产物详情读取（allowArtifacts=false）。",
        403
      )
    }
    if (targetType === "thinking" && !this.config.l3Visibility.allowThinking) {
      throw new SessionServiceError(
        "detail_disabled_by_policy",
        "策略未开启推理内容读取（allowThinking=false）。",
        403
      )
    }
  }
}
