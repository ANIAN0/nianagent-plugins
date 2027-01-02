import { readFile, realpath, lstat, open } from "node:fs/promises"
import { join, dirname } from "node:path"
import { createInterface } from "node:readline"

const actionCodes = { capture: 1, pin: 2, toggle: 3 }

export async function activate(host) {
  if (process.platform !== "win32")
    throw new Error("截图贴图需要 Windows 桌面。")

  let closed = false
  let current
  let queue = Promise.resolve()
  let lastError = ""
  let sequence = 0
  let lastNotice = 0

  function report(error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!closed && (message !== lastError || Date.now() - lastNotice > 5000)) {
      host.emit("desktop.error", message)
      lastNotice = Date.now()
    }
    lastError = message
  }

  function enqueue(work) {
    const release = host.keepAlive()
    const pending = queue
      .then(() => {
        if (closed) throw new Error("截图贴图正在停用。")
        return work()
      })
      .finally(release)
    // Keep the queue usable after failure while preserving this caller's error.
    queue = pending.catch(report)
    return pending
  }

  async function stop(ui) {
    if (!ui) return
    ui.stopping = true
    await ui.child.stop()
    if (current === ui) current = undefined
  }

  // Only one request is outstanding. Unknown outcomes must never replay a toggle.
  function waitFor(ui, expected, timeout) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          ui.finish(
            new Error(
              expected === "READY"
                ? "截图界面启动超时。"
                : "截图操作未确认，请检查当前窗口。",
            ),
          ),
        timeout,
      )
      ui.expected = expected
      ui.finish = (error) => {
        clearTimeout(timer)
        ui.finish = undefined
        if (error) reject(error)
        else resolve()
      }
    })
  }

  async function start() {
    if (current?.stopping) await stop(current)
    if (current?.child.state === "running") return current
    const child = await host.processes.supervise({
      name: "screen-pin",
      binary: join(import.meta.dirname, "screen-pin.exe"),
      cwd: import.meta.dirname,
      env: { MOON_SCREEN_PIN_DATA: host.directory },
      stdinMode: "pipe",
      onQuiesce: "keep",
    })
    const ui = { child, last: 0, stopping: false }
    current = ui
    if (closed) {
      await stop(ui)
      return ui
    }
    child.stderr.resume()
    const ready = waitFor(ui, "READY", 15000)
    const lines = createInterface({ input: child.stdout })
    lines.on("line", (line) => {
      if (line === ui.expected) ui.finish?.()
      else if (line.startsWith("START_FAILED ")) {
        const detail = Buffer.from(line.slice(13), "base64").toString("utf8")
        ui.finish?.(new Error("截图界面启动失败：" + detail))
      } else if (line.startsWith("WARNING ") && !closed) {
        host.emit(
          "desktop.error",
          Buffer.from(line.slice(8), "base64").toString("utf8"),
        )
      } else if (line.startsWith("IDLE ") && !closed) {
        const last = Number(line.slice(5))
        enqueue(async () => {
          if (current === ui && last === ui.last) await stop(ui)
        })
      } else if (line === "BUSY " + ui.last) {
        ui.finish?.(new Error("请先完成当前截图或编辑。"))
      }
    })
    void child.done.then(({ code }) => {
      lines.close()
      if (current === ui) current = undefined
      const error = new Error("截图进程意外退出，退出码 " + (code ?? "未知"))
      if (ui.finish) ui.finish(error)
      else if (!ui.stopping && !closed) report(error)
    })
    try {
      await ready
      return ui
    } catch (error) {
      await stop(ui)
      throw error
    }
  }

  async function dispatch(action) {
    if (action === "restore") {
      const path = join(host.directory, "desktop-restore.json")
      const contents = await readFile(path, "utf8").catch((error) => {
        if (error.code === "ENOENT") return null
        throw error
      })
      if (contents === null) return
      let marker
      try {
        marker = JSON.parse(contents)
      } catch {
        throw new Error("自动恢复标记损坏。请使用截图快捷键重新加载会话。")
      }
      if (marker?.schemaVersion !== 1) throw new Error("贴图恢复标记版本无效。")
      if (marker.hasVisiblePins !== true) return
    }
    let ui
    try {
      ui = await start()
    } catch (error) {
      // Startup failed before any command was sent.
      if (closed || current) throw error
      ui = await start()
    }
    if (closed) throw new Error("截图贴图正在停用。")
    if (action !== "restore") {
      ui.last = sequence = sequence === 2147483647 ? 1 : sequence + 1
      const accepted = waitFor(ui, "ACK " + ui.last, 5000)
      try {
        await Promise.all([
          accepted,
          ui.child.write("ACTION " + ui.last + " " + action + "\n"),
        ])
      } finally {
        ui.finish?.()
      }
    }
    lastError = ""
  }

  const actions = { region: 1, paste: 2, visibility: 3, "disable-pass-through": 4, restore: "restore" }
  const unsubscribe = host.onHotkey((operation) => {
    if (!closed) enqueue(() => dispatch(actions[operation]))
  })
  host.scope.onDispose(unsubscribe)

  return {
    operations: {
      resourceResolve: {
        async execute({ ref, purpose }) {
          const base = { ref, purpose }
          const match = /^(?:screen-pin\/)?([a-f0-9]{32})(?:\.image)?$/.exec(
            ref.id,
          )
          if (
            ref.provider !== "screen-pin" ||
            !["image", "screenshot"].includes(ref.kind) ||
            !match
          )
            return { ...base, status: "error", message: "截图标识无效。" }
          try {
            const root = await realpath(host.directory)
            const dir = join(root, "screen-pin")
            const file = join(dir, match[1] + ".image")
            const info = await lstat(file)
            if (
              !info.isFile() ||
              info.nlink !== 1 ||
              dirname(await realpath(file)) !== dir
            )
              return { ...base, status: "error", message: "截图路径无效。" }
            const handle = await open(file, "r")
            try {
              const stat = await handle.stat()
              if (stat.ino !== info.ino || stat.dev !== info.dev)
                return { ...base, status: "modified" }
              const bytes = Buffer.alloc(24)
              await handle.read(bytes)
              const mimeType =
                bytes.toString("hex", 0, 8) === "89504e470d0a1a0a" &&
                bytes.toString("ascii", 12, 16) === "IHDR"
                  ? "image/png"
                  : /^GIF8[79]a/.test(bytes.toString("ascii", 0, 6))
                    ? "image/gif"
                    : null
              if (!mimeType || stat.size < 24)
                return { ...base, status: "error", message: "截图内容无效。" }
              const revision = stat.size + "-" + stat.mtimeMs
              if (ref.revision && ref.revision !== revision)
                return { ...base, status: "modified" }
              return {
                ...base,
                status: "available",
                path: file,
                size: stat.size,
                mimeType,
                ref: {
                  ...ref,
                  revision,
                  snapshot: { title: "截图", mimeType },
                },
              }
            } finally {
              await handle.close()
            }
          } catch (error) {
            return {
              ...base,
              status: error?.code === "ENOENT" ? "missing" : "error",
            }
          }
        },
      },
      triggerCapture: {
        async execute({ action = "capture" } = {}) {
          if (closed) throw new Error("截图贴图正在停用。")
          if (!Object.hasOwn(actionCodes, action))
            throw new Error("无效的截图动作。")
          await enqueue(() => dispatch(actionCodes[action]))
          return { accepted: true, action }
        },
      },
    },
    status: () =>
      lastError
        ? "截图界面异常：" + lastError
        : "截图贴图已就绪（原生热键待命）",
    close: async () => {
      closed = true
      unsubscribe()
      current?.finish?.(new Error("截图贴图正在停用。"))
      await queue
      await stop(current)
    },
  }
}
