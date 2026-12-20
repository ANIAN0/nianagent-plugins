import { Page } from "@jackwener/opencli/browser/page"

// Embedded in social.exe. The caller supplies a platform, never arbitrary domains.
const platform = process.argv[1]
const sites = new Map([
  ["weibo", [["weibo.com", "weibo.cn"], ["SUB"]]],
  ["x", [["x.com"], ["auth_token", "ct0"]]],
  ["douyin", [["douyin.com"], ["sessionid"]]],
  ["bilibili", [["bilibili.com"], ["SESSDATA", "DedeUserID"]]],
])
const [domains, names] = sites.get(platform) ?? [[], []]
if (!domains.length) process.exit(1)
const page = new Page("moon-social")
const lines = ["# Netscape HTTP Cookie File"]
for (const domain of domains) {
  const target = domain === "weibo.cn" ? "m.weibo.cn" : domain
  const cookies = await page.getCookies({ domain })
  const required = new Set(names)
  for (const cookie of cookies) {
    const { name, value, path = "/", secure, expirationDate } = cookie
    const host = cookie.domain
    if (
      host !== target &&
      host !== "." + domain &&
      host !== "." + target &&
      !(
        platform === "douyin" &&
        ["www.douyin.com", "creator.douyin.com"].includes(host)
      )
    )
      continue
    if (
      !name ||
      !value ||
      [host, path, name, value].some((field) => /[\r\n\t\0]/.test(field))
    )
      continue
    const expiry = Math.floor(expirationDate || 0)
    if (expiry && expiry <= Date.now() / 1000) continue
    required.delete(name)
    lines.push(
      [
        host,
        host.startsWith(".") ? "TRUE" : "FALSE",
        path,
        secure ? "TRUE" : "FALSE",
        expiry,
        name,
        value,
      ].join("\t")
    )
  }
  if (required.size) process.exit(10)
}
process.stdout.write(lines.join("\n") + "\n")
