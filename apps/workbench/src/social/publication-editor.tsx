"use client"

import { confirmTransfer, localRequest, receive } from "@/workbench/handoff"
import { useIncoming } from "@/workbench/transfer-actions"
import { useLayoutEffect, useEffect, useState, useRef } from "react"
import { ChevronUp, Folder, Plus, X } from "lucide-react"
import { Button } from "@/ui/button"
import { Checkbox } from "@/ui/checkbox"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/ui/dialog"
import { Input } from "@/ui/input"
import { Textarea } from "@/ui/textarea"
import { notifyToast } from "@/workbench/plugin-client"
import { api, PLATFORM_LABEL, type Root } from "./types"

export type Target = {
  platform: string
  alias: string
  kind: string
  mode: string
  intent: string
  title: string
  body: string
  tags: string
  rootId: string
  files: string[]
  cover: string
  author: string
  digest: string
  publishAt: string
  immediate?: boolean
}
export type Publisher = {
  platform: string
  alias: string
  nickname: string
  uid?: string
  avatar?: string
  preferred: boolean
  state: string
  checked: string
}
export type Work = {
  id: string
  name: string
  targets: Target[]
  revision: number
  updatedAt: string
}
export type Queue = {
  identities: Publisher[]
  affected?: Record<string, string[]>
  installed: boolean
  busy: Record<string, boolean>
  messages: Record<string, string>
}
export const base = "/v1/publishing"
export const selectClass =
  "h-8 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
export function localTime(date = new Date()) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16)
}
export function post<T>(path: string, data: unknown) {
  return api<T>(base + path, { method: "POST", body: JSON.stringify(data) })
}
function fresh(rootId: string, queue: Queue, platform = "douyin"): Target {
  return {
    platform,
    alias:
      queue.identities.find((a) => a.platform === platform && a.preferred)
        ?.alias ||
      queue.identities.find((a) => a.platform === platform)?.alias ||
      "main",
    kind: platform === "wechat" ? "article" : "note",
    intent: "publish",
    mode: "auto",
    title: "",
    body: "",
    tags: "",
    rootId,
    files: [],
    cover: "",
    author: "",
    digest: "",
    publishAt: "",
  }
}
function Files({
  target: t,
  patch,
}: {
  target: Target
  patch: (v: Partial<Target>) => void
}) {
  const [dir, setDir] = useState("")
  const [list, setList] = useState<{ dirs: string[]; files: string[] }>()
  const [error, setError] = useState("")
  const [refresh, reload] = useState(0)
  const requestKey = JSON.stringify([dir, t.rootId, refresh])
  const [previousKey, setPreviousKey] = useState(requestKey)
  if (previousKey !== requestKey) {
    setPreviousKey(requestKey)
    setList(undefined)
    setError("")
  }
  useEffect(() => {
    if (!t.rootId) return
    let live = true
    api<{ dirs: string[]; files: string[] }>(
      base + "/files?" + new URLSearchParams({ dir, rootId: t.rootId })
    )
      .then((v) => {
        if (live) setList(v)
      })
      .catch((e) => {
        if (live) setError(e.message)
      })
    return () => {
      live = false
    }
  }, [dir, t.rootId, refresh])
  const path = (n: string) => (dir ? dir + "/" + n : n)
  const valid = (n: string) =>
    t.kind === "article"
      ? /\.(md|html|txt)$/i.test(n)
      : t.kind === "video"
        ? /\.(mp4|mov|m4v)$/i.test(n)
        : /\.(png|jpe?g|webp)$/i.test(n)
  const files = list?.files.filter(valid) ?? []
  if (!t.rootId) return null
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex items-center gap-2">
        <Button
          size="xs"
          variant="outline"
          disabled={!dir}
          onClick={() => setDir(dir.split("/").slice(0, -1).join("/"))}
        >
          上一级
        </Button>
        <span className="truncate text-xs text-muted-foreground">
          {dir || "素材目录"}
        </span>
      </div>
      <div className="max-h-36 overflow-auto rounded-lg border p-1 text-xs">
        {error ? (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => reload((x) => x + 1)}
          >
            {error} · 重试
          </Button>
        ) : !list ? (
          "读取中…"
        ) : (
          <>
            {list.dirs.map((n) => (
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded p-1.5 text-left hover:bg-muted"
                key={n}
                onClick={() => setDir(path(n))}
              >
                <Folder className="size-4 shrink-0" />
                <span className="truncate">{n}</span>
              </button>
            ))}
            {files.map((n) => (
              <button
                type="button"
                key={n}
                disabled={t.files.includes(path(n))}
                className="flex w-full items-center gap-2 rounded p-1.5 text-left hover:bg-muted disabled:opacity-40"
                onClick={() =>
                  patch({
                    files:
                      t.kind === "note" ? [...t.files, path(n)] : [path(n)],
                  })
                }
              >
                <Plus className="size-4 shrink-0" />
                <span className="truncate">{n}</span>
              </button>
            ))}
            {!files.length && !list.dirs.length && (
              <p className="p-2 text-muted-foreground">
                当前目录没有匹配的文件
              </p>
            )}
          </>
        )}
      </div>
      {t.files.map((f, i) => (
        <div className="flex min-w-0 items-center gap-2 text-xs" key={f}>
          <span className="text-muted-foreground">{i + 1}</span>
          <span className="min-w-0 flex-1 break-all">{f}</span>
          {i > 0 && (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="上移"
              onClick={() => {
                const files = t.files.slice()
                files.splice(i, 1)
                files.splice(i - 1, 0, f)
                patch({ files })
              }}
            >
              <ChevronUp />
            </Button>
          )}
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="移除"
            onClick={() => patch({ files: t.files.filter((x) => x !== f) })}
          >
            <X />
          </Button>
        </div>
      ))}
      {t.kind !== "note" && (
        <Input
          aria-label="封面"
          placeholder="可选封面，相对素材目录的路径"
          value={t.cover}
          onChange={(e) => patch({ cover: e.target.value })}
        />
      )}
    </div>
  )
}

