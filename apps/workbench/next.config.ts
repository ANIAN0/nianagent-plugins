import type { NextConfig } from "next"
import { randomBytes } from "node:crypto"
import { existsSync, readdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const appDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(appDir, "../..")

// Only advertise modules whose entry pages ship in this workbench build.
const appRoot = resolve(appDir, "src/app")
const pages = readdirSync(appRoot).filter((name) =>
  existsSync(resolve(appRoot, name, "page.tsx"))
)

const nextConfig: NextConfig = {
  env: { MOON_WORKBENCH_PAGES: pages.join(",") },
  output: "standalone",
  generateBuildId: () => randomBytes(12).toString("base64url"),
  // Keep the listener origin for the internal preview rewrite.
  skipProxyUrlNormalize: true,
  outputFileTracingRoot: repoRoot,
  outputFileTracingExcludes: {
    "/*": ["../../.dev/**/*", "../../src-tauri/runtime/**/*"],
  },
  serverExternalPackages: ["node:sqlite", "@vercel/board", "playwright-core"],
  turbopack: {
    root: repoRoot,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
}

// Each local listener needs its own Next dev lock and compiler cache.
export default function config(phase: string): NextConfig {
  if (phase !== "phase-development-server") return nextConfig
  const port = Number(
    process.env.PORT || process.env.MOON_WORKBENCH_PORT || 19830
  )
  return {
    ...nextConfig,
    distDir: `.dev/next/${port}`,
    webpack(config) {
      // Use the same Tailwind loader before Next's built-in CSS pipeline.
      config.module.rules.unshift({
        test: /globals\.css$/,
        include: resolve(appDir, "src"),
        enforce: "pre",
        use: [require.resolve("@tailwindcss/turbopack")],
      })
      return config
    },
  }
}
