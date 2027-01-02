export type PlatformCaps = {
  platform: string
  displayName: string
  auth: boolean
  resolveSource: boolean
  listFeed: boolean
  downloadAsset: boolean
  publishDraft: boolean
  riskFrozen: boolean
  statusNote?: string
}

export type Overview = {
  version: string
  protocolVersion: number
  galleryDlPath?: string
  galleryDlAvailable: boolean
  mediaExePath?: string
  mediaExeAvailable: boolean
  accountsCount: number
  activeSubsCount: number
  postsCount: number
  blockedCount: number
  runningJobsCount: number
  platforms: PlatformCaps[]
}

export type Account = {
  id: string
  platform: string
  loginUid: string
  displayName: string
  generation: number
  hasCredential: boolean
  state: string
  lastVerifiedAt?: string
  blockedUntil?: string
  lastError?: string
}

export type Root = {
  indexReady?: boolean
  id: string
  path: string
  name: string
  state: string
}

export function rootStatus(root: Root) {
  if (root.state === "online")
    return root.indexReady === false ? "可用，待索引" : "可用"
  if (root.state === "timeout") return "查询超时"
  return root.state === "offline" ? "离线" : "状态未知"
}

export type Subscription = {
  id: string
  sourceId: string
  source?: {
    id: string
    platform: string
    remoteUid: string
    profileUrl: string
    name: string
    avatarUrl?: string
  }
  accountId: string
  accountName?: string
  rootId?: string
  rootPath?: string
  mode: string
  state: string
  revision: number
  intervalMinutes: number
  historyScope: string
  recentDays?: number
  includeImages: boolean
  includeVideos: boolean
  coveredAt?: string
  lastAttemptAt?: string
  lastSuccessAt?: string
  nextRunAt?: string
  coverageGap?: string
}

export type Asset = {
  id: string
  duration?: number
  assetKey: string
  order: number
  kind: string
  filename?: string
  localRelPath?: string
  actualBytes?: number
  sha256?: string
  pairId?: string
  role?: string
  state: string
  error?: string
}

export type Post = {
  savedAt?: string
  archiveIssue?: "manifest" | "index" | "unknown" | ""
  activeJobId?: string
  id: string
  platform: string
  remotePostId: string
  sourceId: string
  authorUid: string
  authorName?: string
  title?: string
  text?: string
  publishedAt?: string
  url?: string
  pinned?: boolean
  rootId?: string
  archiveRelDir?: string
  manifestState?: string
  manifestRevision?: number
  assetsTotal: number
  assetsCompleted: number
  assetsFailed: number
  assetsRestricted?: number
  assets?: Asset[]
}

export function archiveLabel(post: Post, roots: Root[]) {
  const root = roots.find((r) => r.id === post.rootId)
  if (post.rootId && (!root || root.state !== "online"))
    return root?.state === "offline" ? "原目录离线" : "保存位置待核对"
  if (post.assetsFailed) return "失败 " + post.assetsFailed
  if (post.archiveIssue === "index") return "待索引"
  if (post.archiveIssue === "manifest") return "清单待修复"
  if (post.archiveIssue === "unknown") return "归档待核对"
  return ""
}

export function canDownloadAsset(a: Asset) {
  return !["done", "supporter_only", "downloading"].includes(a.state)
}

export function canDownloadPost(post: Post) {
  if (post.activeJobId) return false
  return (
    post.assets?.some(canDownloadAsset) ??
    post.assetsTotal > post.assetsCompleted + (post.assetsRestricted ?? 0)
  )
}

export type Job = {
  batchId?: string
  postCount?: number
  progress?: {
    discovery?: boolean
    recordOnly?: boolean
    enqueued?: number
    selected?: number
    visibleEnd?: boolean
    downloaded: number
    restricted: number
    failed: number
    pending: number
    scanned: number
    skipped: number
  }
  id: string
  kind: string
  dueAt?: string
  businessKey?: string
  accountId?: string
  subscriptionId?: string
  postId?: string
  state: string
  attempt: number
  summary?: string
  errorCode?: string
  errorMessage?: string
  updatedAt: string
}

export type ViewId =
  | "archive"
  | "favorites"
  | "publishing"
  | "posts"
  | "subscriptions"
  | "jobs"
  | "accounts"

export const STATE_LABEL: Record<string, string> = {
  ready: "已就绪",
  unverified: "待核验",
  auth_required: "需重登",
  unknown: "未知",
  rate_limited: "限流冷却",
  risk_paused: "风险暂停",
  disabled: "已禁用",
  disconnected: "已断开",
  active: "跟踪中",
  paused: "已暂停",
  unsubscribed: "已退订",
  queued: "排队中",
  waiting: "等待续传",
  running: "执行中",
  succeeded: "已完成",
  partial: "部分完成",
  failed: "失败",
  blocked: "受阻",
  cancelled: "已取消",
  available: "未下载",
  pending: "待下载",
  downloading: "下载中",
  done: "已下载",
  supporter_only: "充电专属",
  skipped: "已跳过",
}

export const PLATFORM_LABEL: Record<string, string> = {
  weibo: "微博",
  douyin: "抖音",
  bilibili: "B 站",
  x: "X",
  wechat: "公众号",
  xhs: "小红书",
}

