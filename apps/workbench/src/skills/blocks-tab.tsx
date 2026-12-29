"use client"

import { Button as ButtonPrimitive } from "@ui-sdk/react/button"
import { useEffect, useState, useSyncExternalStore } from "react"
import {
  MoreHorizontal,
  ArrowDown,
  ArrowUp,
  FileCode2,
  History,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/ui/dropdown-menu"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Textarea } from "@/ui/textarea"
import { CopyButton } from "./skill-controls"
import type { SkillDetail } from "./api"

type Draft = {
  revision: string
  heading: string
  content: string
  reason: string
  path: string
}
type Session = { entries: Record<string, Draft>; block: string; file: string }

const volatileDrafts = new Map<string, Session>()
const storageListeners = new Set<() => void>()
function subscribeStorage(listener: () => void) {
  storageListeners.add(listener)
  return () => { storageListeners.delete(listener) }
}
function notifyStorage() {
  for (const listener of storageListeners) listener()
}
export function clearSkillDrafts(id: string) {
  const key = "moon.skill.drafts." + id
  if (volatileDrafts.delete(key)) notifyStorage()
  try {
    sessionStorage.removeItem(key)
  } catch {}
}
export function BlocksTab({
  busy,
  detail,
  onAddBlock,
  onUpdateBlock,
  onDeleteBlock,
  onMoveBlock,
  onOpenLineage,
  onSaveAsset,
  onDeleteAsset,
}: {
  busy: boolean
  detail: SkillDetail
  onAddBlock: (payload: {
    revision: string
    heading: string
    content: string
    reason: string
  }) => Promise<boolean>
  onUpdateBlock: (
    blockId: string,
    payload: {
      revision: string
      heading: string
      content: string
      reason: string
    }
  ) => Promise<boolean>
  onDeleteBlock: (blockId: string) => void
  onMoveBlock: (index: number, delta: -1 | 1) => void
  onOpenLineage: (blockId: string) => void
  onSaveAsset: (payload: {
    revision: string
    relPath: string
    content: string
    reason: string
  }) => Promise<boolean>
  onDeleteAsset: (relPath: string, onDeleted: () => void) => void
}) {
  const revision = detail.skill.revision
  const key = "moon.skill.drafts." + detail.skill.id
  const [session, setSession] = useState<Session>(() => {
    try {
      const memory = volatileDrafts.get(key)
      if (memory) return memory
      const raw = sessionStorage.getItem(key)
      if (raw) return JSON.parse(raw)
    } catch {}
    return { entries: {}, block: "", file: "new" }
  })
  const storageError = useSyncExternalStore(subscribeStorage, () => volatileDrafts.has(key), () => false)
  useEffect(() => {
    try {
      if (Object.keys(session.entries).length)
        sessionStorage.setItem(key, JSON.stringify(session))
      else sessionStorage.removeItem(key)
      if (volatileDrafts.delete(key)) notifyStorage()
    } catch {
      volatileDrafts.set(key, session)
      notifyStorage()
      const warn = (event: BeforeUnloadEvent) => {
        event.preventDefault()
        event.returnValue = true
      }
      window.addEventListener("beforeunload", warn)
      return () => window.removeEventListener("beforeunload", warn)
    }
  }, [key, session])
  const empty = { revision, heading: "", content: "", reason: "", path: "" }
  const editingBlockId = session.block
  const blockKey = "block:" + editingBlockId
  const assetKey = "file:" + session.file
  const add = session.entries.add ?? empty
  const edit = session.entries[blockKey] ?? empty
  const addingBlock = Boolean(session.entries.add)
  const { heading: addHeading, content: addContent, reason: addReason } = add
  const {
    heading: editHeading,
    content: editContent,
    reason: editReason,
  } = edit
  const currentFile = detail.assets.find(
    (a) => a.id === session.file || "saved:" + a.relPath === session.file
  )
  const assetDraft = session.entries[assetKey] ?? {
    ...empty,
    path: currentFile?.relPath ?? "",
    content: currentFile?.content ?? "",
  }
  function put(id: string, draft: Draft) {
    setSession((old) => ({ ...old, entries: { ...old.entries, [id]: draft } }))
  }
  function discard(id: string, expected?: Draft) {
    setSession((old) => {
      if (expected && old.entries[id] !== expected) return old
      const entries = { ...old.entries }
      delete entries[id]
      return {
        ...old,
        entries,
        block: id === "block:" + old.block ? "" : old.block,
        file: id === "file:" + old.file ? "new" : old.file,
      }
    })
  }
  const [rightPane, setRightPane] = useState<"assets" | "preview">("assets")
  const {
    path: assetPath,
    content: assetContent,
    reason: assetReason,
  } = assetDraft

  const submitAddBlock = async () => {
    const ok = await onAddBlock({
      revision: add.revision,
      heading: addHeading,
      content: addContent,
      reason: addReason,
    })
    if (ok) {
      discard("add", add)
    }
  }

  const submitEditBlock = async (blockId: string) => {
    const ok = await onUpdateBlock(blockId, {
      revision: edit.revision,
      heading: editHeading,
      content: editContent,
      reason: editReason,
    })
    if (ok) {
      discard(blockKey, edit)
    }
  }

  const submitSaveAsset = async () => {
    const ok = await onSaveAsset({
      revision: assetDraft.revision,
      relPath: assetPath,
      content: assetContent,
      reason: assetReason || "更新附属文件",
    })
    if (ok) {
      setSession((old) => {
        if (old.entries[assetKey] !== assetDraft) return old
        const entries = { ...old.entries }
        delete entries[assetKey]
        return {
          ...old,
          entries,
          file: old.file === session.file ? "saved:" + assetPath : old.file,
        }
      })
    }
  }

  return (
    <div className="sw-composer sw-document-body">
      {/* 段落编排区 */}
      <section className="min-w-0 shrink-0 p-5">
        {storageError && (
          <p role="alert">浏览器无法暂存，请在离开前保存内容。</p>
        )}
        {Object.entries(session.entries).map(([id, draft]) => {
          const block = id.startsWith("block:")
            ? detail.blocks.find((b) => b.id === id.slice(6))
            : undefined
          const file = detail.assets.find((a) => a.relPath === draft.path)
          const conflict = draft.revision !== revision
          const missing = id.startsWith("block:") && !block
          if (
            !conflict &&
            !missing &&
            (id === blockKey || id === assetKey || id === "add")
          )
            return null
          return (
            <div
              key={id}
              className="mb-3 space-y-2 rounded-lg border p-3 text-sm wrap-anywhere"
            >
              {conflict ? "内容已更新，请核对最新内容和未保存的输入" : "未保存"}{" "}
              · {draft.path || draft.heading || block?.heading || "正文段落"}
              <details>
                <summary>查看内容</summary>
                <pre className="wrap-anywhere whitespace-pre-wrap">
                  最新内容：{block?.heading}{" "}
                  {block?.content ?? file?.content ?? "无"}
                </pre>
                <pre className="wrap-anywhere whitespace-pre-wrap">
                  我的输入：{draft.heading} {draft.content}
                  {"\n"}
                  {draft.reason}
                </pre>
              </details>
              <div className="flex flex-wrap gap-2">
                {!missing && (
                  <Button
                    size="xs"
                    disabled={busy}
                    onClick={() => {
                      put(id, { ...draft, revision })
                      if (block)
                        setSession((old) => ({ ...old, block: block.id }))
                      if (id.startsWith("file:")) {
                        setSession((old) => ({ ...old, file: id.slice(5) }))
                        setRightPane("assets")
                      }
                    }}
                  >
                    {conflict ? "已核对，继续编辑" : "继续编辑"}
                  </Button>
                )}
                {missing && <span>原段落已删除，请复制输入后新增段落。</span>}
                <Button
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => discard(id)}
                >
                  放弃输入
                </Button>
              </div>
            </div>
          )
        })}
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b pb-4">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold tracking-tight text-foreground">
              正文段落
            </h2>
            {detail.skill.description && (
              <p className="mt-1 text-sm break-words text-muted-foreground">
                {detail.skill.description}
              </p>
            )}
          </div>
          <Button
            type="button"
            size="sm"
            className="h-8 shrink-0 gap-1 px-3 text-xs"
            disabled={busy || addingBlock}
            onClick={() => put("add", empty)}
          >
            <Plus className="size-3.5" />
            新增段落
          </Button>
        </div>

        {addingBlock && (
          <div className="mb-4 rounded-xl border border-primary/40 bg-card p-4">
            <div className="mb-2.5 text-xs font-medium text-foreground">
              新增正文块
            </div>
            <div className="space-y-2">
              <label className="grid gap-1.5">
                <span className="skill-label">段落标题（可选）</span>
                <Input
                  value={addHeading}
                  onChange={(e) =>
                    put("add", { ...add, heading: e.target.value })
                  }
                  placeholder="段落小标题（可选，如：前置校验规则）"
                  className="h-8 text-xs"
                />
              </label>
              <label className="grid gap-1.5">
                <span className="skill-label">正文内容</span>
                <Textarea
                  value={addContent}
                  onChange={(e) =>
                    put("add", { ...add, content: e.target.value })
                  }
                  rows={4}
                  placeholder="输入这段话的 Markdown 内容…"
                  className="font-mono text-xs"
                />
              </label>
              <label className="grid gap-1.5">
                <span className="skill-label">新增原因</span>
                <Input
                  value={addReason}
                  onChange={(e) =>
                    put("add", { ...add, reason: e.target.value })
                  }
                  placeholder="变更原因（必填，用于版本溯源）"
                  className="h-8 text-xs"
                />
              </label>
            </div>
            <div className="mt-3 flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                onClick={() => discard("add")}
              >
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-8 text-xs"
                disabled={busy || !addContent.trim() || !addReason.trim()}
                onClick={() => void submitAddBlock()}
              >
                确认加入
              </Button>
            </div>
          </div>
        )}

        {detail.blocks.length === 0 ? (
          !addingBlock && (
            <div className="rounded-xl border border-dashed border-border bg-card p-8 text-center text-xs text-muted-foreground">
              尚无正文段落。
            </div>
          )
        ) : (
          <div className="sw-manuscript">
            {detail.blocks.map((blk, idx) => {
              const editing = editingBlockId === blk.id
              return (
                <div
                  key={blk.id}
                  data-editing={editing || undefined}
                  className="min-w-0 border-b bg-card p-4 last:border-b-0 sm:p-5"
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-semibold text-muted-foreground">
                        #{idx + 1}
                      </span>
                      {blk.heading && (
                        <span className="text-sm font-semibold break-words text-foreground">
                          {blk.heading}
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {!editing && (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          className="h-7 gap-1 px-2.5 text-xs"
                          onClick={() => {
                            setSession((old) => ({
                              ...old,
                              block: blk.id,
                              entries: {
                                ...old.entries,
                                ["block:" + blk.id]: old.entries[
                                  "block:" + blk.id
                                ] ?? {
                                  ...empty,
                                  heading: blk.heading,
                                  content: blk.content,
                                },
                              },
                            }))
                          }}
                        >
                          <Pencil className="size-3" />
                          编辑
                        </Button>
                      )}
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              size="icon-xs"
                              variant="outline"
                              className="size-7"
                              aria-label={"段落 " + (idx + 1) + " 的操作"}
                            />
                          }
                        >
                          <MoreHorizontal />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            disabled={busy || idx === 0}
                            onClick={() => onMoveBlock(idx, -1)}
                          >
                            <ArrowUp />
                            上移
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={busy || idx === detail.blocks.length - 1}
                            onClick={() => onMoveBlock(idx, 1)}
                          >
                            <ArrowDown />
                            下移
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() => onOpenLineage(blk.id)}
                          >
                            <History />
                            查看溯源
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            onClick={() => onDeleteBlock(blk.id)}
                          >
                            <Trash2 />
                            删除段落
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>

                  {editing ? (
                    <div className="mt-2 space-y-2 border-t border-border pt-3">
                      <label className="grid gap-1.5">
                        <span className="skill-label">段落标题（可选）</span>
                        <Input
                          value={editHeading}
                          onChange={(e) =>
                            put(blockKey, { ...edit, heading: e.target.value })
                          }
                          className="h-8 text-xs"
                        />
                      </label>
                      <label className="grid gap-1.5">
                        <span className="skill-label">正文内容</span>
                        <Textarea
                          value={editContent}
                          onChange={(e) =>
                            put(blockKey, { ...edit, content: e.target.value })
                          }
                          rows={5}
                          className="font-mono text-xs"
                        />
                      </label>
                      <label className="grid gap-1.5">
                        <span className="skill-label">修改原因</span>
                        <Input
                          value={editReason}
                          onChange={(e) =>
                            put(blockKey, { ...edit, reason: e.target.value })
                          }
                          placeholder="本次修改原因（必填）"
                          className="h-8 text-xs"
                        />
                      </label>
                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-8 text-xs"
                          onClick={() => discard(blockKey)}
                        >
                          取消
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          className="h-8 text-xs"
                          disabled={
                            busy || !editContent.trim() || !editReason.trim()
                          }
                          onClick={() => void submitEditBlock(blk.id)}
                        >
                          保存修改
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <pre className="font-sans text-sm leading-7 wrap-anywhere whitespace-pre-wrap text-foreground/90">
                      {blk.content}
                    </pre>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* 右侧栏：附属文件与编译预览 */}
      <aside className="flex w-full shrink-0 flex-col border-t border-border bg-sidebar/40">
        <div className="flex h-12 shrink-0 items-center border-b border-border px-4">
          <div
            role="tablist"
            aria-label="辅助面板"
            className="grid h-8 w-full grid-cols-2 items-center rounded-lg bg-muted/70 p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={rightPane === "assets"}
              onClick={() => setRightPane("assets")}
              className={`inline-flex h-7 items-center justify-center rounded-md px-2 text-xs transition-colors ${
                rightPane === "assets"
                  ? "bg-card font-medium text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              附属文件
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rightPane === "preview"}
              onClick={() => setRightPane("preview")}
              className={`inline-flex h-7 items-center justify-center rounded-md px-2 text-xs transition-colors ${
                rightPane === "preview"
                  ? "bg-card font-medium text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              SKILL.md 预览
            </button>
          </div>
        </div>

        {rightPane === "assets" ? (
          <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
            {detail.assets.length > 0 ? (
              <div className="grid gap-1.5 border-b border-border pb-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-muted-foreground">
                    已有文件
                  </span>
                  {assetPath && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="h-6 px-2 text-xs"
                      onClick={() =>
                        setSession((old) => ({ ...old, file: "new" }))
                      }
                    >
                      <Plus className="size-3" />
                      新建文件
                    </Button>
                  )}
                </div>
                <div className="grid max-h-44 gap-1 overflow-y-auto">
                  {detail.assets.map((a) => {
                    const selected = assetPath === a.relPath
                    return (
                      <div
                        key={a.id}
                        className={`flex h-8 min-w-0 items-center justify-between gap-2 rounded-lg px-2.5 text-xs transition-colors ${
                          selected
                            ? "bg-card font-medium text-foreground ring-1 ring-border"
                            : "text-foreground hover:bg-muted/60"
                        }`}
                      >
                        <ButtonPrimitive
                          type="button"
                          onClick={() => {
                            setSession((old) => ({ ...old, file: a.id }))
                          }}
                          className="inline-flex min-w-0 flex-1 items-center gap-2 py-1 text-left font-mono"
                          title={a.relPath}
                        >
                          <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="truncate">{a.relPath}</span>
                        </ButtonPrimitive>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="size-6 shrink-0 text-muted-foreground hover:text-destructive"
                          onClick={() =>
                            onDeleteAsset(a.relPath, () => {
                              if (
                                currentFile?.id === a.id &&
                                !session.entries[assetKey]
                              )
                                setSession((old) => ({ ...old, file: "new" }))
                            })
                          }
                          aria-label={`删除 ${a.relPath}`}
                        >
                          <Trash2 className="size-3" />
                        </Button>
                      </div>
                    )
                  })}
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground">
                尚无附属文件
              </div>
            )}

            <div className="grid gap-3">
              <label htmlFor="asset-path" className="grid gap-1.5">
                <span className="text-xs font-medium text-foreground">
                  文件路径
                </span>
                <Input
                  id="asset-path"
                  value={assetPath}
                  onChange={(e) =>
                    put(assetKey, { ...assetDraft, path: e.target.value })
                  }
                  placeholder="scripts/validate.py"
                  className="h-8 bg-card font-mono text-xs"
                />
              </label>

              <label htmlFor="asset-body" className="grid gap-1.5">
                <span className="text-xs font-medium text-foreground">
                  文件内容
                </span>
                <Textarea
                  id="asset-body"
                  value={assetContent}
                  onChange={(e) =>
                    put(assetKey, { ...assetDraft, content: e.target.value })
                  }
                  rows={8}
                  placeholder="脚本或参考文件内容…"
                  className="min-h-40 bg-card font-mono text-xs leading-relaxed"
                />
              </label>

              <label htmlFor="asset-reason" className="grid gap-1.5">
                <span className="text-xs font-medium text-foreground">
                  变更原因
                </span>
                <Input
                  id="asset-reason"
                  value={assetReason}
                  onChange={(e) =>
                    put(assetKey, { ...assetDraft, reason: e.target.value })
                  }
                  placeholder="补充校验脚本"
                  className="h-8 bg-card text-xs"
                />
              </label>

              <div className="flex items-center justify-end gap-2 pt-1">
                {(assetPath || assetContent) && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 px-3 text-xs"
                    disabled={busy}
                    onClick={() => discard(assetKey)}
                  >
                    清空
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  className="h-8 px-3 text-xs"
                  disabled={busy || !assetPath.trim()}
                  onClick={() => void submitSaveAsset()}
                >
                  保存附属文件
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-1 flex-col gap-2 overflow-y-auto p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">
                编译输出
              </span>
              <CopyButton
                value={detail.compiledMd}
                label="复制 SKILL.md"
                className="size-7"
              />
            </div>
            <pre className="flex-1 overflow-auto rounded-lg border border-border bg-card p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">
              {detail.compiledMd}
            </pre>
          </div>
        )}
      </aside>
    </div>
  )
}
