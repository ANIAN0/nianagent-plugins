import { createHash, timingSafeEqual } from "node:crypto"

export const workbenchTokenHeader = "x-moon-workbench-token"
export const workbenchCookie = (port: number) => `moon_workbench_${port}`

export function matchesWorkbenchToken(
  value: string | null | undefined,
  token: string
) {
  const actual = Buffer.from(value ?? "")
  const expected = Buffer.from(token)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export const rpcBrowserCredential = (token: string) =>
  createHash("sha256").update("rpc-browser:" + token).digest("hex")
