import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import {
  activePluginConfig,
  pluginDataDirectory,
} from "@/server/workbench-modules"

export const runtime = "nodejs"

type RuntimeInfo = {
  url: string
  token: string
  pid?: number
}

function activePointerPaths(): string[] {
  const paths: string[] = []
  if (process.env.LOCALAPPDATA?.trim()) {
    paths.push(
      join(process.env.LOCALAPPDATA.trim(), "MoonSocial", "active.json")
    )
  }
  paths.push(join(homedir(), ".cache", "MoonSocial", "active.json"))
  return paths
}

async function readRuntime(): Promise<RuntimeInfo | null> {
  try {
    const directory =
      (await pluginDataDirectory("social")) ?? process.env.MOON_SOCIAL_DATA_DIR
    // Only standalone previews may use the independent CLI's global pointer.
    const files = directory
      ? [resolve(directory, "runtime.json")]
      : activePointerPaths()
    for (const file of files) {
      try {
        const parsed = JSON.parse(
          await readFile(file, "utf8")
        ) as Partial<RuntimeInfo>
        if (
          typeof parsed.url === "string" &&
          /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(parsed.url) &&
          typeof parsed.token === "string" &&
          parsed.token
        ) {
          return { url: parsed.url, token: parsed.token, pid: parsed.pid }
        }
      } catch {
        continue
      }
    }
  } catch {
    return null
  }
  return null
}

async function proxy(
  request: Request,
  ctx: { params: Promise<{ path?: string[] }> }
) {
  const rt = await readRuntime()
  if (!rt) {
    return Response.json(
      {
        error: {
          code: "engine_offline",
          managed: Boolean(await activePluginConfig()),
          message:
            "引擎未运行，请从 Moon 打开社交媒体管理或独立启动 social.exe serve。",
          retryable: true,
        },
      },
      { status: 503 }
    )
  }

  const { path = [] } = await ctx.params
  const subPath = path.join("/")
  if (!subPath.startsWith("v1/") && subPath !== "health") {
    return Response.json(
      { error: { code: "invalid_argument", message: "不允许的代理路径" } },
      { status: 400 }
    )
  }

  // Probe without credentials before forwarding a request to a recovered process.
  try {
    const status = await fetch(rt.url + "/health", {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(2500),
    })
    const info = await status.json()
    const required = request.headers.get("X-Social-Require")
    if (!status.ok || info?.contract !== 1 || !rt.pid || info.pid !== rt.pid)
      return Response.json(
        {
          error: {
            code: "engine_version",
            message: "Social 引擎版本或运行实例不匹配，请更新并重启社交插件。",
          },
        },
        { status: 503 }
      )
    // Older engines silently ignore unknown JSON fields. Check the live
    // instance before forwarding a write that depends on a newer feature.
    if (
      required &&
      (!Array.isArray(info.features) || !info.features.includes(required))
    ) {
      return Response.json(
        {
          error: {
            code: "engine_feature_missing",
            message: "当前 Social 引擎不支持此操作，请更新并重启社交插件。",
          },
        },
        { status: 409 }
      )
    }
  } catch {
    return Response.json(
      {
        error: {
          code: "engine_offline",
          managed: Boolean(await activePluginConfig()),
          message: "引擎未响应，请重试连接。",
        },
      },
      { status: 503 }
    )
  }
  const srcUrl = new URL(request.url)
  const target = new URL(`/${subPath}${srcUrl.search}`, rt.url)
  const headers = new Headers()
  if (rt.token) headers.set("Authorization", `Bearer ${rt.token}`)
  const ct = request.headers.get("content-type")
  if (ct) headers.set("Content-Type", ct)
  const reqId = request.headers.get("x-request-id")
  if (reqId) headers.set("X-Request-Id", reqId)

  try {
    const res = await fetch(target, {
      method: request.method,
      redirect: "error",
      headers,
      body:
        request.method === "GET" || request.method === "HEAD"
          ? undefined
          : await request.text(),
      cache: "no-store",
    })
    const body = res.body
    return new Response(body, {
      status: res.status,
      headers: {
        "Content-Type":
          res.headers.get("content-type") || "application/json; charset=utf-8",
        "Cache-Control": res.headers.get("cache-control") || "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    })
  } catch {
    return Response.json(
      {
        error: {
          code: "engine_unreachable",
          managed: Boolean(await activePluginConfig()),
          message:
            request.method === "GET"
              ? "无法连接本地 social.exe 服务"
              : "连接中断，结果待核对，请先刷新记录",
          retryable: true,
        },
      },
      { status: 503 }
    )
  }
}

export async function GET(
  request: Request,
  ctx: { params: Promise<{ path?: string[] }> }
) {
  return proxy(request, ctx)
}

export async function POST(
  request: Request,
  ctx: { params: Promise<{ path?: string[] }> }
) {
  return proxy(request, ctx)
}

export async function DELETE(
  request: Request,
  ctx: { params: Promise<{ path?: string[] }> }
) {
  return proxy(request, ctx)
}
