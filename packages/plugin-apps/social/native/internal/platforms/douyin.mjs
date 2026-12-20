import { Page } from "@jackwener/opencli/browser/page"
import { readFileSync } from "node:fs"

// The saved identity is compared locally and never injected into the page.
const expected = readFileSync(0, "utf8")
const [uid, cursor, count, detail, seconds] = process.argv.slice(1)
const page = new Page("moon-social-douyin")
async function checkAccount() {
  const cookies = await page.getCookies({ url: "https://www.douyin.com/" })
  const ids = cookies.filter((c) => c.name === "sessionid" && c.value)
  if (!ids.length || ids.some((c) => c.value !== expected)) process.exit(10)
}
await checkAccount()
await page.goto("https://www.douyin.com/user/" + uid)
await new Promise((resolve) =>
  setTimeout(resolve, Math.max(3, Number(seconds)) * 1000)
)
await checkAccount()
const endpoint = new URL(
  detail
    ? "https://www.douyin.com/aweme/v1/web/aweme/detail/"
    : "https://www.douyin.com/aweme/v1/web/aweme/post/"
)
endpoint.search = new URLSearchParams(
  detail
    ? { aid: "6383", aweme_id: detail, device_platform: "webapp" }
    : {
        aid: "6383",
        sec_user_id: uid,
        max_cursor: cursor,
        count,
        device_platform: "webapp",
      }
)
const response = await page.evaluate(`(async () => {
  if (location.origin !== "https://www.douyin.com") return { status: 403 }
  const res = await fetch(${JSON.stringify(endpoint.href)}, { credentials: "include", signal: AbortSignal.timeout(30000) })
  return { status: res.status, text: await res.text() }
})()`)
await checkAccount()
const result =
  response && typeof response === "object" && "session" in response
    ? response.data
    : response
if (result?.status === 429) process.exit(12)
if (result?.status === 401) process.exit(10)
if (
  result?.status === 403 ||
  !result?.text?.trim() ||
  result.text.trimStart().startsWith("<")
)
  process.exit(11)
if (result.status !== 200) process.exit(13)
process.stdout.write(result.text)
