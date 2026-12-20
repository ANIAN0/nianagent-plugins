import { createHmac } from "node:crypto"
import { readFile } from "node:fs/promises"
import type { NextRequest } from "next/server"
import {
  matchesWorkbenchToken,
  rpcBrowserCredential,
  workbenchCookie,
  workbenchTokenHeader,
} from "@/server/workbench-auth"
import {
  developmentEndpoint,
  isWorkbenchPluginEnabled,
  workbenchIsUpdating,
} from "@/server/workbench-modules"
import { workbenchPort } from "@/server/workbench-port"

const responseHeaders = {
  "cache-control": "no-store",
  "content-security-policy": "frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
}

function reject(status: number, error: string) {
  return Response.json({ error }, { status, headers: responseHeaders })
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ pluginId: string; operation: string }> }
) {
  const port = workbenchPort()
  const host = request.headers.get("host")
  const origin = request.headers.get("origin")
  const fetchSite = request.headers.get("sec-fetch-site")
  if (
    (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) ||
    (origin !== null && origin !== `http://${host}`) ||
    (fetchSite !== null && fetchSite !== "same-origin")
  )
    return reject(403, "仅允许工作台同源访问。")

  const token = process.env.MOON_WORKBENCH_LINK_TOKEN
  if (!token) return reject(403, "工作台会话无效，请从 Moon 重新打开。")
  const tokenMatches = matchesWorkbenchToken(
    request.headers.get(workbenchTokenHeader),
    token
  )
  const cookieMatches = origin !== null && matchesWorkbenchToken(
    request.cookies.get(workbenchCookie(port))?.value,
    rpcBrowserCredential(token)
  )
  if (!tokenMatches && !cookieMatches)
    return reject(403, "工作台会话无效，请从 Moon 重新打开。")

  const { pluginId, operation } = await context.params
  if (
    !/^[a-z][a-z0-9-]{0,63}$/.test(pluginId) ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(operation)
  )
    return reject(400, "插件或操作标识无效。")
  try {
    if (await workbenchIsUpdating(pluginId)) return reject(503, "工作台正在更新。")
    if (!(await isWorkbenchPluginEnabled(pluginId)))
      return reject(404, "插件未启用。")
  } catch {
    return reject(503, "无法读取工作台插件配置。")
  }

  const contentType = request.headers.get("content-type")?.split(";", 1)[0]
  if (contentType?.trim().toLowerCase() !== "application/json")
    return reject(415, "插件操作需要 JSON 请求体。")
  let rpcUrl = process.env.MOON_CORE_RPC_URL
  let rpcToken = process.env.MOON_CORE_RPC_TOKEN
  const file = developmentEndpoint()
  if (file) {
    try {
      const { url, nonce, signature } = JSON.parse(await readFile(file, "utf8"))
      const sign = (text: string) => createHmac("sha256", token).update(text).digest("base64url")
      if (!matchesWorkbenchToken(signature, sign(`endpoint:${nonce}:${url}`)))
        return reject(403, "开发服务连接已变化，请重新连接。")
      rpcUrl = url
      rpcToken = sign(`rpc:${nonce}`)
    } catch {
      return reject(503, "请在 Moon 的开发者页面连接工作台。")
    }
  }
  if (!rpcToken || !rpcUrl || !/^http:\/\/127\.0\.0\.1:\d+\/pluginCall$/.test(rpcUrl))
    return reject(503, "核心工作台 RPC 未连接。")

  try {
    const url = new URL(rpcUrl)
    url.search = new URLSearchParams({ id: pluginId, operation }).toString()
    const options: RequestInit & { duplex: "half" } = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-moon-core-rpc-token": rpcToken,
      },
      body: request.body,
      duplex: "half",
      cache: "no-store",
      redirect: "error",
      signal: request.signal,
    }
    const response = await fetch(url, options)
    return new Response(response.body, {
      status: response.status,
      headers: { ...responseHeaders, "content-type": "application/json; charset=utf-8" },
    })
  } catch {
    return reject(502, "核心工作台 RPC 无法访问。")
  }
}
