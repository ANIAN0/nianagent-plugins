"use client"

import Link from "next/link"
import { useMemo } from "react"
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@ui-sdk/react/collapsible"
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderTree,
} from "lucide-react"
import { Alert, AlertDescription } from "@/ui/alert"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { cn } from "cn"
import { getInstallStateBadge } from "./library-dialogs"
import { CopyButton } from "./skill-controls"
import { SkillLoading } from "./skill-loading"
import { openLocalPath } from "./management-client"
import { BROKEN_STATES, type SkillInstall } from "./library-types"

export function LibraryPositionsView({
  positions,
  projectId,
  onSelectProject,
  error,
  readError,
  onAct,
}: {
  positions?: SkillInstall[]
  projectId: string
  onSelectProject: (id: string) => void
  error: string
  readError?: string
  onAct: (fn: () => Promise<void>, action?: string) => Promise<void>
}) {
  const project =
    positions?.find((row) => row.projectId === projectId) ?? positions?.[0]

  const projectBrokenCount = useMemo(
    () =>
      project?.items.filter((it) => BROKEN_STATES.has(it.state)).length ?? 0,
    [project]
  )

  return (
    <div className="grid min-w-0 gap-4 border-t border-border pt-5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          此处为跨项目只读盘点视图；单项目的绑定、迁移或解绑请在项目管理工作台操作。
        </span>
        <Button
          variant="outline"
          size="xs"
          className="h-7 gap-1 px-2.5 text-xs"
          render={<Link href="/project-manager" prefetch={false} />}
        >
          打开项目管理
          <ArrowUpRight className="size-3.5" />
        </Button>
      </div>

      {positions?.length === 0 && (
        <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
          <FolderTree className="size-6 text-muted-foreground/60" />
          <h2 className="text-[14px] font-medium">暂无已登记项目</h2>
          <p className="max-w-sm text-[13px] text-muted-foreground">
            在项目管理中登记项目后，此处会列出各项目的 Skill 安装位置与链接状态。
          </p>
        </div>
      )}

      {!positions && !error && !readError && (
        <SkillLoading label="正在盘点安装位置…" shape="projects" />
      )}

      {positions && project && (
        <>
          <div
            role="tablist"
            aria-label="已登记项目"
            className="flex flex-wrap items-center gap-1.5"
          >
            {positions.map((row) => {
              const active = row.projectId === project.projectId
              const hasIssue =
                Boolean(row.error) ||
                row.items.some((it) => BROKEN_STATES.has(it.state))
              return (
                <button
                  key={row.projectId}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onSelectProject(row.projectId)}
                  className={cn(
                    "inline-flex h-8 items-center gap-2 rounded-lg border px-3 text-[13px] transition-colors",
                    active
                      ? "border-primary/40 bg-primary/[0.08] font-medium text-foreground"
                      : "border-border bg-card text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                  )}
                >
                  <Folder className="size-3.5 shrink-0" />
                  <span className="max-w-44 truncate">{row.name}</span>
                  {hasIssue && (
                    <span
                      title="存在异常条目"
                      className="size-1.5 shrink-0 rounded-full bg-destructive"
                    />
                  )}
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {row.error ? "!" : row.items.length}
                  </span>
                </button>
              )
            })}
          </div>

          <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-2.5">
              <h2 className="text-[13.5px] font-semibold text-foreground">
                {project.name}
              </h2>
              {!project.error && (
                <div className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
                  <span>{project.items.length} 项安装</span>
                  {projectBrokenCount > 0 && (
                    <span className="inline-flex items-center gap-1 font-medium text-destructive">
                      <AlertTriangle className="size-3.5" />
                      {projectBrokenCount} 项异常
                    </span>
                  )}
                </div>
              )}
            </div>

            {project.error && (
              <div className="p-4">
                <Alert>
                  <AlertDescription>{project.error}</AlertDescription>
                </Alert>
              </div>
            )}

            {!project.error && !project.items.length && (
              <div className="py-12 text-center text-[13px] text-muted-foreground">
                此项目尚未安装任何 Skill。
              </div>
            )}

            <div className="divide-y divide-border/70">
              {project.items.map((item) => {
                const badge = getInstallStateBadge(item.state)
                return (
                  <Collapsible key={item.path}>
                    <CollapsibleTrigger className="group flex min-h-10.5 w-full items-center gap-2.5 px-4 py-2 text-left text-[13px] font-medium transition-colors hover:bg-muted/35">
                      <ChevronRight
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-muted-foreground transition-transform group-aria-expanded:rotate-90"
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {item.name}
                      </span>
                      <Badge
                        variant={badge.variant}
                        className={badge.className}
                      >
                        {badge.label}
                      </Badge>
                    </CollapsibleTrigger>
                    <CollapsiblePanel className="border-t border-border/60 bg-muted/20 px-4 py-3">
                      <dl className="sw-path-fields">
                        <dt>安装路径</dt>
                        <dd className="flex items-center justify-between gap-2">
                          <code className="font-mono text-xs break-all text-muted-foreground">
                            {item.path}
                          </code>
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              className="h-7 gap-1 px-2 text-xs"
                              onClick={() =>
                                void onAct(() => openLocalPath(item.path))
                              }
                            >
                              <FolderOpen className="size-3.5" />
                              打开目录
                            </Button>
                            <CopyButton
                              value={item.path}
                              label="复制路径"
                              className="size-7"
                            />
                          </div>
                        </dd>
                        {item.resolved && item.path !== item.resolved && (
                          <>
                            <dt>链接目标</dt>
                            <dd className="flex items-center justify-between gap-2">
                              <code className="font-mono text-xs break-all text-muted-foreground">
                                {item.resolved}
                              </code>
                              <div className="flex shrink-0 items-center gap-1">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="xs"
                                  className="h-7 gap-1 px-2 text-xs"
                                  onClick={() =>
                                    void onAct(() =>
                                      openLocalPath(item.resolved)
                                    )
                                  }
                                >
                                  <FolderOpen className="size-3.5" />
                                  打开目录
                                </Button>
                                <CopyButton
                                  value={item.resolved}
                                  label="复制链接目标"
                                  className="size-7"
                                />
                              </div>
                            </dd>
                          </>
                        )}
                      </dl>
                    </CollapsiblePanel>
                  </Collapsible>
                )
              })}
            </div>
          </section>
        </>
      )}
    </div>
  )
}
