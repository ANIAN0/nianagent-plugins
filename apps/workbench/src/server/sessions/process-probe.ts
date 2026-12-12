import { execFile } from "node:child_process"
import { promisify } from "node:util"
import type { SessionSource } from "./types"

const execFileAsync = promisify(execFile)

export interface RawProcessInfo {
  pid: number
  ppid: number
  name: string
  commandLine: string
}

export interface SourceProcessState {
  processAlive: boolean
  activeChildCommands: boolean
  rootPids: number[]
  matchedNativeIds: string[]
}

export interface ProcessProbeSnapshot {
  available: boolean
  capturedAt: number
  sources: Record<Exclude<SessionSource, "moon">, SourceProcessState>
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

const CODEX_INFRA_NAMES = new Set([
  "codex",
  "codex.exe",
  "codex-windows-sandbox-service.exe",
  "codex-computer-use-swift.exe",
  "conhost.exe",
  "openconsole.exe",
])

const AGY_INFRA_NAMES = new Set([
  "antigravity",
  "antigravity.exe",
  "language_server.exe",
  "language_server_windows_x64.exe",
  "language_server_macos_arm64",
  "language_server_macos_x64",
  "language_server_linux_x64",
  "chrome_crashpad_handler.exe",
  "conhost.exe",
  "openconsole.exe",
])

const SHELL_OR_TOOL_RE =
  /^(pwsh|powershell|cmd|bash|sh|zsh|fish|cargo|rustc|node|npm|pnpm|yarn|bun|python|python3|py|git|rg|make|cmake|ninja|go|java|javac|gradle|mvn|pytest|vitest|jest|tsc|esbuild|vite)(\.exe)?$/i

function isCodexRoot(proc: RawProcessInfo): boolean {
  const lower = proc.name.toLowerCase()
  if (lower === "codex" || lower === "codex.exe") return true
  if ((lower === "node" || lower === "node.exe") && /\bcodex\b/i.test(proc.commandLine)) {
    return !/workbench|resource-monitor/i.test(proc.commandLine)
  }
  return false
}

function isAntigravityRoot(proc: RawProcessInfo): boolean {
  const lower = proc.name.toLowerCase()
  if (lower === "antigravity" || lower === "antigravity.exe") return true
  if (lower.startsWith("language_server")) return true
  return false
}

function hasActiveToolDescendant(
  rootPids: number[],
  childrenByPpid: Map<number, RawProcessInfo[]>,
  infraNames: Set<string>,
  requireToolMatch: boolean
): boolean {
  const visited = new Set<number>()
  const queue = [...rootPids]
  while (queue.length > 0) {
    const pid = queue.shift()!
    if (visited.has(pid)) continue
    visited.add(pid)
    const children = childrenByPpid.get(pid)
    if (!children) continue
    for (const child of children) {
      const lower = child.name.toLowerCase()
      if (!infraNames.has(lower)) {
        if (!requireToolMatch || SHELL_OR_TOOL_RE.test(lower)) {
          return true
        }
      }
      queue.push(child.pid)
    }
  }
  return false
}

function extractMatchedIds(roots: RawProcessInfo[]): string[] {
  const ids = new Set<string>()
  for (const root of roots) {
    if (!root.commandLine) continue
    const matches = root.commandLine.match(UUID_RE)
    if (matches) {
      for (const m of matches) ids.add(m.toLowerCase())
    }
  }
  return [...ids]
}

/**
 * Pure analyzer that builds per-source liveness and active child-command state
 * from a flat OS process list.
 */
export function analyzeProcessSnapshot(
  processes: RawProcessInfo[],
  capturedAt = Date.now()
): ProcessProbeSnapshot {
  const childrenByPpid = new Map<number, RawProcessInfo[]>()
  for (const proc of processes) {
    const list = childrenByPpid.get(proc.ppid)
    if (list) list.push(proc)
    else childrenByPpid.set(proc.ppid, [proc])
  }

  const codexRoots = processes.filter(isCodexRoot)
  const agyRoots = processes.filter(isAntigravityRoot)

  const codexRootPids = codexRoots.map((p) => p.pid)
  const agyRootPids = agyRoots.map((p) => p.pid)

  return {
    available: true,
    capturedAt,
    sources: {
      codex: {
        processAlive: codexRoots.length > 0,
        activeChildCommands:
          codexRootPids.length > 0 &&
          hasActiveToolDescendant(codexRootPids, childrenByPpid, CODEX_INFRA_NAMES, false),
        rootPids: codexRootPids,
        matchedNativeIds: extractMatchedIds(codexRoots.filter(p => hasActiveToolDescendant([p.pid], childrenByPpid, CODEX_INFRA_NAMES, false))),
      },
      antigravity: {
        processAlive: agyRoots.length > 0,
        activeChildCommands:
          agyRootPids.length > 0 &&
          hasActiveToolDescendant(agyRootPids, childrenByPpid, AGY_INFRA_NAMES, true),
        rootPids: agyRootPids,
        matchedNativeIds: extractMatchedIds(agyRoots.filter(p => hasActiveToolDescendant([p.pid], childrenByPpid, AGY_INFRA_NAMES, true))),
      },
    },
  }
}

async function queryWindowsProcesses(): Promise<RawProcessInfo[]> {
  const psScript =
    'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,@{N="CommandLine";E={if($_.Name -match "node|codex|antigravity|language_server"){$_.CommandLine}else{""}}} | ConvertTo-Json -Compress'
  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", psScript],
    { timeout: 6000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }
  )
  const trimmed = stdout.trim()
  if (!trimmed) return []
  const parsed = JSON.parse(trimmed) as unknown
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  const result: RawProcessInfo[] = []
  for (const row of rows) {
    if (!row || typeof row !== "object") continue
    const r = row as Record<string, unknown>
    const pid = Number(r.ProcessId)
    const ppid = Number(r.ParentProcessId)
    const name = typeof r.Name === "string" ? r.Name : ""
    if (!Number.isFinite(pid) || !name) continue
    result.push({
      pid,
      ppid: Number.isFinite(ppid) ? ppid : 0,
      name,
      commandLine: typeof r.CommandLine === "string" ? r.CommandLine : "",
    })
  }
  return result
}