export function AccountTools({
  queue,
  platform,
  alias,
  reload,
}: {
  queue: Queue
  platform: string
  alias: string
  reload: () => void
}) {
  const [pending, setPending] = useState(false)
  const key = queue.installed ? platform + "/" + alias.toLowerCase() : "install"
  const busy = pending || queue.busy[key]
  async function action(action: string) {
    const affected = queue.affected?.[key]
    if (
      action === "login" &&
      affected?.length &&
      !window.confirm(
        "若切换身份或无法核实为原账号，以下待发布计划需要重新确认。继续登录？\n" +
          affected.join("\n")
      )
    )
      return
    setPending(true)
    try {
      await post(action === "install" ? "/install" : "/identities", {
        platform,
        alias,
        action,
      })
      reload()
    } catch (e) {
      notifyToast((e as Error).message, { tone: "error" })
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {queue.installed ? (
        <>
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !alias}
            onClick={() => action("login")}
          >
            扫码登录
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !alias}
            onClick={() => action("check")}
          >
            检查账号
          </Button>
        </>
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => action("install")}
        >
          安装 SAU 与 Chromium
        </Button>
      )}
      <span className="break-all text-muted-foreground">
        {busy
          ? queue.installed
            ? "处理中，请留意浏览器窗口"
            : "安装中…"
          : queue.messages[key] || (!queue.installed ? "需要 Git 和 uv" : "")}
      </span>
    </div>
  )
}

