import { join } from "node:path"
import { agentTools } from "./agent-tools.mjs"

export function activate(host) {
  async function run(command, input, signal) {
    const unknown = command === "ask" || command === "record"
      ? "未确认保存结果，请先检索核对。本次重试应沿用原 requestId。"
      : "无法读取 Decide 的结果，请检查程序与 Memos 连接。"
    let reply, code
    try {
      const proc = await host.processes.exec({
        binary: join(import.meta.dirname, "decide.exe"),
        args: [command, "--stdin", "--json"],
        stdinText: JSON.stringify(input),
        timeoutMs: 110000,
        maxStdoutBytes: 2 * 1024 * 1024,
        signal,
        label: "决策助手",
      })
      reply = JSON.parse(proc.stdout)
      code = proc.code
    } catch {
      signal?.throwIfAborted()
      throw new Error(unknown)
    }
    if (reply?.schemaVersion !== 1 || reply.command !== command) throw new Error(unknown)
    if (reply.ok === false) throw new Error(reply.error?.message || unknown)
    if (code !== 0 || reply.ok !== true || !reply.data) throw new Error(unknown)
    return reply.data
  }
  return agentTools.bind({ operations: {}, async close() {} }, run)
}
