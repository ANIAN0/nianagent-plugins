import { randomUUID } from "node:crypto"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { monitorOperations } from "./contract.mjs"
import { createCharacterCatalog, defaultCharacterId } from "./character-packs.mjs"

const directory = dirname(fileURLToPath(import.meta.url))
const prefsFile = "overlay-prefs.json"
const limit = 256 * 1024
const defaults = {
  entryMode: "pet",
  activeCharacterId: defaultCharacterId,
  position: { monitorId: "", anchorX: 0, anchorY: 0, dockSide: "right", dockMode: "free" },
  size: "md",
  opacity: 1,
  edgePeek: false,
  roamEnabled: false,
  avoidFullscreen: true,
  powerSave: "auto",
  dnd: false,
  muteBubbles: false,
  muteSounds: false,
  typingBubble: false,
  clipboardSource: "system",
  clipboardLimit: 50,
}
const initialActivity = { phase: "idle", activeRuns: 0, runningTools: 0, pendingApprovals: 0 }
function valid(value, schema) {
  if (schema.enum) return schema.enum.includes(value)
  if (schema.type === "boolean") return typeof value === "boolean"
  if (schema.type === "string") return typeof value === "string" && value.length <= schema.maxLength &&
    (!schema.pattern || new RegExp(schema.pattern).test(value))
  if (schema.type === "number" || schema.type === "integer") {
    return Number.isFinite(value) && value >= schema.minimum && value <= schema.maximum &&
      (schema.type !== "integer" || Number.isInteger(value))
  }
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.entries(value).every(([key, item]) =>
      Object.hasOwn(schema.properties, key) && valid(item, schema.properties[key]))
}

function readLines(stream, receive, invalid) {
  let buffer = Buffer.alloc(0)
  stream.on("data", (chunk) => {
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start)
      const part = chunk.subarray(start, end === -1 ? undefined : end)
      if (buffer.length + part.length > limit) {
        buffer = Buffer.alloc(0)
        invalid()
        return
      }
      buffer = Buffer.concat([buffer, part])
      if (end === -1) return
      try {
        receive(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer)))
      } catch {
        invalid()
        return
      }
      buffer = Buffer.alloc(0)
      start = end + 1
    }
  })
}

