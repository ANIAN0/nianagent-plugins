import { unwatchFile, watchFile } from "node:fs"
import { mkdir } from "node:fs/promises"
import { connectionConfig, developmentEndpoint, enabledModules } from "./workbench-modules"
import { join } from "node:path"
import { NextResponse } from "next/server"
import { directoryRuntime, runtimeFile, getSharedCore, matchesWorkbenchProcess } from "./core"
import { SessionPolicyGate } from "./sessions/gate"
import { openSessionLibrary, type SessionLibrary } from "./sessions/library"
import { SessionIndexer } from "./sessions/indexer"
import { LayeredSessionReader } from "./sessions/layered-reader"
import { SqliteSessionStore } from "./sessions/store/sqlite"
import { SessionServiceError, SessionSource } from "./sessions/types"

export type SessionToolResult = {
  isError?: boolean
  content: Array<{ type: string; text: string }>
}

export type SessionsRuntime = {
  close: () => void | Promise<void>
  refreshModuleState: () => Promise<void>
  setWorkerState: (enabled: boolean, closing: boolean) => void
  port: number
  readonly library: SessionLibrary
  gate: SessionPolicyGate
  store: SqliteSessionStore
  indexer: SessionIndexer
  reader: LayeredSessionReader
  toolsByName: Map<string, (input: Record<string, unknown>) => Promise<unknown>>
}

