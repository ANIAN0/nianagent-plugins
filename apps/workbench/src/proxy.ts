import { timingSafeEqual } from "node:crypto"
import { NextResponse, type NextRequest } from "next/server"
import { isPreviewHost } from "./server/notes/preview.mjs"
import {
  classifyPreviewPath,
  previewContentRoute,
  previewHostHeader,
  previewPathHeader,
} from "@/server/preview-routing"
import { workbenchPort } from "@/server/workbench-port"
import { enabledModules, moduleForPath, workbenchIsUpdating } from "@/server/workbench-modules"

export async function proxy(request: NextRequest) {
  const port = workbenchPort()
  const host = request.headers.get("host")
  if (host === `127.0.0.1:${port}` || host === `localhost:${port}`) {
    if (request.nextUrl.pathname === previewContentRoute) {
      return new NextResponse(null, { status: 404 })
    }
    const origin = request.headers.get("origin")
    if (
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
      const matches = (value: string | null | undefined) => {
        const actual = Buffer.from(value ?? "")
        const expected = Buffer.from(token)
        return (
          actual.length === expected.length && timingSafeEqual(actual, expected)
        )
      }
      const cookie = `moon_workbench_${port}`
      const invitation = request.nextUrl.searchParams.get(
        "moonWorkbenchSession"
      )
      if (invitation !== null) {
        if (request.method !== "GET" || !matches(invitation))
          return new NextResponse(null, { status: 403 })
        const clean = request.nextUrl.clone()
        clean.searchParams.delete("moonWorkbenchSession")
        const response = NextResponse.redirect(clean, {
          headers: {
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
      if (
        !matches(headers.get("x-moon-workbench-token")) &&
        !matches(request.cookies.get(cookie)?.value)
      )
        return new NextResponse(null, { status: 403 })
      headers.delete("x-moon-workbench-token")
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
