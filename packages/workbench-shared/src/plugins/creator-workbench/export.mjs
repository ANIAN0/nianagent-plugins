import { writeFile, mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { hash, resource, identity } from "./resources.mjs"
import { acquire, publish, recover } from "./batch.mjs"
const origin = "https://creator.invalid"
async function render(dir, stage, chromium, signal, sources, warnings) {
  signal?.throwIfAborted()
  const browser = await chromium.launch(
    process.env.CREATOR_BROWSER
      ? { executablePath: process.env.CREATOR_BROWSER }
      : { channel: process.platform === "win32" ? "msedge" : "chrome" }
  )
  const cancel = () => {
    void browser.close().catch(() => {})
  }
  signal?.addEventListener("abort", cancel, { once: true })
  try {
    signal?.throwIfAborted()
    const page = await browser.newPage({
      viewport: { width: 1280, height: 1600 },
      serviceWorkers: "block",
    })
    let total = 0,
      pixels = 0
    const failures = new Set()
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url())
      try {
        if (url.origin !== origin) throw new Error()
        const name = url.pathname
          .slice(1)
          .split("/")
          .map((part) => {
            const value = decodeURIComponent(part)
            if (value.includes("/")) throw new Error()
            return value
          })
          .join("/")
        if (sources.size >= 2048) throw new Error("资源数量超过 2048。")
        const { body, type } = await resource(dir, name)
        total += body.length
        if (total > 256 * 1024 * 1024) throw new Error("总资源超过 256 MiB。")
        const digest = hash(body)
        if (sources.has(name) && sources.get(name) !== digest) throw new Error()
        sources.set(name, digest)
        await route.fulfill({
          body,
          contentType: type,
          headers: {
            "Content-Security-Policy":
              "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; base-uri 'none'; form-action 'none'",
          },
        })
      } catch (error) {
        failures.add(
          url.pathname + " " + (error.code || error.message || "资源不可用")
        )
        await route.abort().catch(() => {})
      }
    })
    page.on("requestfailed", (r) => failures.add(r.url()))
    await page
      .goto(origin + "/index.html", {
        waitUntil: "load",
        timeout: 30000,
      })
      .catch((e) => {
        throw new Error(
          "加载作品失败：" + ([...failures].join("、") || e.message)
        )
      })
    if (!sources.has("index.html"))
      throw new Error("无法读取 index.html，请检查资源大小及路径。")
    const pages = page.locator("[data-page]")
    const count = await pages.count()
    if (count > 200) throw new Error("超过单批 200 页，请拆分作品。")
    if (!count) throw new Error("未找到 data-page。连续长文请直接使用 HTML。")
    if (await pages.locator("[data-page]").count())
      throw new Error("分页标记不能嵌套。")
    await page
      .evaluate(async () => {
        const ready = async () => {
          for (const img of document.images) img.loading = "eager"
          await Promise.all([...document.images].map((img) => img.decode()))
          await document.fonts.ready
          if ([...document.fonts].some((font) => font.status === "error"))
            throw new Error("字体加载失败。")
        }
        await Promise.race([
          ready(),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error("图片或字体加载超时。")), 20000)
          ),
        ])
      })
      .catch((e) => {
        throw new Error(
          "资源检查失败：" + ([...failures].join("、") || e.message)
        )
      })
    const items = []
    for (let i = 0; i < count; i++) {
      signal?.throwIfAborted()
      const card = pages.nth(i)
      const { width, height, overflow } = await card.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        return {
          width: rect.width,
          height: rect.height,
          overflow:
            el.scrollWidth > el.clientWidth + 1 ||
            el.scrollHeight > el.clientHeight + 1,
        }
      })
      pixels += Math.ceil(width) * Math.ceil(height)
      if (
        width > 16384 ||
        height > 16384 ||
        width * height > 24000000 ||
        pixels > 240000000
      )
        throw new Error(
          "第 " + (i + 1) + " 页超过尺寸或总像素限制，请缩小或分批。"
        )
      if (!width || !height)
        throw new Error("第 " + (i + 1) + " 页尺寸异常。")
      if (overflow)
        warnings.set(i, "第 " + (i + 1) + " 页内容超出画面，部分内容可能被裁切。")
      const name = String(i + 1).padStart(2, "0") + ".png"
      const png = await card
        .screenshot({ animations: "disabled", timeout: 15000 })
        .catch((e) => {
          throw new Error("第 " + (i + 1) + " 页截图失败：" + e.message)
        })
      await writeFile(join(stage, name), png, { flag: "wx" })
      items.push({
        name,
        width: png.readUInt32BE(16),
        height: png.readUInt32BE(20),
        sha256: hash(png),
      })
    }
    if (failures.size)
      throw new Error("资源加载失败：" + [...failures].join("、"))
    return items
  } finally {
    signal?.removeEventListener("abort", cancel)
    await browser.close()
  }
}

export async function exportImages({
  dir,
  chromium,
  replace = false,
  signal,
  beforePublish = async () => {},
}) {
  signal = AbortSignal.any([
    ...(signal ? [signal] : []),
    AbortSignal.timeout(150000),
  ])
  const initial = await identity(dir)
  const release = await acquire(dir)
  let stage,
    workspace,
    retain = false
  try {
    await recover(dir)
    stage = await mkdtemp(join(dir, ".creator-stage-"))
    workspace = await identity(stage)
    const sources = new Map()
    const warnings = new Map()
    const items = await render(dir, stage, chromium, signal, sources, warnings)
    items[0].sources = Object.fromEntries(sources)
    const images = await publish(dir, stage, items, replace, async () => {
      signal.throwIfAborted()
      if ((await identity(dir)) !== initial) throw new Error("作品目录已替换。")
      for (const [name, digest] of sources) {
        if (hash((await resource(dir, name)).body) !== digest)
          throw Object.assign(new Error("资源已变化，取消导出：" + name), {
            status: 409,
          })
      }
      await beforePublish()
      signal.throwIfAborted()
    })
    return images.map((image, index) => ({
      ...image,
      ...(warnings.has(index) && { warning: warnings.get(index) }),
    }))
  } catch (e) {
    retain = e.retain
    if (!retain && signal.aborted)
      throw new Error("导出超时或取消，请核对 images/。")
    throw e
  } finally {
    try {
      if (
        stage &&
        !retain &&
        (await identity(dir)) === initial &&
        (await identity(stage)) === workspace
      )
        await rm(stage, { recursive: true, force: true })
    } finally {
      if ((await identity(dir)) === initial) await release()
    }
  }
}
