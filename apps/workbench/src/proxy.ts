import { createHash } from "node:crypto"
import { readFile, unlink } from "node:fs/promises"
import { dirname, join } from "node:path"
import { NextResponse, type NextRequest } from "next/server"
import { isPreviewHost } from "./server/notes/preview.mjs"
import {
  classifyPreviewPath,
  creatorPreviewId,
  previewContentRoute,
  previewHostHeader,
  previewPathHeader,
} from "@/server/preview-routing"
import { workbenchPort } from "@/server/workbench-port"
import {
  connectionConfig,
  enabledModules,
  isPluginRpcPath,
  moduleForPath,
  workbenchIsUpdating,
} from "@/server/workbench-modules"
import {
  matchesWorkbenchToken,
  rpcBrowserCredential,
  workbenchCookie,
  workbenchTokenHeader,
} from "@/server/workbench-auth"

async function consumeInvitation(
  invitation: string,
  path: string,
  token: string
) {
  const config = connectionConfig()
  if (!config || !/^[A-Za-z0-9_-]{32}$/.test(invitation)) return false
  const file = join(dirname(config), "workbench-invitations", invitation)
  try {
    const grant = JSON.parse(await readFile(file, "utf8"))
    if (
      grant.path !== path ||
      !(grant.expires > Date.now()) ||
      grant.instance !== createHash("sha256").update(token).digest("hex")
    )
      return false
    // Only the request that removes the invitation can claim it.
    await unlink(file)
    return true
  } catch {
    return false
  }
}

export async function proxy(request: NextRequest) {
  const port = workbenchPort()
  const host = request.headers.get("host")
  if (host === `127.0.0.1:${port}` || host === `localhost:${port}`) {
    if (request.nextUrl.pathname === previewContentRoute || request.nextUrl.pathname === "/api/creator/content") {
      return new NextResponse(null, { status: 404 })
    }
    const origin = request.headers.get("origin")
    const pluginRpc = isPluginRpcPath(request.nextUrl.pathname)
    const standaloneMcp = request.nextUrl.pathname === "/api/mcp"
    const headers = new Headers(request.headers)
    const token = process.env.MOON_WORKBENCH_LINK_TOKEN
    const site = headers.get("sec-fetch-site")
    const api = request.nextUrl.pathname.startsWith("/api/")
    const path = request.nextUrl.pathname
    // Native consumers exchange a one-use link for access to this API path only.
    const apiGrant =
      token && api
        ? createHash("sha256").update(`api:${path}:${token}`).digest("hex")
        : undefined
    const trusted =
      !!token &&
      (matchesWorkbenchToken(headers.get(workbenchTokenHeader), token) ||
        (!!apiGrant &&
          matchesWorkbenchToken(
            request.cookies.get(workbenchCookie(port))?.value,
            apiGrant
          )))
    if (
      !pluginRpc &&
      (api || !["GET", "HEAD"].includes(request.method)) &&
      ((origin !== null && origin !== `http://${host}`) ||
        (site !== null && site !== "same-origin") ||
        (!trusted &&
          !standaloneMcp &&
          !["GET", "HEAD"].includes(request.method) &&
          origin === null))
    )
      return NextResponse.json({ error: "仅允许工作台同源访问。" }, { status: 403 })

    if (token) {
      const cookie = workbenchCookie(port)
      const invitation = request.nextUrl.searchParams.get(
        "moonWorkbenchSession"
      )
      if (invitation !== null) {
        if (
          request.method !== "GET" ||
          !(await consumeInvitation(
            invitation,
            request.nextUrl.pathname,
            token
          ))
        )
          return new NextResponse(null, { status: 403 })
        const clean = new URL(`http://${host}`)
        clean.pathname = request.nextUrl.pathname
        clean.search = request.nextUrl.search
        clean.searchParams.delete("moonWorkbenchSession")
        const response = NextResponse.redirect(clean, {
          headers: {
            "content-security-policy": "frame-ancestors 'none'",
            "referrer-policy": "no-referrer",
            "cache-control": "no-store",
          },
        })
        if (apiGrant) {
          response.cookies.set(cookie, apiGrant, {
            httpOnly: true,
            sameSite: "strict",
            path,
          })
          return response
        }
        response.cookies.set(cookie, rpcBrowserCredential(token), {
          httpOnly: true,
          sameSite: "strict",
          path: "/api/plugins",
        })
        return response
      }
    }
    // Browser sessions cannot supply an Agent identity for the audit trail.
    if (!token || !matchesWorkbenchToken(headers.get(workbenchTokenHeader), token)) {
      headers.delete("x-moon-actor")
      headers.delete("x-moon-source")
    }
    // Only the dedicated gateway can consume Moon credentials.
    if (!pluginRpc) headers.delete(workbenchTokenHeader)
    const owner = moduleForPath(request.nextUrl.pathname)
    if (owner && (await workbenchIsUpdating(owner.id)))
      return NextResponse.json({ error: "工作台正在更新。" }, { status: 503 })
    if (owner && !(await enabledModules()).includes(owner))
      return NextResponse.json({ error: "工作台模块已停用。" }, { status: 404 })
    headers.delete(previewHostHeader)
    headers.delete(previewPathHeader)
    return NextResponse.next({
      request: { headers },
      headers: { "content-security-policy": "frame-ancestors 'none'" },
    })
  }
  const creator = creatorPreviewId(host, port)
  if (!host || (!creator && !isPreviewHost(host, port))) {
    return new NextResponse(null, { status: 404 })
  }
  if (request.method !== "GET") {
    return new NextResponse(null, { status: 405, headers: { allow: "GET" } })
  }

  const path = request.nextUrl.pathname
  if (!classifyPreviewPath(path)) return new NextResponse(null, { status: 404 })
  if (await workbenchIsUpdating(creator ? "creator" : "notes"))
    return new NextResponse(null, { status: 503 })
  if (!(await enabledModules()).some((module) => module.id === (creator ? "creator" : "notes")))
    return new NextResponse(null, { status: 404 })

  const destination = new URL(creator ? "/api/creator/content" : previewContentRoute, request.url)
  // Next can replace Host during an internal rewrite. Preserve the checked value.
  const headers = new Headers(request.headers)
  headers.delete("authorization")
  headers.delete("cookie")
  headers.set(previewHostHeader, host)
  headers.set(previewPathHeader, path)
  return NextResponse.rewrite(destination, { request: { headers } })
}