export const JOB_KIND_LABEL: Record<string, string> = {
  sync_favorites: "同步收藏",
  download_auto: "自动保存",
  download_favorites: "下载收藏",
  browse: "浏览历史",
  download_selection: "手动下载",
  sync_incremental: "检查更新",
  sync_backfill: "补采历史",
  download_post: "附件补全",
  check_account: "身份核验",
  commit_manifest: "清单提交",
}

export const INTERVAL_OPTIONS = [
  { value: 30, label: "每 30 分钟" },
  { value: 60, label: "每小时" },
  { value: 360, label: "每 6 小时" },
  { value: 1440, label: "每天" },
  { value: 10080, label: "每周" },
]

export function formatBytes(n?: number): string {
  if (!n || n <= 0) return "-"
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

export function formatTime(raw?: string): string {
  if (!raw) return "-"
  const d = new Date(
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)
      ? raw.replace(" ", "T") + "Z"
      : raw
  )
  if (Number.isNaN(d.getTime())) return raw
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
}

export function formatInterval(minutes?: number): string {
  const hit = INTERVAL_OPTIONS.find((o) => o.value === minutes)
  if (hit) return hit.label
  if (!minutes || minutes <= 0) return "每天"
  if (minutes % 60 === 0) return `每 ${minutes / 60} 小时`
  return `每 ${minutes} 分钟`
}

export function accountNeedsAttention(state?: string): boolean {
  return state === "auth_required" || state === "risk_paused"
}

let waking: Promise<boolean> | undefined

function wakeEngine() {
  waking ??= fetch("/api/plugins/social/status", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  })
    .then((response) => response.ok)
    .catch(() => false)
    .finally(() => {
      waking = undefined
    })
  return waking
}

const unresolved = new Map<string, string>()
export async function api<T>(
  path: string,
  init?: RequestInit,
  wake = true
): Promise<T> {
  const method = (init?.method || "GET").toUpperCase()
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(init?.headers as Record<string, string> | undefined),
  }
  const read =
    method === "GET" ||
    method === "HEAD" ||
    path === "/v1/publishing/changes" ||
    path.endsWith("/download/preview")
  const stable =
    !read &&
    (/^\/v1\/(subscriptions|roots|accounts|accounts\/opencli|posts\/download)$/.test(
      path
    ) ||
      path.endsWith("/sync") ||
      path.endsWith("/backfill") ||
      path.endsWith("/favorites/download"))
  let key = ""
  if (stable) {
    const bytes = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify([method, path, init?.body]))
    )
    key =
      "social.pending." +
      Array.from(new Uint8Array(bytes), (v) =>
        v.toString(16).padStart(2, "0")
      ).join("")
    let id = unresolved.get(key)
    try {
      id ??= sessionStorage.getItem(key) ?? undefined
    } catch {}
    id ??= crypto.randomUUID()
    unresolved.set(key, id)
    try {
      sessionStorage.setItem(key, id)
    } catch {}
    headers["X-Request-Id"] = id
  }
  if (method !== "GET" && method !== "HEAD" && !headers["X-Request-Id"]) {
    headers["X-Request-Id"] =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `req_${Date.now()}_${Math.random().toString(36).slice(2)}`
  }
  // A workbench switch can return 503 or close the connection mid-read.
  // Never replay a mutation after an ambiguous transport failure.
  async function request() {
    const res = await fetch(`/api/social${path}`, {
      ...init,
      headers,
      cache: "no-store",
    })
    return { res, text: await res.text() }
  }
  async function send() {
    if (method === "GET") {
      for (const delay of [750, 1750]) {
        try {
          const result = await request()
          if (result.res.status !== 503) return result
        } catch (e) {
          if (init?.signal?.aborted || !(e instanceof TypeError)) throw e
        }
        await new Promise((resolve) => setTimeout(resolve, delay))
        init?.signal?.throwIfAborted()
      }
    }
    try {
      return await request()
    } catch (e) {
      if (init?.signal?.aborted || !(e instanceof TypeError)) throw e
      throw new Error(
        read ? "暂时无法连接，请稍后重试" : "连接中断，请先刷新确认操作结果"
      )
    }
  }
  const { res, text } = await send()
  let data: Record<string, unknown> = {}
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>
    } catch {
      if (res.ok) {
        throw new Error("服务端返回了无效 JSON 响应")
      }
    }
  }
  const errObj = data?.error as
    { code?: string; message?: string; managed?: boolean } | undefined
  // Retry only a missing endpoint. An unreachable engine may have received the write.
  if (key && (res.ok || res.status < 500)) {
    unresolved.delete(key)
    try {
      sessionStorage.removeItem(key)
    } catch {}
  }
  if (
    wake &&
    res.status === 503 &&
    (errObj?.code === "engine_offline" ||
      (read && errObj?.code === "engine_unreachable")) &&
    errObj.managed &&
    (await wakeEngine())
  )
    return api<T>(path, { ...init, headers }, false)
  if (!res.ok) {
    if (res.status === 503 && !errObj?.message)
      throw new Error("服务暂不可用，请稍后重试")
    throw new Error(errObj?.message || `请求失败 (${res.status})`)
  }
  return data as T
}
