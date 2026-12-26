import {
  authenticateMcpRequest,
  failure,
  handleWorkbenchMcpRequest,
  protocolVersions,
} from "@/server/mcp-server"

export const dynamic = "force-dynamic"
const maxBody = 2 * 1024 * 1024
const headers = { "cache-control": "no-store" }
function reply({ status, payload }: { status: number; payload?: unknown }) {
  return status === 202
    ? new Response(null, { status, headers })
    : Response.json(payload, { status, headers })
}

export async function POST(request: Request) {
  try {
    if (!(await authenticateMcpRequest(request)))
      return reply(
        failure(-32001, "Missing or invalid Workbench MCP token", 401)
      )
  } catch {
    return reply(
      failure(-32603, "工作台 MCP 凭据不可用，请检查独立凭据配置。", 503)
    )
  }
  const type = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase()
  if (type !== "application/json")
    return reply(failure(-32600, "Expected application/json", 415))
  const accept = request.headers.get("accept")
  if (
    accept &&
    !accept
      .toLowerCase()
      .split(",")
      .some((item) => {
        const [mime, ...params] = item.trim().split(";")
        return (
          ["application/json", "application/*", "*/*"].includes(mime.trim()) &&
          !params.some((p) => /^q=0(\.0*)?$/.test(p.trim()))
        )
      })
  )
    return reply(failure(-32600, "Client must accept application/json", 406))
  const version = request.headers.get("mcp-protocol-version")
  if (version !== null && !protocolVersions.includes(version))
    return reply(failure(-32600, "Unsupported MCP protocol version"))
  const tooLarge = () => reply(failure(-32600, "Request exceeds 2 MiB", 413))
  if (Number(request.headers.get("content-length")) > maxBody) return tooLarge()
  let body: unknown
  try {
    const chunks: Uint8Array[] = []
    let size = 0
    const reader = request.body?.getReader()
    if (reader) {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > maxBody) {
          void reader.cancel().catch(() => {})
          return tooLarge()
        }
        chunks.push(value)
      }
    }
    body = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))
    )
  } catch {
    return reply(failure(-32700, "Invalid JSON"))
  }
  return reply(await handleWorkbenchMcpRequest(body, request.signal))
}

export function GET() {
  return new Response(null, {
    status: 405,
    headers: { ...headers, allow: "POST" },
  })
}
export const DELETE = GET