async function createSessionsRuntime(core: ReturnType<typeof getSharedCore>): Promise<SessionsRuntime> {
  const dataDir = core.dataDirs.sessions
  await mkdir(dataDir, { recursive: true })

  const configFile = connectionConfig()
  const initialEnabled = configFile
    ? (await enabledModules()).some(module => module.id === "sessions")
    : process.env.MOON_SESSIONS_MODULE_ENABLED !== "0"
  const gate = new SessionPolicyGate(dataDir, initialEnabled)
  await gate.load()

  const store = new SqliteSessionStore(join(dataDir, "sessions.db"))
  const indexer = new SessionIndexer({
    store,
    gate,
    moonConversationsDir: core.moonConversationsDir,
  })
  let retired = false
  let configured = initialEnabled
  let paused = false
  function updateGate(enabled: boolean) {
    if (retired) return
    if (gate.isModuleEnabled() === enabled) return
    gate.setModuleEnabled(enabled)
    if (enabled) void indexer.triggerFullScan().catch(() => {})
  }
  function setWorkerState(enabled: boolean, closing: boolean) {
    if (!configFile) return updateGate(enabled)
    // A closing worker releases its pause. The saved plugin configuration owns availability.
    paused = !closing && !enabled
    updateGate(configured && !paused)
  }
  let pendingRefresh: Promise<void> | undefined
  function refreshModuleState() {
    if (!configFile) return Promise.resolve()
    if (pendingRefresh) return pendingRefresh
    pendingRefresh = (async () => {
      try {
        const enabled = (await enabledModules()).some(module => module.id === "sessions")
        if (configured !== enabled) paused = false
        configured = enabled
        updateGate(enabled && !paused)
      } catch (error) {
        configured = false
        updateGate(false)
        throw error
      }
    })().finally(() => { pendingRefresh = undefined })
    return pendingRefresh
  }
  await indexer.start()
  // The worker can stay cold while a page, index scan or overlay long poll is active.
  const files = [configFile, developmentEndpoint(), runtimeFile()]
  const refresh = () => {
    void Promise.resolve(pendingRefresh).catch(() => {}).then(async () => {
      if (retired) return
      if (getSharedCore().dataDirs.sessions !== dataDir) {
        await directoryRuntime("sessions", createSessionsRuntime)
      } else await refreshModuleState()
    }).catch(() => {})
  }
  for (const file of files) {
    if (file) watchFile(file, { interval: 250, persistent: false }, refresh)
  }

  const reader = new LayeredSessionReader({
    store,
    gate,
    indexer,
    port: core.port,
  })

  const toolsByName = new Map<
    string,
    (input: Record<string, unknown>) => Promise<unknown>
  >([
    [
      "list_sessions",
      (input) =>
        reader.listSessions({
          source: input.source as SessionSource | undefined,
          project: input.project as string | undefined,
          query: input.query as string | undefined,
          since: input.since as string | undefined,
          current_session_id: input.current_session_id as string | undefined,
          limit: input.limit as number | undefined,
          cursor: input.cursor as string | undefined,
        }),
    ],
    [
      "get_session_outline",
      (input) =>
        reader.getSessionOutline({
          session_id: String(input.session_id ?? ""),
          turn_from: input.turn_from as number | undefined,
          limit: input.limit as number | undefined,
          cursor: input.cursor as string | undefined,
        }),
    ],
    [
      "get_session_messages",
      (input) =>
        reader.getSessionMessages({
          session_id: String(input.session_id ?? ""),
          from_ordinal: input.from_ordinal as number | undefined,
          turn_from: input.turn_from as number | undefined,
          turn_to: input.turn_to as number | undefined,
          direction: input.direction as "asc" | "desc" | undefined,
          limit: input.limit as number | undefined,
          max_chars_per_message: input.max_chars_per_message as
            | number
            | undefined,
          cursor: input.cursor as string | undefined,
          body_cursor: input.body_cursor as string | undefined,
        }),
    ],
    [
      "get_session_tools",
      (input) =>
        reader.getSessionTools({
          session_id: String(input.session_id ?? ""),
          turn_index: input.turn_index as number | undefined,
          turn_from: input.turn_from as number | undefined,
          turn_to: input.turn_to as number | undefined,
          category: input.category as string | undefined,
          only_errors: input.only_errors as boolean | undefined,
          limit: input.limit as number | undefined,
          cursor: input.cursor as string | undefined,
        }),
    ],
    [
      "get_session_detail",
      (input) =>
        reader.getSessionDetail({
          session_id: String(input.session_id ?? ""),
          target_type: input.target_type as "tool_call" | "artifact" | "thinking",
          call_id: input.call_id as string | undefined,
          artifact_id: input.artifact_id as string | undefined,
          ordinal: input.ordinal as number | undefined,
          detail_cursor: input.detail_cursor as string | undefined,
          max_chars: input.max_chars as number | undefined,
        }),
    ],
  ])

  let library: SessionLibrary | undefined
  return {
    get library() {
      if (retired) throw new SessionServiceError("workbench_unavailable", "会话数据目录已变化，请重新打开。", 409)
      return (library ??= openSessionLibrary(dataDir))
    },
    async close() {
      retired = true
      for (const file of files) if (file) unwatchFile(file, refresh)
      gate.setModuleEnabled(false)
      await indexer.shutdown()
      library?.close()
      store.close()
    },
    port: core.port,
    refreshModuleState,
    setWorkerState,
    gate,
    store,
    indexer,
    reader,
    toolsByName,
  }
}

export function sessionErrorResponse(error: unknown) {
  if (error instanceof SessionServiceError) {
    return NextResponse.json(
      {
        error: error.message,
        code: error.code,
        ...(error.details ?? {}),
      },
      { status: error.status }
    )
  }
  return NextResponse.json(
    {
      error: error instanceof Error ? error.message : String(error),
      code: "internal_error",
    },
    { status: 500 }
  )
}

export async function getSessionsRuntime(request: Request): Promise<SessionsRuntime> {
  if (!matchesWorkbenchProcess(new URL(request.url).searchParams.get("workbenchPid"))) {
    throw new SessionServiceError("workbench_unavailable", "工作台实例已切换，请重新打开。", 409)
  }
  const runtime = await directoryRuntime("sessions", createSessionsRuntime)
  await runtime.refreshModuleState()
  return runtime
}
