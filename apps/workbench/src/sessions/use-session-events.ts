import { useEffect, useState, type RefObject } from "react"
import { localUrl, readJson } from "./library-client"
type Status = { generation: number; indexing: boolean; policyVersion?: number }

export function useSessionEvents(
  selection: RefObject<string>,
  invalidate: (reason?: string) => void,
  reloadList: () => void
) {
  const [changeSeq, changed] = useState(0)
  const [status, setStatus] = useState<Status>()
  const [streamError, report] = useState("")
  useEffect(() => {
    let closed = false,
      discarded = false
    const events = new EventSource(localUrl("/api/sessions/events"))
    let timer: ReturnType<typeof setTimeout> | undefined
    const onStatus = (event: Event) => {
      const data = JSON.parse((event as MessageEvent).data)
      setStatus(data)
    }
    events.addEventListener("snapshot", onStatus)
    events.addEventListener("index.status", onStatus)
    const updated = (event: Event) => {
      const { session } = JSON.parse((event as MessageEvent).data)
      if (session?.id === selection.current) changed((n) => n + 1)
    }
    events.addEventListener("session.updated", updated)
    events.addEventListener("session.reply_completed", updated)
    events.addEventListener("policy.changed", () => {
      invalidate()
    })
    async function fallback() {
      try {
        const data = await readJson<Status>(
          localUrl(
            "/api/sessions/library",
            new URLSearchParams({ status: "1" })
          )
        )
        if (!closed && events.readyState !== 1) {
          setStatus(data)
          if (discarded) {
            discarded = false
            reloadList()
          }
        }
      } catch {
        if (!closed && events.readyState !== 1) {
          discarded = true
          invalidate("无法确认访问权限，请重新读取。")
          report("无法确认访问权限，请重新打开工作台。")
        }
      }
      if (!closed && events.readyState !== 1) timer = setTimeout(fallback, 5000)
    }
    let connected = false
    events.onopen = () => {
      clearTimeout(timer)
      report("")
      if (connected || discarded) {
        discarded = false
        reloadList()
        changed((n) => n + 1)
      }
      connected = true
    }
    events.onerror = () => {
      report("实时同步中断，正在重连…")
      clearTimeout(timer)
      timer = setTimeout(fallback, 1000)
    }
    return () => {
      closed = true
      clearTimeout(timer)
      events.close()
    }
  }, [invalidate, selection, reloadList])
  return { status, streamError, changeSeq }
}
