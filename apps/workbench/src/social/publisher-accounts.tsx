"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Badge } from "@/ui/badge"
import { Skeleton } from "@/ui/skeleton"
import { api, PLATFORM_LABEL } from "./types"
import {
  AccountTools,
  base,
  post,
  selectClass,
  type Queue,
} from "./publication-editor"

export function PublisherAccounts() {
  const [queue, setQueue] = useState<Queue>()
  const [platform, setPlatform] = useState("douyin")
  const [alias, setAlias] = useState("main")
  const [error, setError] = useState("")
  const seq = useRef<symbol | null>(null)
  const reload = useCallback(() => {
    const id = Symbol()
    seq.current = id
    return api<Queue>(base + "/identities").then(
      (next) => {
        if (id !== seq.current) return
        setQueue(next)
        setError("")
      },
      (e) => {
        if (id === seq.current) setError((e as Error).message)
      }
    )
  }, [])
  useEffect(() => {
    void reload()
    return () => {
      seq.current = null
    }
  }, [reload])
  const busy = !!queue && Object.keys(queue.busy).length > 0
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(reload, 3000)
    return () => clearInterval(timer)
  }, [busy, reload])
  async function prefer(platform: string, alias: string) {
    try {
      await post("/identities", { platform, alias, action: "default" })
      await reload()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <section className="space-y-3 rounded-xl border p-3 text-sm">
      <div className="flex items-center justify-between">
        <h3 className="font-medium">发布账号</h3>
        <Button variant="ghost" size="xs" onClick={reload}>
          刷新
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {queue ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={platform}
              onChange={(e) => setPlatform(e.target.value)}
              aria-label="绑定平台"
              className={selectClass + " max-w-32"}
            >
              {["douyin", "xhs", "wechat"].map((v) => (
                <option value={v} key={v}>
                  {PLATFORM_LABEL[v]}
                </option>
              ))}
            </select>
            <Input
              className="max-w-44"
              aria-label="发布账号别名"
              placeholder="英文账号别名"
              value={alias}
              onChange={(e) => setAlias(e.target.value.trim())}
            />
            <AccountTools
              queue={queue}
              platform={platform}
              alias={alias}
              reload={reload}
            />
          </div>
          {!queue.identities.length && (
            <p className="text-xs text-muted-foreground">
              尚未绑定发布账号。每个账号使用独立别名。
            </p>
          )}
          {queue.identities.map((a) => (
            <div
              className="flex flex-wrap items-center gap-2 border-t pt-3"
              key={a.platform + "/" + a.alias}
            >
              <span
                aria-hidden
                className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted bg-cover text-sm"
                style={
                  a.avatar
                    ? {
                        backgroundImage:
                          "url(data:image/jpeg;base64," + a.avatar + ")",
                      }
                    : undefined
                }
              >
                {!a.avatar && Array.from(a.nickname || a.alias)[0]}
              </span>
              <div className="min-w-36 flex-1 break-all">
                {PLATFORM_LABEL[a.platform]} ·{" "}
                {a.nickname ? a.nickname + " (" + a.alias + ")" : a.alias}{" "}
                {a.preferred && <Badge variant="secondary">默认</Badge>}
                {a.uid && (
                  <p className="text-xs text-muted-foreground">UID {a.uid}</p>
                )}
                <p className="text-xs text-muted-foreground">
                  {a.state === "ready"
                    ? "检查通过"
                    : a.state === "auth_required"
                      ? "需重新登录"
                      : "待检查"}{" "}
                  · {new Date(a.checked).toLocaleString()}
                </p>
              </div>
              {!a.preferred && a.state === "ready" && (
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => prefer(a.platform, a.alias)}
                >
                  设为默认
                </Button>
              )}
              <AccountTools
                queue={queue}
                platform={a.platform}
                alias={a.alias}
                reload={reload}
              />
            </div>
          ))}
        </>
      ) : (
        !error && <Skeleton className="h-10" />
      )}
    </section>
  )
}
