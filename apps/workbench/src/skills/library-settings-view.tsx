"use client"

import { useState } from "react"
import { FolderOpen } from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { CopyButton } from "./skill-controls"
import { SkillLoading } from "./skill-loading"
import { callManagement as call, openLocalPath } from "./management-client"
import type { SkillCatalog } from "./library-types"

export function LibrarySettingsView({
  data,
  error,
  busy,
  onAct,
  onRefresh,
}: {
  data?: SkillCatalog
  error: string
  busy: boolean
  onAct: (fn: () => Promise<void>, action?: string) => Promise<void>
  onRefresh: () => void
}) {
  const [editingDirectory, setEditingDirectory] = useState(false)
  const [destination, setDestination] = useState("")
  const [move, setMove] = useState<{ previewId: string; diff: string }>()

  if (!data && !error) {
    return <SkillLoading label="正在读取目录…" shape="directory" />
  }
  if (!data) return null

  return (
    <section className="grid gap-6 border-t border-border pt-6 lg:grid-cols-[minmax(0,36%)_minmax(0,64%)] lg:items-start">
      <div className="grid gap-1.5">
        <h2 className="text-[14px] font-medium text-foreground">
          全局共享库目录
        </h2>
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          所有外部导入与自建发布的 Skill 共享源均存放在此目录，各项目通过符号链接引用。
        </p>
      </div>

      <div className="grid gap-4 rounded-xl border border-border bg-muted/20 p-4">
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3.5 py-2">
          <code className="min-w-0 font-mono text-xs break-all text-foreground">
            {data.globalDirectory}
          </code>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title="打开目录"
              aria-label="打开目录"
              className="size-6 text-muted-foreground hover:text-foreground"
              onClick={() =>
                void onAct(() => openLocalPath(data.globalDirectory))
              }
            >
              <FolderOpen className="size-3.5" />
            </Button>
            <CopyButton
              value={data.globalDirectory}
              label="复制目录路径"
              className="size-6"
            />
          </div>
        </div>

        {!editingDirectory ? (
          <div className="flex justify-end">
            <Button
              variant="outline"
              size="sm"
              className="h-8"
              onClick={() => setEditingDirectory(true)}
            >
              迁移目录
            </Button>
          </div>
        ) : (
          <div className="grid gap-3 border-t border-border/70 pt-4">
            <label
              htmlFor="library-destination"
              className="text-[13px] font-medium"
            >
              新目录绝对路径
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                disabled={busy}
                className="h-9 min-w-48 flex-1 bg-card font-mono text-xs"
                id="library-destination"
                autoFocus
                placeholder="例如：D:\\MoonSkills"
                value={destination}
                onChange={(e) => {
                  setDestination(e.target.value)
                  setMove(undefined)
                }}
              />
              <Button
                variant="outline"
                size="sm"
                className="h-9"
                disabled={busy || !destination.trim()}
                onClick={() =>
                  void onAct(async () =>
                    setMove(
                      await call("previewLocation", {
                        destination: destination.trim(),
                      })
                    )
                  )
                }
              >
                预览迁移
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-9"
                disabled={busy}
                onClick={() => {
                  setEditingDirectory(false)
                  setMove(undefined)
                  setDestination("")
                }}
              >
                取消
              </Button>
            </div>
            {move && (
              <div className="grid gap-3 pt-1">
                <pre className="skill-path whitespace-pre-wrap">
                  {move.diff}
                </pre>
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    className="h-9"
                    disabled={busy}
                    onClick={() =>
                      void onAct(async () => {
                        await call("applyLocation", {
                          previewId: move.previewId,
                        })
                        setMove(undefined)
                        setDestination("")
                        setEditingDirectory(false)
                        onRefresh()
                      })
                    }
                  >
                    确认迁移目录
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
