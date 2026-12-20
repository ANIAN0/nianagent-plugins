import { SkillLoading } from "./skill-loading"
import { useEffect, useRef, useState } from "react"
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsiblePanel,
} from "@ui-sdk/react/collapsible"
import { ChevronRight, FolderTree, SlidersHorizontal } from "lucide-react"
import { SkillCheck, SkillSelect } from "./skill-controls"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Alert, AlertDescription } from "@/ui/alert"
import { callManagement as call } from "./management-client"

type Entry = {
  id: string
  name: string
  slug: string
  source: string
  version?: number
}
type Project = {
  projectId: string
  name: string
  items: { libraryId: string; state: string; location: string }[]
}
type Prefs = {
  revision: number
  tags: Record<string, string[]>
  presets: Record<string, string[]>
}
type Line = {
  projectId: string
  libraryId: string
  label: string
  detail: string
  previewId?: string
  conflicts?: string[]
  decisions?: Record<string, string>
  status: "ready" | "error" | "written" | "skipped"
}
function toggle(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id]
}

export function ProjectDistribution({
  onCreate,
  onImport,
  authored,
  external,
  revision,
  prefs,
  onPrefs,
  onRefresh,
}: {
  onCreate: () => void
  onImport: () => void
  authored: Entry[]
  external: Entry[]
  revision: number
  prefs: Prefs
  onPrefs: (prefs: Prefs) => void
  onRefresh: () => void
}) {
  const [projectsError, setProjectsError] = useState("")
  const [projects, setProjects] = useState<Project[]>()
  const [selected, setSelected] = useState<string[]>([])
  const [targets, setTargets] = useState<string[]>([])
  const [preset, setPreset] = useState("")
  const [location, setLocation] = useState(".agents/skills")
  const [directory, setDirectory] = useState("")
  const [mode, setMode] = useState("link")
  const [lines, setLines] = useState<Line[]>([])
  const [error, setError] = useState("")
  const lock = useRef(false)
  const [progress, setProgress] = useState("")
  const [busy, setBusy] = useState(false)
  const entries = [...authored, ...external]
  const groups = [
    { name: "自建 Skill", items: authored },
    { name: "外部 Skill", items: external },
  ]
  const resultGroups = [
    { status: "ready", label: "待确认" },
    { status: "error", label: "需处理" },
    { status: "written", label: "已应用" },
    { status: "skipped", label: "已跳过" },
  ].map((group) => ({
    ...group,
    count: lines.filter((row) => row.status === group.status).length,
  }))
  const readyCount = lines.filter(
    (row) => row.status === "ready" && row.previewId
  ).length
  useEffect(() => {
    const controller = new AbortController()
    call<Project[]>("listInstallations", {}, controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) {
          setProjects(next)
          setProjectsError("")
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setProjectsError(String(e))
      })
    return () => controller.abort()
  }, [revision])
  async function act(fn: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError("")
    try {
      await fn()
    } catch (e) {
      setError(String(e))
    } finally {
      lock.current = false
      setProgress("")
      setBusy(false)
    }
  }
  async function preview(target: Line): Promise<Line> {
    try {
      if (["delete", "export"].includes(mode)) {
        const result = await call<{ previewId: string; diff: string }>(
          "previewLibraryAction",
          { id: target.libraryId, action: mode, directory }
        )
        return {
          ...target,
          status: "ready",
          previewId: result.previewId,
          detail: result.diff,
        }
      }
      const result = await call<{
        previewId?: string
        diff?: string
        conflicts?: string[]
      }>("previewInstall", {
        projectId: target.projectId,
        libraryId: target.libraryId,
        location,
        mode,
        decisions: target.decisions || {},
      })
      if (!result.previewId)
        return {
          ...target,
          status: "error",
          detail: "选择冲突文件的内容后重新预览",
          conflicts: result.conflicts || [],
        }
      return {
        ...target,
        status: "ready",
        previewId: result.previewId,
        detail: result.diff || "",
        conflicts: [],
      }
    } catch (e) {
      if ((e as { code?: string }).code === "ALREADY_LINKED")
        return { ...target, status: "skipped", detail: String(e) }
      return { ...target, status: "error", detail: String(e) }
    }
  }
  async function prepare(retry: boolean) {
    const next: Line[] = retry
      ? [...lines]
      : (["delete", "export"].includes(mode) ? [""] : targets).flatMap(
          (projectId) =>
            selected.map((libraryId) => ({
              projectId,
              libraryId,
              label: [
                projects?.find((p) => p.projectId === projectId)?.name ??
                  projectId,
                [
                  authored.some((row) => row.id === libraryId)
                    ? "自建 Skill"
                    : external.some((row) => row.id === libraryId)
                      ? "外部 Skill"
                      : "",
                  entries.find((row) => row.id === libraryId)?.name ??
                    libraryId,
                ]
                  .filter(Boolean)
                  .join(" · "),
              ]
                .filter(Boolean)
                .join(" · "),
              detail: "",
              status: "ready" as const,
            }))
        )
    const work = next
      .map((row, i) => ({ row, i }))
      .filter(({ row }) => !retry || row.status === "error")
    let done = 0
    for (const { row, i } of work) {
      setProgress("预览 " + done + "/" + work.length + " · " + row.label)
      next[i] = await preview({ ...row, previewId: undefined })
      done++
      setLines(next.slice(0, retry ? next.length : i + 1))
    }
    setLines(next)
  }
  async function apply(only?: Line) {
    const next = [...lines]
    let done = 0
    for (const [i, row] of next.entries()) {
      if ((only ? row !== only : row.status !== "ready") || !row.previewId)
        continue
      setProgress(
        "应用 " + done + "/" + (only ? 1 : readyCount) + " · " + row.label
      )
      try {
        const r = await call<{ outcome: string; reason: string }>(
          ["delete", "export"].includes(mode)
            ? "applyLibraryAction"
            : "applyInstall",
          { previewId: row.previewId }
        )
        next[i] = {
          ...row,
          status: r.outcome === "written" ? "written" : "error",
          detail: r.reason || r.outcome,
        }
      } catch (e) {
        const receipt = await (
          ["delete", "export"].includes(mode)
            ? call<{ id: string; outcome: string; reason: string }[]>(
                "activity"
              ).then((rows) => rows.find((r) => r.id === row.previewId))
            : call<{ outcome: string; reason: string }>("installResult", {
                previewId: row.previewId,
              })
        ).catch(() => undefined)
        next[i] = {
          ...row,
          status: receipt?.outcome === "written" ? "written" : "error",
          detail:
            receipt?.outcome === "written"
              ? receipt.reason || "已完成"
              : (receipt
                  ? "操作未确认完成。" + receipt.reason
                  : "暂时无法核对结果，请先查询操作记录。") +
                " " +
                String(e),
        }
      }
      done++
      setLines([...next])
    }
    onRefresh()
  }
  return (
    <section className="flex min-w-0 flex-col gap-4">
      {busy && (
        <div
          role="status"
          className="rounded-lg bg-muted/50 px-3.5 py-2 text-xs text-muted-foreground"
        >
          {progress || "正在处理分发操作…"}
        </div>
      )}
      {projectsError && (
        <Alert>
          <AlertDescription>
            项目清单刷新失败，状态可能已变化。{projectsError}
            <Button variant="outline" size="xs" onClick={onRefresh}>
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {!entries.length && (
        <section className="flex flex-col items-center justify-center gap-4 rounded-xl border border-dashed border-border bg-card/60 px-6 py-14 text-center">
          <span className="inline-flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <FolderTree className="size-6" aria-hidden="true" />
          </span>
          <div className="grid max-w-md gap-1.5">
            <h2 className="text-base font-semibold">尚无可分发的 Skill</h2>
            <p className="text-sm text-muted-foreground">
              先将 Skill 加入库，再选择目标项目创建共享链接。
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <Button size="lg" onClick={onCreate} disabled={busy}>
              新建 Skill
            </Button>
            <Button
              size="lg"
              variant="outline"
              onClick={onImport}
              disabled={busy}
            >
              导入外部 Skill
            </Button>
          </div>
        </section>
      )}
      {(entries.length > 0 || Object.keys(prefs.presets).length > 0) && (
        <fieldset
          disabled={busy}
          className="sw-distribution grid min-w-0 overflow-hidden rounded-xl border border-border bg-card lg:grid-cols-2"
        >
          <legend className="sr-only">项目分发与预设</legend>
          <section className="grid min-w-0 content-start gap-4 p-5 sm:p-6">
            {(entries.length > 0 || selected.length > 0) && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-semibold">选择 Skill</h2>
                    {selected.length > 0 && (
                      <Badge variant="secondary">
                        已选 {selected.length} 项
                      </Badge>
                    )}
                  </div>
                  {entries.length > 1 && (
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={busy}
                        onClick={() => {
                          setLines([])
                          setSelected(entries.map((e) => e.id))
                        }}
                      >
                        全选
                      </Button>
                      {selected.length > 0 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          onClick={() => {
                            setLines([])
                            setSelected([])
                          }}
                        >
                          清空
                        </Button>
                      )}
                    </div>
                  )}
                </div>

                <fieldset className="grid gap-3">
                  <legend className="sr-only">可选择的 Skill</legend>
                  {groups
                    .filter((group) => group.items.length)
                    .map((group) => (
                      <fieldset key={group.name} className="grid gap-1.5">
                        <legend className="mb-0.5 text-[11px] font-medium text-muted-foreground/80">
                          {group.name}（{group.items.length}）
                        </legend>
                        <div className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border">
                          {group.items.map((row) => (
                            <label
                              className="skill-choice flex cursor-pointer items-center gap-2.5 bg-background/50 px-3 py-2 text-[13.5px] transition-colors hover:bg-muted/40"
                              key={row.id}
                            >
                              <SkillCheck
                                disabled={busy}
                                checked={selected.includes(row.id)}
                                onChange={() => {
                                  setLines([])
                                  setSelected(toggle(selected, row.id))
                                }}
                              />
                              <span className="min-w-0 flex-1 truncate font-medium">
                                {row.name}
                              </span>
                              {row.version && (
                                <span className="text-[11px] text-muted-foreground tabular-nums">
                                  V{row.version}
                                </span>
                              )}
                            </label>
                          ))}
                        </div>
                      </fieldset>
                    ))}
                  {selected
                    .filter((id) => !entries.some((e) => e.id === id))
                    .map((id) => (
                      <label
                        className="skill-choice flex cursor-pointer items-center gap-2.5 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm"
                        key={id}
                      >
                        <SkillCheck
                          disabled={busy}
                          checked
                          onChange={() => {
                            setLines([])
                            setSelected(toggle(selected, id))
                          }}
                        />
                        <span className="min-w-0 flex-1 truncate">
                          无法读取的成员 {id}
                        </span>
                      </label>
                    ))}
                </fieldset>
              </>
            )}

            <Collapsible className="border-t border-border pt-3.5">
              <CollapsibleTrigger className="group flex w-full items-center gap-2 text-sm font-medium text-foreground">
                <ChevronRight className="size-4 text-muted-foreground transition-transform group-aria-expanded:rotate-90" />
                组合预设
                {Object.keys(prefs.presets).length > 0 && (
                  <Badge variant="outline" className="ml-auto font-normal">
                    {Object.keys(prefs.presets).length} 个
                  </Badge>
                )}
              </CollapsibleTrigger>
              <CollapsiblePanel className="grid gap-2.5 pt-3">
                {Object.keys(prefs.presets).length > 0 && (
                  <SkillSelect
                    label="载入预设"
                    placeholder="选择已有预设快速载入…"
                    value=""
                    options={Object.keys(prefs.presets).map((name) => [
                      name,
                      name,
                    ])}
                    disabled={busy}
                    onChange={(name) => {
                      setLines([])
                      setPreset(name)
                      setSelected(prefs.presets[name] || [])
                    }}
                  />
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    className="h-9 min-w-36 flex-1"
                    aria-label="预设名称"
                    placeholder="输入预设名称以保存当前勾选"
                    value={preset}
                    onChange={(e) => setPreset(e.target.value)}
                  />
                  <Button
                    variant="outline"
                    size="lg"
                    disabled={!preset.trim() || !selected.length}
                    onClick={() =>
                      void act(async () =>
                        onPrefs(
                          await call<Prefs>("savePreset", {
                            revision: prefs.revision,
                            name: preset.trim(),
                            members: selected,
                          })
                        )
                      )
                    }
                  >
                    保存组合
                  </Button>
                  {Object.hasOwn(prefs.presets, preset) && (
                    <Button
                      variant="ghost"
                      size="lg"
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          onPrefs(
                            await call<Prefs>("savePreset", {
                              revision: prefs.revision,
                              name: preset,
                              members: [],
                            })
                          )
                          setPreset("")
                        })
                      }
                    >
                      删除预设
                    </Button>
                  )}
                </div>
              </CollapsiblePanel>
            </Collapsible>
          </section>

          <section className="grid min-w-0 content-start gap-4 border-t border-border bg-sidebar/60 p-5 sm:p-6 lg:border-t-0 lg:border-l">
            {selected.some((id) => entries.some((entry) => entry.id === id)) ? (
              <>
                <h2 className="flex items-center gap-2 text-base font-semibold">
                  <SlidersHorizontal className="size-4 text-primary" />
                  配置操作
                </h2>
                <div className="grid gap-1.5">
                  <label
                    className="text-xs font-semibold text-muted-foreground"
                    htmlFor="distribution-mode"
                  >
                    操作方式
                  </label>
                  <SkillSelect
                    id="distribution-mode"
                    label="操作方式"
                    value={mode}
                    disabled={busy}
                    onChange={(value) => {
                      setLines([])
                      setMode(value)
                    }}
                    options={[
                      ["link", "创建链接"],
                      ["unlink", "解除链接"],
                      ["publish", "发布自建版本到共享源"],
                      ["takeover", "将实体目录迁移为链接"],
                      ["export", "导出库条目"],
                      ["delete", "删除库条目"],
                    ]}
                  />
                </div>
                {!["delete", "export"].includes(mode) && (
                  <>
                    <fieldset className="grid gap-2">
                      <div className="flex items-center justify-between gap-2">
                        <legend className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                          <FolderTree className="size-3.5" />
                          目标项目
                        </legend>
                        {projects && projects.length > 1 && (
                          <div className="flex items-center gap-1">
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={busy}
                              onClick={() => {
                                setLines([])
                                setTargets(projects.map((p) => p.projectId))
                              }}
                            >
                              全选
                            </Button>
                            {targets.length > 0 && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={busy}
                                onClick={() => {
                                  setLines([])
                                  setTargets([])
                                }}
                              >
                                清空
                              </Button>
                            )}
                          </div>
                        )}
                      </div>
                      {!projects && !projectsError && !error && (
                        <SkillLoading label="正在读取项目…" shape="list" />
                      )}
                      {projects?.length === 0 && (
                        <span className="text-sm text-muted-foreground">
                          暂无可选项目
                        </span>
                      )}
                      <div className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border">
                        {projects?.map((row) => {
                          const linkedCount = selected.filter((id) =>
                            row.items.some(
                              (item) =>
                                item.libraryId === id &&
                                item.location === location &&
                                item.state === "sharedLink"
                            )
                          ).length
                          return (
                            <label
                              className="skill-choice flex cursor-pointer items-center gap-2.5 bg-card px-3 py-2 text-[13.5px] transition-colors hover:bg-muted/40"
                              key={row.projectId}
                            >
                              <SkillCheck
                                disabled={busy}
                                checked={targets.includes(row.projectId)}
                                onChange={() => {
                                  setLines([])
                                  setTargets(toggle(targets, row.projectId))
                                }}
                              />
                              <span className="min-w-0 flex-1 truncate font-medium">
                                {row.name}
                              </span>
                              {selected.length > 0 && (
                                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                                  {linkedCount}/{selected.length} 已链接
                                </span>
                              )}
                            </label>
                          )
                        })}
                      </div>
                    </fieldset>

                    <div className="grid gap-1.5">
                      <label
                        htmlFor="distribution-location"
                        className="text-xs font-semibold text-muted-foreground"
                      >
                        项目安装位置
                      </label>
                      <SkillSelect
                        label="项目安装位置"
                        id="distribution-location"
                        value={location}
                        disabled={busy}
                        options={[".agents/skills", ".claude/skills"].map(
                          (path) => [path, path]
                        )}
                        onChange={(value) => {
                          setLines([])
                          setLocation(value)
                        }}
                      />
                    </div>
                  </>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {mode === "export" && (
                    <Input
                      className="h-9 min-w-44 flex-1 font-mono text-xs"
                      aria-label="导出父目录"
                      placeholder="输入导出目标父目录路径"
                      value={directory}
                      onChange={(e) => {
                        setLines([])
                        setDirectory(e.target.value)
                      }}
                    />
                  )}
                  <Button
                    size="lg"
                    className="ml-auto"
                    disabled={
                      (!["delete", "export"].includes(mode) &&
                        !targets.length) ||
                      !selected.length ||
                      (mode === "export" && !directory.trim())
                    }
                    onClick={() => void act(() => prepare(false))}
                  >
                    预览操作
                  </Button>
                </div>
              </>
            ) : (
              <div className="flex min-h-48 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-card/50 p-6 text-center">
                <SlidersHorizontal className="size-5 text-muted-foreground" />
                <p className="text-sm font-medium text-foreground">
                  在左侧勾选至少一个 Skill
                </p>
                <p className="max-w-xs text-xs text-muted-foreground">
                  选择后可在此配置批量链接、解除链接、发布或导出等操作。
                </p>
              </div>
            )}
          </section>
        </fieldset>
      )}
      {lines.length > 0 && (
        <section className="sw-result-overview" aria-label="操作结果汇总">
          <h2>分发清单 · {lines.length} 项</h2>
          <div className="sw-result-meter" aria-hidden="true">
            {resultGroups
              .filter((group) => group.count)
              .map((group) => (
                <span
                  key={group.status}
                  data-status={group.status}
                  style={{ flexGrow: group.count }}
                />
              ))}
          </div>
          <p>
            {resultGroups
              .filter((group) => group.count)
              .map((group) => group.label + " " + group.count)
              .join(" · ")}
          </p>
        </section>
      )}
      {lines.map((row) => (
        <div
          key={row.projectId + row.libraryId}
          className="sw-plan-result"
          data-result={row.status}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-sm font-semibold">{row.label}</strong>
            <Badge
              variant={
                row.status === "error"
                  ? "destructive"
                  : row.status === "written"
                    ? "secondary"
                    : "outline"
              }
              className={
                row.status === "written"
                  ? "border-status-success/25 bg-status-success/12 text-status-success"
                  : undefined
              }
            >
              {
                {
                  ready: "待确认",
                  error: "需处理",
                  written: "已应用",
                  skipped: "已跳过",
                }[row.status]
              }
            </Badge>
          </div>
          <pre className="skill-path whitespace-pre-wrap">{row.detail}</pre>
          {row.status === "error" && row.previewId && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void act(() => apply(row))}
            >
              继续原操作
            </Button>
          )}
          {row.conflicts && row.conflicts.length > 0 && (
            <div className="grid gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
              {row.conflicts.map((path) => (
                <div
                  className="grid gap-1.5 rounded-md border border-border bg-card p-2.5"
                  key={path}
                >
                  <code className="font-mono text-xs break-all text-foreground">
                    {path}
                  </code>
                  <SkillSelect
                    label={"处理冲突：" + path}
                    placeholder="选择冲突保留方式…"
                    value={row.decisions?.[path] || ""}
                    options={[
                      ["local", "保留本地"],
                      ["library", "使用工作台版本"],
                    ]}
                    disabled={busy}
                    onChange={(value) => {
                      setLines((items) =>
                        items.map((item) =>
                          item === row
                            ? {
                                ...row,
                                decisions: { ...row.decisions, [path]: value },
                              }
                            : item
                        )
                      )
                    }}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
      {(readyCount > 0 || lines.some((row) => row.status === "error")) && (
        <div className="flex flex-wrap justify-end gap-2">
          {lines.some((row) => row.status === "error") && (
            <Button
              size="lg"
              variant="outline"
              disabled={busy}
              onClick={() => void act(() => prepare(true))}
            >
              重新预览失败项
            </Button>
          )}
          {readyCount > 0 && (
            <Button
              size="lg"
              variant={mode === "delete" ? "destructive" : "default"}
              disabled={busy}
              onClick={() => void act(() => apply())}
            >
              {mode === "delete" ? `删除 ${readyCount} 个库条目` : "确认应用"}
            </Button>
          )}
        </div>
      )}
    </section>
  )
}
