import { execFile } from "node:child_process"
import { activate } from "./host.mjs"

const controller = new AbortController()
for (const event of ["SIGINT", "SIGTERM"]) {
  process.once(event, () => controller.abort())
}

function exec({ binary, args, stdinText, timeoutMs, maxStdoutBytes }) {
  const signal = controller.signal
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    let failure
    const child = execFile(
      binary,
      args,
      { windowsHide: true, maxBuffer: maxStdoutBytes },
      (error, stdout) => {
        clearTimeout(timer)
        signal.removeEventListener("abort", cancel)
        if (failure || error) reject(failure || error)
        else resolve({ code: 0, stdout })
      }
    )
    function stop(error) {
      if (failure || !child.pid || child.exitCode !== null) return
      failure = error
      if (process.platform === "win32") {
        execFile(
          "taskkill.exe",
          ["/PID", String(child.pid), "/T", "/F"],
          { windowsHide: true, timeout: 5000 },
          (error) => {
            if (error && child.exitCode === null) child.kill()
          }
        )
      } else child.kill()
    }
    const cancel = () => stop(new Error("任务已取消"))
    const timer = setTimeout(() => stop(new Error("处理超时")), timeoutMs)
    signal.addEventListener("abort", cancel, { once: true })
    child.stdin.on("error", stop)
    child.stdin.end(stdinText)
  })
}

const [folderId, start = "0", count = "20", mode, intent] =
  process.argv.slice(2)
const app = activate({ processes: { exec } })
const operations = Object.fromEntries(
  Object.entries(app.operations).map(([name, op]) => [
    name,
    { execute: (input) => op.execute(input, {}, controller.signal) },
  ])
)

async function request() {
  if (folderId === "--help")
    return operations.tool_eagle_help.execute({ topic: process.argv[3] })
  if (folderId === "--evaluate") {
    const chunks = []
    for await (const chunk of process.stdin) chunks.push(chunk)
    return operations.tool_eagle_evaluate.execute(
      JSON.parse(Buffer.concat(chunks).toString("utf8"))
    )
  }
  if (!folderId) return operations.tool_eagle_library.execute({})
  if (mode === "raw")
    return operations.tool_eagle_raw.execute({
      folderId,
      ids: start.split(","),
    })
  if (mode === "develop" || mode === "iterate") {
    return operations["tool_eagle_" + mode].execute({
      folderId,
      id: start,
      ev: Number(count),
      ...(mode === "iterate" ? { intent } : {}),
    })
  }
  const page = { folderId, offset: Number(start), limit: Number(count) }
  if (mode === "quality") return operations.tool_eagle_quality.execute(page)
  return operations.tool_eagle_review.execute({
    ...page,
    images: mode !== "metadata",
  })
}

const reply = await request().catch((error) => {
  if (!controller.signal.aborted) throw error
  return { isError: true, content: [{ text: "任务已取消" }] }
})
if (reply.isError) {
  console.error(reply.content[0].text)
  process.exitCode = 1
} else {
  const data = JSON.parse(reply.content[0].text)
  if (mode === "iterate")
    data.images = reply.content.slice(1).map((x) => x.data)
  else if (reply.content[1]) data.jpeg = reply.content[1].data
  console.log(JSON.stringify(data))
}