async function queryPosixProcesses(): Promise<RawProcessInfo[]> {
  const { stdout } = await execFileAsync("ps", ["-eo", "pid=,ppid=,comm=,args="], {
    timeout: 3000,
    maxBuffer: 4 * 1024 * 1024,
  })
  const result: RawProcessInfo[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/)
    if (!m) continue
    result.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      name: m[3],
      commandLine: m[4] ?? "",
    })
  }
  return result
}

export class ProcessProbe {
  private cached: ProcessProbeSnapshot | null = null
  private inFlight: Promise<ProcessProbeSnapshot> | null = null
  private readonly ttlMs: number

  constructor(ttlMs = 4000) {
    this.ttlMs = ttlMs
  }

  async getSnapshot(force = false): Promise<ProcessProbeSnapshot> {
    const now = Date.now()
    if (!force && this.cached && now - this.cached.capturedAt < this.ttlMs) {
      return this.cached
    }
    if (this.inFlight) return this.inFlight

    this.inFlight = (async (): Promise<ProcessProbeSnapshot> => {
      try {
        const processes =
          process.platform === "win32"
            ? await queryWindowsProcesses()
            : await queryPosixProcesses()
        const snap = analyzeProcessSnapshot(processes, Date.now())
        this.cached = snap
        return snap
      } catch {
        return {
          available: false,
          capturedAt: Date.now(),
          sources: {
            codex: {
              processAlive: true,
              activeChildCommands: false,
              rootPids: [],
              matchedNativeIds: [],
            },
            antigravity: {
              processAlive: true,
              activeChildCommands: false,
              rootPids: [],
              matchedNativeIds: [],
            },
          },
        }
      } finally {
        this.inFlight = null
      }
    })()

    return this.inFlight
  }

  clear(): void {
    this.cached = null
  }
}
