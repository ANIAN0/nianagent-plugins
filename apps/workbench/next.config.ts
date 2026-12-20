import type { NextConfig } from "next"
import { randomBytes } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs"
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
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("工作台开发端口无效")
  // Keep the config outside distDir so Next can clean the compiler cache.
  const distDir = `.dev/next/${port}`
  const tsconfigPath = `.dev/tsconfig.${port}.json`
  const file = resolve(appDir, tsconfigPath)
  const devConfig = JSON.stringify(
    {
      extends: "../tsconfig.json",
      include: [
        "../*.ts",
        "../*.tsx",
        "../*.mts",
        "../src/**/*.ts",
        "../src/**/*.tsx",
        "../src/**/*.mts",
        `next/${port}/types/**/*.ts`,
        `next/${port}/dev/types/**/*.ts`,
      ],
      exclude: ["../node_modules", "../next-env.d.ts", "../.next"],
    },
    null,
    2
  )
  if (!existsSync(file) || readFileSync(file, "utf8") !== devConfig) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, devConfig)
  }
  return {
    ...nextConfig,
    distDir,
    typescript: { tsconfigPath },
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
