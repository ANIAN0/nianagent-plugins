import { Page } from "@jackwener/opencli/browser/page"
import { readFileSync } from "node:fs"

const [site, id, pageNumber, seconds, cursor] = process.argv.slice(1)
const expected = readFileSync(0, "utf8")
const x = site === "x"
const page = new Page("moon-social-favorites-" + site)
const origin = x ? "https://x.com" : "https://www.douyin.com"
const delay = () =>
  new Promise((resolve) =>
    setTimeout(resolve, Math.max(2, Number(seconds)) * 1000)
  )
async function check() {
  const list = await page.getCookies({ url: origin + "/" })
  const values = list.filter((c) => c.name === (x ? "auth_token" : "sessionid"))
  if (!values.length || values.some((c) => c.value !== expected))
    process.exit(10)
}
async function evaluate(fn, ...args) {
  const res = await page.evaluate(
    "(" + fn.toString() + ")(..." + JSON.stringify(args) + ")"
  )
  return res && typeof res === "object" && "session" in res ? res.data : res
}
await check()
function emit(batch) {
  if (
    !batch ||
    batch.status_code !== 0 ||
    !Array.isArray(batch.aweme_list) ||
    ![0, 1].includes(Number(batch.has_more)) ||
    batch.has_more == null
  )
    process.exit(13)
  const value = batch.cursor ?? batch.max_cursor
  const next =
    typeof value === "string" || Number.isSafeInteger(value)
      ? String(value)
      : ""
  process.stdout.write(
    JSON.stringify({
      items: batch.aweme_list,
      more: Number(batch.has_more) === 1,
      cursor: /^[1-9]\d{0,19}$/.test(next) ? next : "",
    })
  )
}
if (!id && !x && cursor) {
  if (!/^[1-9]\d{0,19}$/.test(cursor)) process.exit(13)
  await page.goto(origin + "/user/self")
  await delay()
  await check()
  const response = await evaluate(async (cursor) => {
    if (location.origin !== "https://www.douyin.com") return { status: 403 }
    const res = await fetch(
      "https://www-hj.douyin.com/aweme/v1/web/aweme/listcollection/?aid=6383&device_platform=webapp",
      {
        method: "POST",
        credentials: "include",
        body: new URLSearchParams({ cursor, count: "10" }),
        signal: AbortSignal.timeout(30000),
      }
    )
    return { status: res.status, text: await res.text() }
  }, cursor)
  await check()
  if (response?.status === 429) process.exit(12)
  if (response?.status === 403) process.exit(11)
  if (response?.status === 401) process.exit(10)
  if (response?.status !== 200) process.exit(13)
  emit(JSON.parse(response.text))
} else if (!id && !x) {
  await page.goto(origin + "/user/self")
  await delay()
  await check()
  const filter = "/aweme/listcollection/"
  if (!(await page.startNetworkCapture(filter))) process.exit(13)
  await page.readNetworkCapture()
  await page.goto(
    origin + "/user/self?showTab=favorite_collection&from_tab_name=main"
  )
  const pages = new Map()
  for (let i = 0; i < Number(pageNumber) + 4; i++) {
    await delay()
    await check()
    const entries = await page.readNetworkCapture({ retainIncomplete: true })
    for (const entry of entries || []) {
      const url = new URL(entry.url)
      if (
        !url.hostname.endsWith(".douyin.com") ||
        !url.pathname.includes(filter)
      )
        continue
      if (entry.responseStatus === 429) process.exit(12)
      if (entry.responseStatus === 403) process.exit(11)
      if (
        typeof entry.responsePreview !== "string" ||
        !entry.responsePreview.trim()
      )
        continue
      const payload = JSON.parse(entry.responsePreview)
      if (payload.status_code !== 0 || !Array.isArray(payload.aweme_list))
        process.exit(13)
      pages.set(
        String(
          payload.aweme_list[0]?.aweme_id ??
            payload.cursor ??
            payload.max_cursor
        ),
        payload
      )
    }
    const results = Array.from(pages.values())
    const batch = results[Number(pageNumber) - 1]
    if (batch || results.at(-1)?.has_more === 0) {
      emit(batch ?? { status_code: 0, aweme_list: [], has_more: 0 })
      break
    }
    if (pages.size)
      await evaluate(() => {
        const cards = document.querySelectorAll(
          'a[href*="/video/"],a[href*="/note/"]'
        )
        const last = cards[cards.length - 1]
        last?.scrollIntoView({ block: "end" })
        for (let node = last?.parentElement; node; node = node.parentElement) {
          if (
            node.scrollHeight > node.clientHeight &&
            /auto|scroll/.test(getComputedStyle(node).overflowY)
          ) {
            node.scrollTop = node.scrollHeight
            break
          }
        }
        window.scrollTo(0, document.body.scrollHeight)
      })
  }
} else {
  if (!/^\d{1,20}$/.test(id)) process.exit(13)
  await page.goto(origin + (x ? "/i/status/" : "/video/") + id)
  await delay()
  await check()
  const twitterState = (id, write) => {
    if (
      location.origin !== "https://x.com" ||
      !location.pathname.endsWith("/status/" + id)
    )
      return "unknown"
    const article = [
      ...document.querySelectorAll('article[data-testid="tweet"]'),
    ].find((a) =>
      a
        .querySelector("time")
        ?.closest("a")
        ?.pathname.endsWith("/status/" + id)
    )
    if (!article) return "unknown"
    if (article.querySelector('[data-testid="bookmark"]')) return "absent"
    const buttons = article.querySelectorAll('[data-testid="removeBookmark"]')
    if (buttons.length !== 1) return "unknown"
    if (write) buttons[0].click()
    return "present"
  }
  const douyinState = async (id) => {
    if (
      location.origin !== "https://www.douyin.com" ||
      !["/video/" + id, "/note/" + id].includes(location.pathname)
    )
      return "unknown"
    const res = await fetch(
      "/aweme/v1/web/aweme/detail/?aid=6383&device_platform=webapp&aweme_id=" +
        id,
      { credentials: "include" }
    )
    if (res.status === 429) return "limited"
    const item = (await res.json()).aweme_detail
    if (item?.aweme_id !== id) return "unknown"
    return item.collect_stat === 1
      ? "present"
      : item.collect_stat === 0
        ? "absent"
        : "unknown"
  }
  const state = () => evaluate(x ? twitterState : douyinState, id, false)
  const before = await state()
  if (before === "limited") process.exit(12)
  if (before === "present") {
    await check()
    if (x) {
      if ((await evaluate(twitterState, id, true)) !== "present")
        process.exit(13)
    } else {
      const clicked = await evaluate((id) => {
        if (
          location.origin !== "https://www.douyin.com" ||
          !["/video/" + id, "/note/" + id].includes(location.pathname)
        )
          return false
        const buttons = [
          ...document.querySelectorAll(
            '[data-e2e="video-player-collect"],[aria-label="取消收藏"],[title="取消收藏"]'
          ),
        ].filter(
          (el) =>
            el.getClientRects().length &&
            el.closest(
              '[data-e2e="feed-active-video"],[data-e2e="detail-video"],[data-e2e="video-detail"],main'
            )
        )
        if (buttons.length !== 1) return false
        buttons[0].click()
        return true
      }, id)
      if (!clicked) process.exit(13)
    }
    await delay()
    await check()
    if ((await state()) !== "absent") process.exit(13)
  } else if (before !== "absent") process.exit(13)
  await check()
  process.stdout.write("removed")
}
