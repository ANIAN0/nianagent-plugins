import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, rm } from "node:fs/promises"
import { spawn } from "node:child_process"
import { join } from "node:path"

function frameworkRoot() {
  const systemRoot =
    process.env.SystemRoot || process.env.SYSTEMROOT || "C:\\Windows"
  return join(systemRoot, "Microsoft.NET", "Framework64", "v4.0.30319")
}

async function listSourceFiles(sourceDir) {
  const names = (await readdir(sourceDir))
    .filter((name) => name.endsWith(".cs"))
    .sort()
  return names.map((name) => join(sourceDir, name))
}

async function computeSourceHash(files) {
  const hash = createHash("sha256")
  for (const file of files) {
    hash.update(file)
    hash.update("\0")
    hash.update(await readFile(file))
  }
  return hash.digest("hex").slice(0, 12)
}

async function ensureCompiledExe(dataDir, sourceDir, onChild) {
  const fx = frameworkRoot()
  const csc = join(fx, "csc.exe")
  if (!existsSync(csc)) return null

  const files = await listSourceFiles(sourceDir)
  if (files.length === 0) return null

  const hash = await computeSourceHash(files)
  const binDir = join(dataDir, "screen-pin", "bin")
  const exePath = join(binDir, `screen-pin-${hash}.exe`)
  if (existsSync(exePath)) return exePath

  await mkdir(binDir, { recursive: true })
  const tmpPath = join(binDir, `screen-pin-${hash}.${process.pid}.tmp.exe`)
  const refs = [
    join(fx, "System.dll"),
    join(fx, "System.Windows.Forms.dll"),
    join(fx, "System.Drawing.dll"),
    join(fx, "System.Xml.dll"),
    join(fx, "System.Core.dll"),
    join(fx, "System.IO.Compression.dll"),
    join(fx, "System.Runtime.Serialization.dll"),
    join(fx, "WPF", "UIAutomationClient.dll"),
    join(fx, "WPF", "UIAutomationTypes.dll"),
    join(fx, "WPF", "WindowsBase.dll"),
  ]
  const args = [
    "/nologo",
    "/optimize+",
    "/target:winexe",
    `/out:${tmpPath}`,
    ...refs.map((ref) => `/reference:${ref}`),
    ...files,
  ]

  await new Promise((resolve, reject) => {
    const child = spawn(csc, args, {
      cwd: sourceDir,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })
    onChild?.(child)
    let output = ""
    child.stdout?.on("data", (chunk) => {
      output += chunk.toString("utf8")
    })
    child.stderr?.on("data", (chunk) => {
      output += chunk.toString("utf8")
    })
    child.once("error", reject)
    child.once("close", (code) => {
      onChild?.(null)
      if (code === 0) resolve()
      else reject(new Error(output.trim() || `csc.exe 退出码 ${code}`))
    })
  })

  try {
    const { rename } = await import("node:fs/promises")
    await rename(tmpPath, exePath)
  } catch {
    await rm(tmpPath, { force: true }).catch(() => {})
    if (!existsSync(exePath)) return null
  }
  return exePath
}

function parseVisiblePinsXml(xml) {
  if (!/<PinSession\b/i.test(xml)) return null
  if (/<Hidden>\s*true\s*<\/Hidden>/i.test(xml)) return false
  // 匹配根级当前分组（位于 Pins 之后或之前，排除 PinRecord 内部的 Group）
  const withoutPins = xml.replace(/<Pins\b[\s\S]*?<\/Pins>/i, "")
  const currentGroup =
    withoutPins.match(/<Group>([\s\S]*?)<\/Group>/i)?.[1]?.trim() || "默认"
  const records = xml.match(/<PinRecord\b[\s\S]*?<\/PinRecord>/gi) || []
  for (const record of records) {
    if (!/<Closed>\s*false\s*<\/Closed>/i.test(record)) continue
    const group =
      record.match(/<Group>([\s\S]*?)<\/Group>/i)?.[1]?.trim() || "默认"
    if (group === currentGroup) return true
  }
  return false
}

