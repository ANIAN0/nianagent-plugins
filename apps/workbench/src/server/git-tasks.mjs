import { trackBackgroundWrite } from "./workbench-requests"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { redactSensitive } from "../../../../packages/plugin-app-kit/src/redact.mjs"

export function execGit({
  binary,
  args,
  cwd,
  signal,
  env,
  timeoutMs,
  maxStdoutBytes,
  maxStderrBytes,
}) {
  if (!["git", "gh"].includes(binary))
    throw new Error("仅支持 Git 和 GitHub CLI。")
  const environment = { ...process.env, ...env }
  for (const name of Object.keys(environment)) {
    if (name.startsWith("MOON_")) delete environment[name]
  }
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      cwd,
      windowsHide: true,
      env: environment,
      stdio: ["ignore", "pipe", "pipe"],
      signal: AbortSignal.any(
        [signal, AbortSignal.timeout(timeoutMs)].filter(Boolean)
      ),
    })
    let stdout = Buffer.alloc(0),
      stderr = Buffer.alloc(0)
    child.stdout.on("data", (chunk) => {
      stdout = Buffer.concat([stdout, chunk]).subarray(-maxStdoutBytes)
    })
    child.stderr.on("data", (chunk) => {
      stderr = Buffer.concat([stderr, chunk]).subarray(-maxStderrBytes)
    })
    child.once("error", reject)
    child.once("close", (code) =>
      resolve({
        code,
        stdout: stdout.toString(),
        stderr: redactSensitive(stderr.toString()),
      })
    )
  })
}

export function createTasks() {
  const active = new Map()
  const recent = new Map()
  return {
    get: (id) => active.get(id) ?? recent.get(id),
    run({ execute }) {
      const id = randomUUID()
      const controller = new AbortController()
      const { signal } = controller
      const done = trackBackgroundWrite(
        Promise.resolve().then(() => execute({ signal }))
      )
        .then(
          (result) => ({ phase: "done", result }),
          (error) => ({
            phase: signal.aborted ? "cancelled" : "failed",
            error: redactSensitive(error.message),
          })
        )
        .finally(() => {
          active.delete(id)
          recent.set(id, task)
          if (recent.size > 100) recent.delete(recent.keys().next().value)
        })
      const task = { id, done, cancel: () => controller.abort() }
      active.set(id, task)
      return task
    },
  }
}