const draftKey = "social.publishing.draft.v1"
function cacheKey(d: Draft) {
  return [draftKey, d.workId, d.workRevision, d.requestId].join(".")
}
function clearDraft(d: Draft) {
  try {
    localStorage.removeItem(cacheKey(d))
  } catch {}
}
function recoveries(work?: Work) {
  const out: Draft[] = []
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(draftKey + ".")) continue
      try {
        const d = JSON.parse(localStorage.getItem(key) || "null") as Draft
        if (
          !d ||
          cacheKey(d) !== key ||
          typeof d.name !== "string" ||
          !Array.isArray(d.targets) ||
          !d.targets.length ||
          !d.targets.every(
            (t) =>
              t &&
              Object.hasOwn(PLATFORM_LABEL, t.platform) &&
              typeof t.alias === "string" &&
              typeof t.title === "string" &&
              typeof t.body === "string" &&
              typeof t.tags === "string" &&
              Array.isArray(t.files)
          )
        )
          continue
        if (!work || d.workId === work.id) out.push(d)
      } catch {}
    }
  } catch {}
  return out
}
type Draft = {
  name: string
  targets: Target[]
  requestId: string
  workId: string
  workRevision: number
}
function initial(root: string, queue: Queue, work?: Work): Draft {
  if (work)
    return {
      name: work.name,
      workId: work.id,
      workRevision: work.revision,
      requestId: crypto.randomUUID(),
      targets: work.targets.map((t) => ({
        ...t,
        publishAt: t.immediate ? "" : localTime(new Date(t.publishAt)),
      })),
    }
  return {
    name: "",
    targets: [fresh(root, queue)],
    requestId: crypto.randomUUID(),
    workId: crypto.randomUUID(),
    workRevision: 0,
  }
}
export function PublicationEditor({
  previous,
  work,
  roots,
  queue,
  onRoots,
  onClose,
  reload,
}: {
  work?: Work
  previous: Target[]
  roots: Root[]
  queue: Queue
  onRoots: () => void
  onClose: () => void
  reload: () => void
}) {
  const [draft, setDraft] = useState(() =>
    initial(roots[0]?.id || "", queue, work)
  )
  const [copies, setCopies] = useState<Draft[]>(() => recoveries(work))
  const [confirmedIdentity, setConfirmedIdentity] = useState(false)
  const persisted = useRef(work ? draft.requestId : "")
  const ownKey = useRef("")
  const [index, select] = useState(0)
  const [review, setReview] = useState<{
    targets: Target[]
    digest: string
    previous: number
    unverified: string[]
  }>()
  const [confirmRepeat, confirm] = useState(false)
  const [included, setIncluded] = useState<Record<string, boolean>>({})
  const keyOf = (v: Target) => v.platform + "/" + v.alias.toLowerCase()
  const sent = (v: Target) => previous.some((old) => keyOf(old) === keyOf(v))
  const enabled = (v: Target) => included[keyOf(v)] ?? !sent(v)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const { targets, name } = draft
  const t = targets[index]
  const accounts = queue.identities.filter((a) => a.platform === t.platform)
  const bound = accounts.find((a) => a.alias === t.alias)
  const [typingAlias, setTypingAlias] = useState(false)
  const incoming = useIncoming()
  const [received, setReceived] = useState("")
  const ticket = useRef<AbortController | null>(null)
  // Each edit changes requestId. Changing account, switching target or closing invalidates the pending import.
  useLayoutEffect(
    () => () => ticket.current?.abort(),
    [draft.workId, draft.requestId, index, t, incoming]
  )
  async function importMedia(compose: boolean) {
    if (busy) return
    if (
      compose &&
      (copies.length ||
        ownKey.current ||
        name ||
        t.title ||
        t.body ||
        t.files.length ||
        t.tags ||
        t.cover) &&
      !window.confirm("将创作内容导入当前目标？已有本地草稿将保留为副本。")
    )
      return
    const controller = new AbortController()
    ticket.current?.abort()
    ticket.current = controller
    const { signal } = controller
    setBusy(true)
    setError("")
    try {
      const transfer = compose ? await receive("social", signal) : undefined
      const video = !compose && t.kind === "video"
      const items = await localRequest<{ path?: string }[]>(
        "resources",
        transfer
          ? {
              op: "artwork",
              resources: transfer.resources,
              projectId: transfer.projectId,
            }
          : { op: "pick", target: "social", kind: video ? "video" : "image" },
        signal
      )
      signal.throwIfAborted()
      if (!transfer && !items.length) return
      const clean = (p: string) => p.replaceAll("\\", "/").replace(/\/+$/, "")
      const paths = items.map((item) => {
        if (!item.path) throw new Error("素材不可用，请检查原件。")
        const path = clean(item.path)
        if (!(video ? /\.(mp4|mov|m4v)$/i : /\.(png|jpe?g|webp)$/i).test(path))
          throw new Error("当前发布类型不支持该文件：" + path)
        return path
      })
      const matches = roots.filter(
        (root) =>
          root.state === "online" &&
          paths.every((path) => {
            const base = clean(root.path) + "/"
            return /^[A-Za-z]:/.test(base)
              ? path.toLowerCase().startsWith(base.toLowerCase())
              : path.startsWith(base)
          })
      )
      const preserve = !compose && !!(t.files.length || t.cover)
      const root =
        matches.find((r) => r.id === t.rootId) ??
        (!preserve
          ? matches.sort((a, b) => b.path.length - a.path.length)[0]
          : undefined)
      if (paths.length && !root)
        throw new Error(
          "素材须位于同一个已登记的在线目录。请在管理目录中添加作品目录或先导入副本，再重试。"
        )
      const files = paths.map((path) =>
        path.slice(clean(root!.path).length + 1)
      )
      if (files.some((file) => !file || file.split("/").includes("..")))
        throw new Error("素材路径无效。")
      if (video && t.files.length && !window.confirm("替换当前视频？")) return
      const patchTarget = transfer
        ? {
            title: transfer.payload.title,
            body: transfer.payload.body,
            tags: transfer.payload.tags.join(","),
            kind: "note",
            cover: "",
          }
        : {}
      const target = {
        ...t,
        ...patchTarget,
        rootId: paths.length ? root!.id : t.rootId,
        files:
          video || compose
            ? files
            : Array.from(new Set([...t.files, ...files])),
      }
      const next = {
        ...draft,
        requestId: crypto.randomUUID(),
        name: transfer?.payload.title || name,
        targets: targets.map((v, i) => (i === index ? target : v)),
      }
      signal.throwIfAborted()
      const key = cacheKey(next)
      try {
        localStorage.setItem(key, JSON.stringify(next))
      } catch {
        throw new Error("无法保存接收的草稿，请检查浏览器存储空间后重试。")
      }
      if (ownKey.current && !compose) localStorage.removeItem(ownKey.current)
      ownKey.current = key
      setDraft(next)
      setReview(undefined)
      if (transfer) {
        setReceived(transfer.id)
        try {
          await confirmTransfer(transfer)
        } catch {
          setError("草稿已保存，但确认回执失败。请勿重复导入。")
        }
      }
    } catch (e) {
      if (!signal.aborted) setError(e instanceof Error ? e.message : "导入失败")
      else if (e instanceof Error && e.name !== "AbortError")
        notifyToast("请核对草稿及交付确认状态")
    } finally {
      if (ticket.current === controller) setBusy(false)
    }
  }
  function edit(next: Partial<Draft>) {
    const value = { ...draft, ...next, requestId: crypto.randomUUID() }
    setDraft(value)
    setReview(undefined)
    setError("")
    try {
      const key = cacheKey(value)
      localStorage.setItem(key, JSON.stringify(value))
      if (ownKey.current && ownKey.current !== key)
        localStorage.removeItem(ownKey.current)
      ownKey.current = key
    } catch {
      setError("无法在此浏览器保存草稿")
    }
  }
  function patch(next: Partial<Target>) {
    edit({
      targets: targets.map((old, i) =>
        i === index ? { ...old, ...next } : old
      ),
    })
  }
  async function saveWork() {
    if (persisted.current === draft.requestId) return draft
    const payload = {
      id: draft.workId,
      revision: draft.workRevision,
      name,
      targets: targets.map((v) => ({
        ...v,
        immediate: !v.publishAt,
        publishAt: v.publishAt
          ? new Date(v.publishAt).toISOString()
          : "0001-01-01T00:00:00Z",
      })),
    }
    const saved = await post<Work>("/works", payload)
    const next = { ...draft, workRevision: saved.revision }
    persisted.current = next.requestId
    setDraft(next)
    clearDraft(draft)
    setCopies(recoveries(work))
    ownKey.current = ""
    reload()
    return next
  }
  async function submit(saveOnly = false) {
    setBusy(true)
    setError("")
    try {
      if (review) {
        await post("/plans", {
          ...draft,
          targets: review.targets,
          preflightDigest: review.digest,
          confirmRepeat,
          confirmIdentity: confirmedIdentity,
        })
        clearDraft(draft)
        reload()
        onClose()
        notifyToast("已加入发布计划")
      } else {
        if (saveOnly) {
          await saveWork()
          onClose()
          notifyToast("已保存到作品库")
          return
        }
        const now = new Date()
        const normalized = targets.filter(enabled).map((v) => ({
          ...v,
          immediate: !v.publishAt,
          publishAt: (v.publishAt ? new Date(v.publishAt) : now).toISOString(),
        }))
        if (!normalized.length)
          throw new Error(
            "请选择本次要投递的目标，已有投递的账号默认不重复发送"
          )
        if (normalized.some((v) => v.mode === "native" && v.immediate))
          throw new Error("平台定时需要明确的发布时间")
        const saved = await saveWork()
        const checked = await post<{
          digest: string
          targets: Target[]
          previous: number
          unverified: string[]
        }>("/preflight", {
          ...saved,
          targets: normalized,
        })
        setConfirmedIdentity(false)
        confirm(false)
        setReview(checked)
      }
    } catch (e) {
      setError((e as Error).message)
      if (review) reload()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="flex max-h-[90dvh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {review ? "确认发布计划" : work ? "编辑作品" : "新建作品"}
          </DialogTitle>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto p-1">
          {!review && copies.length > 0 && (
            <details className="mb-2 text-xs">
              <summary>恢复草稿（{copies.length}）</summary>
              {copies.map((d) => (
                <div
                  className="flex flex-wrap items-center gap-2 py-1"
                  key={cacheKey(d)}
                >
                  <span className="flex-1 break-all">
                    {d.name || d.targets[0].title || "未命名"} ·{" "}
                    {d.targets[0].alias} ·{" "}
                    {d.workRevision ? "版本 " + d.workRevision : "新建"}
                  </span>
                  <Button
                    size="xs"
                    disabled={busy}
                    onClick={() => {
                      const same =
                        !!work &&
                        work.revision === d.workRevision &&
                        work.id === d.workId
                      const restored =
                        same || !d.workRevision
                          ? d
                          : {
                              ...d,
                              workId: crypto.randomUUID(),
                              workRevision: 0,
                              requestId: crypto.randomUUID(),
                            }
                      persisted.current = ""
                      ownKey.current = ""
                      select(0)
                      setDraft(restored)
                      setIncluded({})
                      setReview(undefined)
                      setError("")
                      setCopies(recoveries(work))
                    }}
                  >
                    {d.workRevision && work?.revision !== d.workRevision
                      ? "恢复为副本"
                      : "恢复"}
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm("删除此草稿？")) {
                        clearDraft(d)
                        setCopies(recoveries(work))
                      }
                    }}
                  >
                    删除
                  </Button>
                </div>
              ))}
            </details>
          )}
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            {review ? (
              <>
                <h3 className="font-medium break-all">{name}</h3>
                {review.unverified.length > 0 && (
                  <label className="flex gap-2 text-sm break-all text-destructive">
                    <Checkbox
                      checked={confirmedIdentity}
                      onCheckedChange={(v) => setConfirmedIdentity(v === true)}
                    />
                    无法自动核实 UID。我已在平台核对{" "}
                    {review.unverified.join("、")}{" "}
                    的登录身份，允许使用本次核对的登录状态投递。
                  </label>
                )}
                {review.previous > 0 && (
                  <label className="flex items-center gap-2 text-sm text-destructive">
                    <Checkbox
                      checked={confirmRepeat}
                      onCheckedChange={(v) => confirm(v === true)}
                    />
                    所选账号已有 {review.previous}{" "}
                    条投递。我已核对，确认再次投递。
                  </label>
                )}
                {review.targets.map((v) => (
                  <div
                    key={v.platform + v.alias}
                    className="space-y-1 rounded-lg border p-3 text-sm"
                  >
                    {(() => {
                      const a = queue.identities.find(
                        (a) =>
                          keyOf(v) === a.platform + "/" + a.alias.toLowerCase()
                      )
                      return (
                        <div className="flex items-center gap-2 text-xs break-all">
                          {a?.avatar && (
                            <span
                              className="size-7 rounded-full bg-cover"
                              style={{
                                backgroundImage:
                                  "url(data:image/jpeg;base64," +
                                  a.avatar +
                                  ")",
                              }}
                            />
                          )}
                          {a?.uid ? "UID " + a.uid : "未取得 UID"} ·{" "}
                          {a?.state === "ready"
                            ? "已核验"
                            : v.mode === "manual"
                              ? "人工提醒"
                              : "需核对身份"}
                        </div>
                      )
                    })()}
                    <strong
                      className={
                        v.intent === "broadcast"
                          ? "break-all text-destructive"
                          : "break-all"
                      }
                    >
                      {PLATFORM_LABEL[v.platform]} ·{" "}
                      {
                        queue.identities.find(
                          (a) =>
                            a.platform === v.platform && a.alias === v.alias
                        )?.nickname
                      }{" "}
                      ({v.alias}) ·{" "}
                      {v.mode === "manual"
                        ? "人工提醒"
                        : v.intent === "broadcast"
                          ? "发表并群发"
                          : v.intent === "prepare"
                            ? "仅填写检查"
                            : v.mode === "native"
                              ? "立即提交平台定时"
                              : v.immediate
                                ? "立即发布"
                                : "到点执行发布"}
                    </strong>
                    <p className="break-all">
                      {v.title} ·{" "}
                      {v.immediate
                        ? "确认后立即执行"
                        : new Date(v.publishAt).toLocaleString()}{" "}
                      · {v.files.length} 个文件
                    </p>
                    <p className="break-all whitespace-pre-wrap text-muted-foreground">
                      {[v.body, v.tags, v.author, v.digest, ...v.files, v.cover]
                        .filter(Boolean)
                        .join("\n")}
                    </p>
                  </div>
                ))}
                <p className="text-xs text-muted-foreground">
                  请确认账号和发布权限。平台定时会立即提交。本机离线恢复后，迟到
                  10 分钟内自动补发，超过后需手动确认。
                </p>
              </>
            ) : (
              <>
                <Input
                  placeholder="作品名称，用于归组"
                  aria-label="作品名称"
                  value={name}
                  onChange={(e) => edit({ name: e.target.value })}
                />
                <div className="flex flex-wrap gap-1">
                  {targets.map((v, i) => (
                    <Button
                      key={i}
                      variant={i === index ? "secondary" : "ghost"}
                      size="sm"
                      onClick={() => select(i)}
                    >
                      {PLATFORM_LABEL[v.platform]} · {v.alias}
                      {!enabled(v) ? "（跳过）" : ""}
                    </Button>
                  ))}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const platform =
                        ["douyin", "xhs", "wechat"].find(
                          (p) => !targets.some((v) => v.platform === p)
                        ) || "douyin"
                      edit({
                        targets: [
                          ...targets,
                          {
                            ...fresh(t.rootId, queue, platform),
                            title: t.title,
                            ...(platform !== "wechat" && t.platform !== "wechat"
                              ? {
                                  body: t.body,
                                  kind: t.kind,
                                  files: [...t.files],
                                  cover: t.cover,
                                  tags: t.tags,
                                }
                              : {}),
                          },
                        ],
                      })
                      select(targets.length)
                    }}
                  >
                    <Plus />
                    目标
                  </Button>
                  {targets.length > 1 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        edit({ targets: targets.filter((_, i) => i !== index) })
                        select(0)
                      }}
                    >
                      移除当前目标
                    </Button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <select
                    className={selectClass}
                    aria-label="平台"
                    value={t.platform}
                    onChange={(e) =>
                      patch({
                        ...fresh(t.rootId, queue, e.target.value),
                        title: t.title,
                        publishAt: t.publishAt,
                      })
                    }
                  >
                    {["douyin", "xhs", "wechat"].map((p) => (
                      <option key={p} value={p}>
                        {PLATFORM_LABEL[p]}
                      </option>
                    ))}
                  </select>
                  <div className="grid min-w-0 gap-2">
                    {!!accounts.length && (
                      <select
                        aria-label="发布账号"
                        className={selectClass}
                        value={bound?.alias || ""}
                        onChange={(e) => patch({ alias: e.target.value })}
                      >
                        {accounts.map((a) => (
                          <option key={a.alias} value={a.alias}>
                            {a.nickname
                              ? a.nickname + " (" + a.alias + ")"
                              : a.alias}
                            {a.preferred ? " · 默认" : ""}
                            {a.state !== "ready" ? " · 待检查" : ""}
                          </option>
                        ))}
                        <option value="">其他账号</option>
                      </select>
                    )}
                    {(!bound || typingAlias) && (
                      <Input
                        aria-label="账号别名"
                        placeholder="新账号别名"
                        value={t.alias}
                        onFocus={() => setTypingAlias(true)}
                        onBlur={() => setTypingAlias(false)}
                        onChange={(e) =>
                          patch({ alias: e.target.value.trim() })
                        }
                      />
                    )}
                  </div>
                  {t.platform === "wechat" ? (
                    <select
                      className={selectClass}
                      aria-label="发表方式"
                      value={t.intent}
                      onChange={(e) => patch({ intent: e.target.value })}
                    >
                      <option value="prepare">仅填写检查</option>
                      <option value="publish">发表，不群发</option>
                      <option value="broadcast">发表并群发</option>
                    </select>
                  ) : (
                    <select
                      className={selectClass}
                      aria-label="作品类型"
                      value={t.kind}
                      onChange={(e) =>
                        patch({ kind: e.target.value, files: [], cover: "" })
                      }
                    >
                      <option value="note">图文</option>
                      <option value="video">视频</option>
                    </select>
                  )}
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={enabled(t)}
                    onCheckedChange={(v) =>
                      setIncluded((old) => ({ ...old, [keyOf(t)]: v === true }))
                    }
                  />
                  本次投递到此账号{sent(t) ? "（已有投递记录）" : ""}
                </label>
                <AccountTools
                  queue={queue}
                  platform={t.platform}
                  alias={t.alias}
                  reload={reload}
                />
                <Input
                  placeholder="平台标题"
                  aria-label="标题"
                  value={t.title}
                  onChange={(e) => patch({ title: e.target.value })}
                />
                {t.platform === "wechat" ? (
                  <div className="grid grid-cols-2 gap-2">
                    <Input
                      placeholder="作者"
                      value={t.author}
                      onChange={(e) => patch({ author: e.target.value })}
                    />
                    <Input
                      placeholder="摘要"
                      value={t.digest}
                      onChange={(e) => patch({ digest: e.target.value })}
                    />
                  </div>
                ) : (
                  <>
                    <Textarea
                      placeholder="正文"
                      className="max-h-40"
                      value={t.body}
                      onChange={(e) => patch({ body: e.target.value })}
                    />
                    <Input
                      placeholder="话题，用英文逗号分隔"
                      value={t.tags}
                      onChange={(e) => patch({ tags: e.target.value })}
                    />
                  </>
                )}
                <div className="flex items-center gap-2">
                  <select
                    className={selectClass}
                    aria-label="素材目录"
                    value={t.rootId}
                    onChange={(e) =>
                      patch({ rootId: e.target.value, files: [], cover: "" })
                    }
                  >
                    <option value="">选择素材目录</option>
                    {roots.map((r) => (
                      <option value={r.id} key={r.id}>
                        {r.path}
                      </option>
                    ))}
                  </select>
                  <Button variant="outline" onClick={onRoots}>
                    管理目录
                  </Button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {incoming &&
                    received !== incoming &&
                    !work &&
                    t.kind === "note" && (
                      <Button
                        type="button"
                        disabled={busy}
                        onClick={() => void importMedia(true)}
                      >
                        导入创作草稿
                      </Button>
                    )}
                  {t.kind !== "article" && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void importMedia(false)}
                    >
                      从媒体库选择
                    </Button>
                  )}
                </div>
                <Files
                  key={index + t.rootId + t.kind}
                  target={t}
                  patch={patch}
                />
                <div className="grid gap-2 sm:grid-cols-2">
                  <select
                    className={selectClass}
                    value={t.mode}
                    aria-label="排期方式"
                    onChange={(e) => patch({ mode: e.target.value })}
                  >
                    <option value="auto">自动选择 · 预检时确认</option>
                    <option value="manual">人工发布提醒</option>
                    <option value="local">本机执行</option>
                    {(t.platform === "douyin" || t.platform === "xhs") && (
                      <option value="native">
                        提交{PLATFORM_LABEL[t.platform]}定时
                      </option>
                    )}
                  </select>
                  <Input
                    type="datetime-local"
                    aria-label="发布时间"
                    value={t.publishAt}
                    onChange={(e) => patch({ publishAt: e.target.value })}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  时间留空立即执行。小红书和抖音平台定时须提前超过 2
                  小时，自动模式另留 2
                  分钟预检，临近时由本机定时。预检前自动保存作品，取消计划不会撤销保存。已有计划保持不变。
                </p>
              </>
            )}
          </fieldset>
        </div>
        {error && (
          <p
            role="alert"
            className="max-h-24 overflow-auto text-xs break-all text-destructive"
          >
            {error}
          </p>
        )}
        <div className="flex shrink-0 flex-wrap justify-end gap-2">
          {!review && (
            <Button
              className="mr-auto"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                if (!window.confirm("清空当前未提交的成稿和所有目标？")) return
                select(0)
                edit({ name: "", targets: [fresh(roots[0]?.id || "", queue)] })
              }}
            >
              清空草稿
            </Button>
          )}
          <Button
            disabled={busy}
            variant="outline"
            onClick={() => (review ? setReview(undefined) : onClose())}
          >
            {review ? "返回编辑" : "关闭"}
          </Button>
          {!review && (
            <Button
              disabled={busy}
              variant="outline"
              onClick={() => submit(true)}
            >
              保存作品
            </Button>
          )}
          <Button
            disabled={
              busy ||
              !!(review && review.unverified.length && !confirmedIdentity) ||
              !!(review && review.previous > 0 && !confirmRepeat)
            }
            onClick={() => submit()}
          >
            {busy ? "处理中…" : review ? "确认加入计划" : "保存作品并预检"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
