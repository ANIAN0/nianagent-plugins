import { createHash } from "node:crypto"
import { readFile, unlink } from "node:fs/promises"
import { dirname, join } from "node:path"
import { NextResponse, type NextRequest } from "next/server"
import { isPreviewHost } from "./server/notes/preview.mjs"
import {
  classifyPreviewPath,
  previewContentRoute,
  previewHostHeader,
  previewPathHeader,
} from "@/server/preview-routing"
import { workbenchPort } from "@/server/workbench-port"
import {
  enabledModules,
  isPluginRpcPath,
  moduleForPath,
  workbenchIsUpdating,
} from "@/server/workbench-modules"
import {
  matchesWorkbenchToken,
  workbenchCookie,
  workbenchTokenHeader,
} from "@/server/workbench-auth"

async function consumeInvitation(invitation: string, path: string, token: string) {
  const config = process.env.MOON_WORKBENCH_PLUGIN_CONFIG
  if (!config || !/^[A-Za-z0-9_-]{32}$/.test(invitation)) return false
  const file = join(dirname(config), "workbench-invitations", invitation)
  try {
    const grant = JSON.parse(await readFile(file, "utf8"))
    if (grant.path !== path || !(grant.expires > Date.now()) ||
      grant.instance !== createHash("sha256").update(token).digest("hex")) return false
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
    if (request.nextUrl.pathname === previewContentRoute) {
      return new NextResponse(null, { status: 404 })
    }
    const origin = request.headers.get("origin")
    const pluginRpc = isPluginRpcPath(request.nextUrl.pathname)
    if (
      !pluginRpc &&
      request.nextUrl.pathname.startsWith("/api/") &&
      origin !== null &&
      origin !== `http://127.0.0.1:${port}` &&
      origin !== `http://localhost:${port}`
    ) {
      return NextResponse.json(
        { error: "仅允许工作台同源访问。" },
        { status: 403 }
      )
    }
    const headers = new Headers(request.headers)
    const token = process.env.MOON_WORKBENCH_LINK_TOKEN
    if (token) {
      const cookie = workbenchCookie(port)
      const invitation = request.nextUrl.searchParams.get(
        "moonWorkbenchSession"
      )
      if (invitation !== null) {
        if (request.method !== "GET" ||
          !(await consumeInvitation(invitation, request.nextUrl.pathname, token)))
          return new NextResponse(null, { status: 403 })
        const targetHost =
          host === `127.0.0.1:${port}` || host === `localhost:${port}`
            ? host
            : `127.0.0.1:${port}`
        const clean = new URL(
          `${request.nextUrl.pathname}${request.nextUrl.search}`,
          `http://${targetHost}`
        )
        clean.searchParams.delete("moonWorkbenchSession")
        const response = NextResponse.redirect(clean, {
          headers: {
            "content-security-policy": "frame-ancestors 'none'",
            "referrer-policy": "no-referrer",
            "cache-control": "no-store",
          },
        })
        response.cookies.set(cookie, token, {
          httpOnly: true,
          sameSite: "strict",
          path: "/",
        })
        return response
      }
      // The plugin gateway checks its own credentials and exact origin.
      if (!pluginRpc) {
        if (
          !matchesWorkbenchToken(headers.get(workbenchTokenHeader), token) &&
          !matchesWorkbenchToken(request.cookies.get(cookie)?.value, token)
        )
          return new NextResponse(null, { status: 403 })
        headers.delete(workbenchTokenHeader)
      }
    }
    const owner = moduleForPath(request.nextUrl.pathname)
    if (owner && await workbenchIsUpdating())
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
  if (!host || !isPreviewHost(host, port)) {
    return new NextResponse(null, { status: 404 })
  }
  if (request.method !== "GET") {
    return new NextResponse(null, { status: 405, headers: { allow: "GET" } })
  }

  const path = request.nextUrl.pathname
  if (!classifyPreviewPath(path)) return new NextResponse(null, { status: 404 })
  if (await workbenchIsUpdating()) return new NextResponse(null, { status: 503 })
  if (!(await enabledModules()).some(module => module.id === "notes"))
    return new NextResponse(null, { status: 404 })

  const destination = new URL(previewContentRoute, request.url)
  // Next can replace Host during an internal rewrite. Preserve the checked value.
  const headers = new Headers(request.headers)
  headers.delete("authorization")
  headers.delete("cookie")
  headers.set(previewHostHeader, host)
  headers.set(previewPathHeader, path)
  return NextResponse.rewrite(destination, { request: { headers } })
}