export async function createOverlayGateway(host) {
  const userCharacters = join(host.directory, "characters")
  const catalog = createCharacterCatalog(join(directory, "characters"), userCharacters)
  if (process.platform !== "win32" || !host.overlayPanel) {
    throw new Error("桌面浮窗需要 Moon 的 Windows 桌面宿主。")
  }
  const schema = monitorOperations.prefsPatch.input
  const saved = await host.storage.readJson(prefsFile, null)
  const manifestPrefs = saved?.schemaVersion === 1 && valid(saved.overlay, schema)
  if (saved !== null && !manifestPrefs) throw new Error("浮窗偏好版本或格式无效，已保留原文件。")
  let prefs = {
    schemaVersion: 1,
    overlay: { ...defaults, ...saved?.overlay, position: { ...defaults.position, ...saved?.overlay?.position } },
    characters: saved?.characters ?? {},
  }
  let saving = Promise.resolve()
  let hasSavedPrefs = saved !== null
  let activity = initialActivity
  let activityVersion = 0
  let lastMonitorScale = 1
  let typingHookActive = false
  let connection
  let restart
  let running = false
  let attempts = 0
  let state = "浮窗未启动"
  const hookListeners = {
    activity: new Set(),
    runFinished: new Set(),
    prefs: new Set(),
    anchor: new Set(),
  }

  const syncTypingHook = () => {
    const want = Boolean(
      running && connection?.initialized &&
        prefs.overlay.typingBubble &&
        !prefs.overlay.dnd &&
        !prefs.overlay.muteBubbles
    )
    if (want === typingHookActive) return
    typingHookActive = want
    void host.overlayPanel(want ? "typing.enable" : "typing.disable").catch(() => {
      if (typingHookActive === want) typingHookActive = !want
      if (running) host.emit("desktop.error", "输入气泡监听更新失败，请重新切换设置。")
    })
  }

  const updateStatus = (value) => {
    state = value
    host.emit("overlay-status", { state })
  }
  const post = (client, message) => {
    if (!client || client !== connection) return
    const line = JSON.stringify(message)
    if (Buffer.byteLength(line) + 1 > limit) throw new Error("浮窗协议消息超过限制。")
    const write = client.writes.then(() => {
      if (client === connection) return client.process.write(line + "\n")
    })
    client.writes = write.catch(() => {
      if (client === connection) void client.process.stop().catch(() => {})
    })
    return write
  }
  const publishActivity = (client, snapshot = false) =>
    post(client, {
      type: "event", stream: "agent.activity", seq: ++client.seq,
      ...(snapshot && { snapshot: true }), data: activity,
    })
  const publishPrefs = () => {
    host.emit("prefs.updated", prefs)
    syncTypingHook()
    for (const cb of hookListeners.prefs) {
      try { cb(prefs) } catch {}
    }
    if (connection?.ready) {
      void post(connection, { type: "event", stream: "prefs.updated", seq: ++connection.prefsSeq, data: prefs })
    }
  }
  async function persist(next) {
    await host.storage.writeJson(prefsFile, next)
    hasSavedPrefs = true
    prefs = next
  }
  async function requestNative(client, method, params) {
    if (!client?.ready || client !== connection) throw new Error("原生入口未连接，请重试。")
    const reqId = randomUUID()
    const response = Promise.withResolvers()
    client.preparations.set(reqId, response)
    const timer = setTimeout(() => response.reject(new Error("桌宠处理角色素材超时。")), 3000)
    try {
      await Promise.all([
        response.promise,
        post(client, { type: "request", reqId, method, params }),
      ])
      if (client !== connection) throw new Error("原生入口已断开。")
      return reqId
    } finally {
      clearTimeout(timer)
      client.preparations.delete(reqId)
    }
  }
  function prepareCharacter(client, pack) {
    return requestNative(client, "character.prepare", { directory: pack.dir, manifest: pack.manifest })
  }

  function editCharacter(method, input) {
    const task = saving.then(async () => {
      const result = await catalog[method](input, async (pack, asset) => {
        const client = connection
        if (asset && asset.kind !== "sound") {
          await requestNative(client, "character.checkImage", { directory: pack.dir, path: asset.path })
        }
        if (pack.ready && client?.characterId === pack.manifest.id) {
          const prepared = await prepareCharacter(client, pack)
          return () => applyCharacter(client, pack, prepared)
        }
      })
      if (!connection?.initialized && prefs.overlay.activeCharacterId === result.pack.id)
        result.warning = "角色已保存，原生浮窗重新连接后将加载更新。"
      host.emit("characters.updated", { id: result.pack.id, warning: result.warning })
      return result
    })
    saving = task.catch(() => {})
    return task
  }
  async function applyCharacter(client, pack, prepared) {
    await requestNative(client, "character.apply", { seq: ++client.characterSeq, prepared })
    client.characterId = pack.manifest.id
  }
  const save = (input, { migrate = false, client, explicit = false } = {}) => {
    const pending = saving.then(async () => {
      if (migrate && hasSavedPrefs) return prefs
      if (client && client !== connection) throw new Error("浮窗连接已关闭。")
      if (!valid(input, schema)) throw new TypeError("浮窗偏好参数无效。")
      const next = {
        ...prefs,
        overlay: { ...prefs.overlay, ...input, position: { ...prefs.overlay.position, ...input.position } },
      }
      const target = connection
      let pack, prepared
      const wantsPet = next.overlay.entryMode === "pet"
      const changesShape = input.activeCharacterId !== undefined || input.entryMode === "pet"
      if (explicit || (wantsPet && changesShape)) {
        if (!target?.initialized) throw new Error("原生入口未连接，请重试。")
        if (explicit || target.characterId !== next.overlay.activeCharacterId) {
          await catalog.refresh()
          pack = catalog.get(next.overlay.activeCharacterId)
          if (!pack?.ready) throw new Error("上传可用的待机素材后才能应用此角色。")
          prepared = await prepareCharacter(target, pack)
        }
      }
      const previous = prefs
      await persist(next)
      if (prepared) {
        try {
          if (target !== connection) throw new Error("原生入口已断开。")
          await applyCharacter(target, pack, prepared)
        } catch (error) {
          try {
            await persist(previous)
          } catch (rollback) {
            throw new AggregateError([error, rollback], "浮窗角色提交结果未知，请重新读取偏好。")
          }
          throw error
        }
      }
      publishPrefs()
      return prefs
    })
    saving = pending.catch(() => {})
    return pending
  }
  const snapshot = async () => {
    const before = activityVersion
    const current = await host.agentActivitySummary?.()
    if (current && before === activityVersion) activity = current
  }
  const subscriptions = [
    host.onAgentActivityChange?.((value) => {
      activityVersion++
      if (JSON.stringify(activity) === JSON.stringify(value)) return
      activity = value
      if (!running) return
      host.emit("agent-state", value)
      for (const cb of hookListeners.activity) {
        try { cb(value) } catch {}
      }
      if (connection?.ready) void publishActivity(connection)
    }),
    host.onAgentRunFinished?.((value) => {
      if (!running) return
      for (const cb of hookListeners.runFinished) {
        try { cb(value) } catch {}
      }
      if (connection?.ready) void post(connection, {
        type: "event", stream: "agent.run.finished", eventId: value.eventId,
        data: { runId: value.runId, outcome: value.outcome, finishedAt: value.finishedAt },
      })
    }),
  ]
  for (const unsubscribe of subscriptions) {
    if (unsubscribe) host.scope.onDispose(unsubscribe)
  }

  async function request(client, packet) {
    const { reqId, method, params } = packet
    if (typeof reqId !== "string" || reqId.length > 128 || client.pending.has(reqId)) return
    if (client.pending.size >= 16) return
    client.pending.add(reqId)
    let response
    try {
      let data = {}
      if (method === "prefs.patch") {
        data = await save(params, { client })
        if (params?.position) {
          for (const cb of hookListeners.anchor) {
            try { cb() } catch {}
          }
        }
      }
      else if (method === "stream.resync" && params?.stream === "agent.activity") {
        await snapshot()
        if (client === connection) await publishActivity(client, true)
      } else if (method === "panel.toggle") {
        if (!Number.isInteger(params?.anchorX) || !Number.isInteger(params?.anchorY) ||
            !["left", "right"].includes(params?.dockSide) ||
            !(Number.isFinite(params?.monitorScale) && params.monitorScale >= 0.5 && params.monitorScale <= 8))
          throw new TypeError("面板锚点参数无效。")
        lastMonitorScale = params.monitorScale
        for (const cb of hookListeners.anchor) {
          try { cb() } catch {}
        }
        await host.overlayPanel("toggle", params)
      } else if (method === "main.open") {
        if (!["pet-settings", "pet-characters", "main", "active-project"].includes(params?.route))
          throw new TypeError("主窗口路由无效。")
        await host.overlayPanel(method, { route: params.route })
      } else if (method === "approvals.open") await host.overlayPanel(method)
      else {
        response = { ok: false, error: { code: "NOT_FOUND", message: "未知的浮窗协议操作。" } }
      }
      response ??= { ok: true, data }
    } catch (error) {
      response = { ok: false, error: {
        code: error instanceof TypeError ? "INVALID_ARGUMENT" : /超时/.test(error.message) ? "TIMEOUT" : "UNAVAILABLE",
        message: String(error.message).slice(0, 300),
      } }
    } finally {
      client.pending.delete(reqId)
    }
    await post(client, { type: "response", reqId, ...response })
  }

  async function launch() {
    const process = await host.processes.supervise({
      name: "moon-pet-overlay", binary: join(directory, "moon-pet-overlay.exe"),
      cwd: directory, args: [userCharacters], stdinMode: "pipe",
      onQuiesce: "stop", onUpdate: "stop", graceMs: 350,
    })
    if (!running) return process.stop()
    const hello = Promise.withResolvers()
    const client = {
      process, ready: false, initialized: false, seq: 0, prefsSeq: 0, characterSeq: 0,
      preparations: new Map(), pending: new Set(), writes: Promise.resolve(),
    }
    connection = client
    const invalid = () => {
      hello.reject(new Error("原生浮窗协议消息无效。"))
      if (client === connection) void process.stop().catch(() => {})
    }
    process.stderr.resume()
    readLines(process.stdout, (packet) => {
      if (client !== connection || !packet || typeof packet !== "object") return
      if (packet.type === "hello" && packet.protocolVersion === 1 &&
          packet.client === "pet-overlay-native" && packet.pid === process.pid && !client.hello) {
        client.hello = true
        hello.resolve()
      } else if (client.ready && packet.type === "request") {
        void request(client, packet).catch(() => {})
      } else if (packet.type === "response") {
        const preparation = client.preparations.get(packet.reqId)
        if (packet.ok === true) preparation?.resolve()
        else preparation?.reject(new Error("原生入口未能载入角色素材。"))
      } else invalid()
    }, invalid)
    void process.done.then(() => {
      hello.reject(new Error("原生浮窗在握手完成前退出。"))
      for (const preparation of client.preparations.values())
        preparation.reject(new Error("原生入口已断开。"))
      if (client !== connection) return
      connection = undefined
      typingHookActive = false
      client.pending.clear()
      if (running) {
        void host.overlayPanel("destroy").catch(() => {})
        scheduleRestart()
      }
    })
    const timer = setTimeout(() => hello.reject(new Error("原生浮窗握手超时。")), 3000)
    try {
      await hello.promise
      await snapshot()
      if (client !== connection) throw new Error("原生浮窗连接已经关闭。")
      const welcome = post(client, { type: "welcome", protocolVersion: 1, instanceId: randomUUID(),
        capabilities: ["agent.activity", "agent.run.finished", "sessions", "approvals", "diagnostics", "panel"] })
      const firstSnapshot = publishActivity(client, true)
      client.ready = true
      await Promise.all([welcome, firstSnapshot])
      await catalog.refresh()
      const startup = saving.then(async () => {
        if (connection !== client) throw new Error("原生入口已断开。")
        let selected
        for (const pack of catalog.candidates(prefs.overlay.activeCharacterId)) {
          try {
            const prepared = await prepareCharacter(client, pack)
            await applyCharacter(client, pack, prepared)
            selected = pack.manifest.id
            break
          } catch (error) {
            if (connection !== client || /超时/.test(error.message)) throw error
          }
        }
        const overlay = { ...prefs.overlay }
        if (selected) overlay.activeCharacterId = selected
        else overlay.entryMode = "button"
        if (overlay.activeCharacterId !== prefs.overlay.activeCharacterId || overlay.entryMode !== prefs.overlay.entryMode)
          await persist({ ...prefs, overlay })
      })
      saving = startup.catch(() => {})
      await startup
      if (client !== connection || !running) throw new Error("原生入口已断开。")
      client.initialized = true
      for (const cb of hookListeners.activity) cb(activity)
      publishPrefs()
      await client.writes
      client.stable = setTimeout(() => { attempts = 0 }, 15000)
      void process.done.then(() => clearTimeout(client.stable))
      updateStatus("原生桌面浮窗已就绪")
    } catch (error) {
      await process.stop()
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  function scheduleRestart() {
    if (!running || restart) return
    updateStatus("原生浮窗已退出，等待重连")
    restart = setTimeout(() => {
      restart = undefined
      if (running) void launch().catch(scheduleRestart)
    }, Math.min(8000, 250 * 2 ** Math.min(attempts++, 5)))
  }
  return {
    status: () => state,
    async hotkey(action) {
      const target = connection
      if (!target?.initialized) throw new Error("浮窗正在重连，请稍后重试。")
      await post(target, { type: "event", stream: "hotkey", data: { action } })
      if(target!==connection) throw new Error("浮窗连接已变化，操作结果未确认，请检查当前状态。")
    },
    panelVisibility(visible) {
      if (connection?.ready) void post(connection, { type: "event", stream: "panel.visibility", data: { visible } })
    },
    prefs: () => prefs,
    monitorScale: () => lastMonitorScale,
    activity: () => activity,
    onActivity(cb) {
      hookListeners.activity.add(cb)
      return () => hookListeners.activity.delete(cb)
    },
    onRunFinished(cb) {
      hookListeners.runFinished.add(cb)
      return () => hookListeners.runFinished.delete(cb)
    },
    onPrefs(cb) {
      hookListeners.prefs.add(cb)
      return () => hookListeners.prefs.delete(cb)
    },
    onAnchor(cb) {
      hookListeners.anchor.add(cb)
      return () => hookListeners.anchor.delete(cb)
    },
    async listCharacters() {
      await catalog.refresh()
      return catalog.list()
    },
    media: ({ id, path }) => catalog.read(id, path),
    saveCharacter: (input) => editCharacter("save", input),
    uploadAsset: (input) => editCharacter("upload", input),
    apply: ({ id }) => save({ activeCharacterId: id, entryMode: "pet" }, { explicit: true }),
    patch: (value) => save(value),
    migrate: (value) => save({ ...value, entryMode: "pet" }, { migrate: true }),
    async start() {
      running = true
      await launch()
      syncTypingHook()
    },
    async stop() {
      running = false
      typingHookActive = false
      clearTimeout(restart)
      restart = undefined
      const client = connection
      connection = undefined
      client?.pending.clear()
      const results=await Promise.allSettled([
        client?.process.stop(),
        host.overlayPanel("destroy"),
        host.overlayPanel("typing.disable"),
        saving,
      ])
      const errors=results.filter(r=>r.status==="rejected").map(r=>r.reason?.message || "浮窗资源释放未确认")
      if(errors.length) throw new Error(errors.join("。"))
    },
  }
}