async function hasVisibleSavedPins(dataDir) {
  const base = join(dataDir, "screen-pin", "session.xml")
  for (const file of [base, `${base}.bak`]) {
    try {
      const xml = await readFile(file, "utf8")
      const parsed = parseVisiblePinsXml(xml)
      if (parsed !== null) return parsed
    } catch {
      // 主文件不存在或损坏时尝试 .bak 回退
    }
  }
  return false
}

export async function activate(host) {
  if (process.platform !== "win32")
    throw new Error("截图贴图需要 Windows 桌面。")

  let closed = false
  let uiProcess = null
  let spawningChild = null
  let uiStarting = null
  let lastUiError = ""

  const terminateChild = (proc) => {
    if (!proc || proc.exitCode !== null || proc.killed) return Promise.resolve()
    try {
      proc.stdin?.end()
    } catch {
      // ignore
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          proc.kill()
        } catch {
          // ignore
        }
        resolve()
      }, 1500)
      proc.once("exit", () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  const spawnUi = async () => {
    if (closed) return null
    if (uiProcess && uiProcess.exitCode === null && !uiProcess.killed)
      return uiProcess
    if (uiStarting) return await uiStarting

    uiStarting = (async () => {
      let compileError = ""
      const exePath = await ensureCompiledExe(
        host.directory,
        import.meta.dirname,
        (child) => {
          spawningChild = child
          if (closed && child) {
            try {
              child.kill()
            } catch {
              // ignore
            }
          }
        }
      ).catch((error) => {
        compileError = error instanceof Error ? error.message : String(error)
        return null
      })
      if (closed) return null

      const env = {
        ...process.env,
        MOON_SCREEN_PIN_DATA: host.directory,
      }

      const child = exePath
        ? spawn(exePath, [], {
            cwd: import.meta.dirname,
            env,
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
          })
        : spawn(
            join(
              process.env.SystemRoot || process.env.SYSTEMROOT || "C:\\Windows",
              "System32",
              "WindowsPowerShell",
              "v1.0",
              "powershell.exe"
            ),
            [
              "-NoProfile",
              "-NonInteractive",
              "-STA",
              "-Command",
              [
                "$ErrorActionPreference='Stop'; try {",
                "$refs=@('System','System.Windows.Forms','System.Drawing','System.Xml','System.Core','System.IO.Compression','System.Runtime.Serialization','UIAutomationClient','UIAutomationTypes','WindowsBase')",
                "$assemblies=foreach($ref in $refs){ Add-Type -AssemblyName $ref; ([AppDomain]::CurrentDomain.GetAssemblies() | Where-Object { $_.GetName().Name -eq $ref } | Select-Object -First 1).Location }",
                "Add-Type -Path (Get-ChildItem -LiteralPath . -Filter '*.cs').FullName -ReferencedAssemblies $assemblies",
                "[MoonScreenPin]::Run()",
                "} catch { $detail=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_.Exception.Message)); [Console]::WriteLine('START_FAILED '+$detail); exit 1 }",
              ].join("\n"),
            ],
            {
              cwd: import.meta.dirname,
              env,
              stdio: ["pipe", "pipe", "pipe"],
              windowsHide: true,
            }
          )

      spawningChild = child
      // 防止子进程空闲退出瞬间写入 stdin 触发未捕获的 EPIPE 导致共享 Node 宿主退出
      child.stdin?.on("error", () => {
        if (uiProcess === child) uiProcess = null
      })

      child.once("exit", () => {
        if (spawningChild === child) spawningChild = null
        if (uiProcess === child) uiProcess = null
      })

      await new Promise((resolve, reject) => {
        let buffer = ""
        const onData = (chunk) => {
          buffer += chunk.toString("utf8")
          let nl
          while ((nl = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, nl).trim()
            buffer = buffer.slice(nl + 1)
            if (line === "READY") {
              cleanup()
              resolve()
              return
            }
            if (line.startsWith("START_FAILED ")) {
              cleanup()
              const detail = Buffer.from(
                line.slice("START_FAILED ".length),
                "base64"
              ).toString("utf8")
              const prefix = compileError
                ? `截图编译回退失败（编译错误：${compileError}）：`
                : "截图贴图启动失败："
              reject(new Error(`${prefix}${detail}`))
              return
            }
          }
        }
        const onError = (err) => {
          cleanup()
          reject(err)
        }
        const onExit = (code) => {
          cleanup()
          reject(new Error(`截图界面进程提前退出（${code ?? "unknown"}）。`))
        }
        const timer = setTimeout(() => {
          cleanup()
          try {
            child.kill()
          } catch {
            // ignore
          }
          reject(new Error("截图界面进程启动超时。"))
        }, 15000)
        const cleanup = () => {
          clearTimeout(timer)
          child.stdout?.off("data", onData)
          child.off("error", onError)
          child.off("exit", onExit)
        }
        child.stdout?.on("data", onData)
        child.once("error", onError)
        child.once("exit", onExit)
      })

      spawningChild = null
      if (closed) {
        await terminateChild(child)
        return null
      }
      uiProcess = child
      lastUiError = ""
      return child
    })()

    try {
      return await uiStarting
    } finally {
      uiStarting = null
    }
  }

  const writeAction = (child, action) =>
    new Promise((resolve, reject) => {
      if (
        !child.stdin ||
        child.stdin.destroyed ||
        !child.stdin.writable ||
        child.exitCode !== null ||
        child.killed
      ) {
        reject(new Error("截图界面进程已关闭。"))
        return
      }
      child.stdin.write(`ACTION ${action}\n`, (err) => {
        if (err) reject(err)
        else resolve()
      })
    })

  const dispatchAction = async (action) => {
    if (closed) return
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const child = await spawnUi()
        if (!child || closed) return
        await writeAction(child, action)
        lastUiError = ""
        return
      } catch (error) {
        if (attempt === 0 && !closed) {
          uiProcess = null
          continue
        }
        lastUiError = error instanceof Error ? error.message : String(error)
      }
    }
  }

  const stopHotkey = host.onScreenPinHotkey((action) => {
    void dispatchAction(action)
  })
  host.scope.onDispose(stopHotkey)

  try {
    await host.setScreenPinHotkeysEnabled(true)
  } catch (error) {
    stopHotkey()
    await host.setScreenPinHotkeysEnabled(false).catch(() => {})
    throw error
  }

  // 仅当上次会话存在未隐藏、未关闭的可见贴图时才恢复界面；否则保持 0 常驻 UI 进程。
  if (await hasVisibleSavedPins(host.directory)) {
    void spawnUi().catch((error) => {
      lastUiError = error instanceof Error ? error.message : String(error)
    })
  }
  const releaseKeepAlive = host.keepAlive?.()

  return {
    status: () =>
      lastUiError
        ? `截图界面异常：${lastUiError}`
        : "F1 截图、F3 剪贴板贴图已就绪（原生热键待命）",
    close: async () => {
      releaseKeepAlive?.()
      closed = true
      stopHotkey()
      // 先立即注销 Rust 全局热键，避免子进程退出超时导致热键残留占用
      const unregister = host.setScreenPinHotkeysEnabled(false)
      const activeSpawn = spawningChild
      spawningChild = null
      if (activeSpawn && activeSpawn.exitCode === null && !activeSpawn.killed) {
        try {
          activeSpawn.kill()
        } catch {
          // ignore
        }
      }
      const proc = uiProcess
      uiProcess = null
      await Promise.all([
        unregister,
        terminateChild(proc),
        uiStarting ? uiStarting.catch(() => {}) : Promise.resolve(),
      ])
    },
  }
}
