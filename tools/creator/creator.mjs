#!/usr/bin/env node
import { chromium } from "playwright-core"
import { realpath } from "node:fs/promises"
import { basename, dirname, resolve } from "node:path"
import { exportImages } from "../../packages/workbench-shared/src/plugins/creator-workbench/export.mjs"

async function main() {
  const [action, input, ...args] = process.argv.slice(2)
  if (
    action !== "export" ||
    !input ||
    basename(input) !== "index.html" ||
    args.some((x) => x !== "--replace")
  )
    throw new Error("用法：creator export <作品目录>/index.html [--replace]")
  const dir = await realpath(dirname(resolve(input)))
  const items = await exportImages({
    dir,
    chromium,
    replace: args.includes("--replace"),
  })
  for (const item of items) if (item.warning) console.warn(item.warning)
  console.log(JSON.stringify(items))
}
main().catch((error) => {
  if (error.message.includes("browserType.launch"))
    console.error(
      "浏览器启动失败，请检查本机 Edge、Chrome 或 CREATOR_BROWSER 配置。"
    )
  else
    console.error(
      error.message +
        (error.message.includes("明确确认替换")
          ? " 核对后使用 --replace。"
          : "")
    )
  process.exitCode = 1
})
