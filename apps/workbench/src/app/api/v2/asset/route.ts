import { NextResponse } from "next/server"
import { getWorkbenchRuntime } from "@/server/runtime"

export const dynamic = "force-dynamic"

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".apng": "image/apng",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
}

function contentTypeFor(path: string) {
  const dot = path.lastIndexOf(".")
  if (dot < 0) return "application/octet-stream"
  return MIME[path.slice(dot).toLowerCase()] ?? "application/octet-stream"
}

export async function GET(request: Request) {
  const runtime = await getWorkbenchRuntime()
  const url = new URL(request.url)
  const versionId = url.searchParams.get("versionId") || ""
  const assetPath = url.searchParams.get("path") || ""
  if (!versionId || !assetPath) {
    return NextResponse.json(
      { error: "缺少 versionId 或 path。" },
      { status: 400 }
    )
  }
  try {
    const revision = url.searchParams.get("revision") ?? ""
    runtime.store.assertRevision(versionId, revision)
    const asset = await runtime.store.readAsset(versionId, assetPath)
    runtime.store.assertRevision(versionId, revision)
    return new NextResponse(new Uint8Array(asset), {
      status: 200,
      headers: {
        "content-type": contentTypeFor(assetPath),
        "x-content-type-options": "nosniff",
        // Relative links can open an SVG as a document on the workbench origin.
        ...(assetPath.toLowerCase().endsWith(".svg")
          ? {
              "content-security-policy":
                "sandbox; default-src 'none'; style-src 'unsafe-inline'",
            }
          : {}),
        "cache-control": "private, no-cache",
      },
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "资源读取失败。" },
      {
        status:
          error instanceof Error &&
          "code" in error &&
          error.code === "version_conflict"
            ? 409
            : 404,
      }
    )
  }
}
