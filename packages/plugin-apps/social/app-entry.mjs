import { business } from "./business.mjs"
import { emitWorkbenchNotice } from "@moon/plugin-app-kit/workbench-notice.mjs"
import { createInterface } from "node:readline"
import { mkdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { operations } from "./contract.mjs"

export async function activate(host) {
  const service = host.workbench(operations)
  const exeName = process.platform === "win32" ? "social.exe" : "social"
  const exePath = join(import.meta.dirname, exeName)
  const dataDir = host.directory
  let child = null

  async function stopEngine() {
    const proc = child
    if (proc) {
      await proc.stop()
      await proc.done
    }
  }

  let starting
  function startEngine() {
    starting ??= launch().finally(() => {
      starting = undefined
    })
    return starting
  }
  async function launch() {
    if (child) return
    const cfg = host.configuration ?? {}
    mkdirSync(dataDir, { recursive: true })
    const args = ["serve", "--data-dir", dataDir, "--port", "0"]
    if (typeof cfg.galleryDlPath === "string" && cfg.galleryDlPath.trim()) {
      args.push("--gallery-dl", cfg.galleryDlPath.trim())
    }
    if (typeof cfg.mediaExePath === "string" && cfg.mediaExePath.trim()) {
      args.push("--media-exe", cfg.mediaExePath.trim())
    }
    const proc = await host.processes.supervise({
      name: "social",
      binary: exePath,
      env: {
        MOON_SOCIAL_SCOPED: "1",
        MOON_NATIVE_APPLICATIONS: join(
          dataDir,
          "..",
          "native-applications.json"
        ),
      },
      args,
      onQuiesce: "stop",
      onUpdate: "stop",
    })
    child = proc
    const lines = createInterface({ input: proc.stdout })
    proc.stderr.resume()
    let enginePid
    proc.done.then(() => {
      const file = join(dataDir, "runtime.json")
      try {
        if (
          enginePid &&
          JSON.parse(readFileSync(file, "utf8")).pid === enginePid
        )
          rmSync(file, { force: true })
      } catch {
        /* The service normally removes its own pointer. */
      }
      if (child === proc) {
        child = null
        host.reportActivity?.(0)
      }
      lines.close()
    })
    // The Go service publishes its endpoint before writing the startup line.
    try {
      const ready = await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Social 引擎启动超时。")),
          15000
        )
        lines.once("line", (line) => {
          clearTimeout(timer)
          resolve(line)
          lines.on("line", (event) => {
            if (child !== proc) return
            try {
              const data = JSON.parse(event)
              if (Number.isInteger(data.activeJobs))
                host.reportActivity?.(data.activeJobs)
              if (data.delivery && data.state) {
                const platform = {
                  xhs: "小红书",
                  douyin: "抖音",
                  wechat: "公众号",
                }[data.platform]
                emitWorkbenchNotice(host, {
                  revision: data.revision,
                  restored: data.restored === true,
                  resolved: data.resolved === true,
                  pageId: "social",
                  target: "publishing." + data.delivery,
                  context: { deliveryId: data.delivery },
                  message: data.resolved ? "" : (platform ?? "发布中心") + " · " + ({
                    failed: "发布未完成，请查看原因",
                    needs_review: "请核对平台上的发布结果",
                    missed: "已错过发布时间，请处理",
                    manual: "请前往创作后台发布并回填链接",
                    submitted: "已提交，请核对发布结果",
                    prepared: "填写检查已完成，请核对",
                    awaiting_qr: "等待管理员扫码",
                  }[data.state] ?? "有一条发布记录待处理"),
                })
              }
            } catch {
              /* Ignore unrelated output. */
            }
          })
        })
        lines.once("close", () => {
          clearTimeout(timer)
          reject(new Error("Social 引擎启动时退出。"))
        })
      })
      const info = JSON.parse(ready)
      enginePid = info.pid
      if (info.state !== "ready" || !info.token || child !== proc)
        throw new Error("Social 引擎未就绪。")
    } catch (error) {
      await proc.stop()
      throw error
    }
  }

  await startEngine()

  const application = {
    operations: {
      status: {
        ...service.baseOperations.status,
        async execute(...args) {
          await startEngine()
          return service.baseOperations.status.execute(...args)
        },
      },
    },
    status: () => {
      const base =
        typeof service.statusText === "function"
          ? service.statusText()
          : service.statusText
      return child ? base : `${base}（social 引擎未运行）`
    },
    async quiesce() {
      await stopEngine()
      return service.quiesce()
    },
    async resume() {
      await startEngine()
      return service.resume()
    },
    async close() {
      try {
        await stopEngine()
      } finally {
        await service.close()
      }
    },
  }
  // The UI status operation issues a browser login link. Only probe readiness here.
  return business.bind(application, {
    ...service,
    async isRunning() {
      await startEngine()
      return service.isRunning()
    },
    async probeStatus() {
      await startEngine()
      return { running: await service.isRunning(), engineRunning: !!child }
    },
  })
}
