import { randomUUID } from "node:crypto"
import { businessTools, workbenchCommand } from "@moon/plugin-app-kit/business-tools.mjs"
import { formatToolResult, schema } from "@moon/plugin-app-kit/tools.mjs"

const { object, array } = schema
const text = { type: "string" }
const flag = { type: "boolean" }
const num = { type: "integer", minimum: 0 }
const key = { ...text, pattern: "^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,255}$" }
const alias = { ...text, pattern: "^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,47}$" }
const choice = (...values) => ({ ...text, enum: values })
const selected = array(
  object({ postId: key, assetIds: array(key, { minItems: 1 }), proof: text }, ["postId"]),
  {
    minItems: 1,
    maxItems: 200,
  }
)
const limits = {
  posts: num,
  assets: num,
  daily: num,
  favoritePages: num,
  minutes: num,
  seconds: num,
}
const targets = array(
  object(
    {
      platform: choice("douyin", "xhs", "wechat"),
      alias,
      mode: choice("auto", "manual", "local", "native"),
      kind: choice("note", "video", "article"),
      intent: choice("publish", "prepare", "broadcast"),
      title: text,
      body: text,
      tags: text,
      rootId: text,
      files: array(text),
      cover: text,
      author: text,
      digest: text,
      publishAt: { ...text, description: "带时区的 RFC3339 时间，即使立即投递也需提供" },
      immediate: flag,
    },
    ["platform"]
  ),
  { minItems: 1, maxItems: 12 }
)
const plan = { requestId: alias, name: text, workId: text, workRevision: num, targets }
const planKeys = ["requestId", "name", "targets"]
const revision = { type: "integer", minimum: 1 }
const pub = "publishing/"

function route(method, path, description, fields = {}, required = [], queryKeys = []) {
  const keys = [...path.matchAll(/:(\w+)/g)].map((m) => m[1])
  const properties = Object.fromEntries(keys.map((name) => [name, key]))
  const writing = method !== "GET"
  const input = object(
    {
      ...properties,
      ...fields,
      ...(writing && { requestId: fields.requestId ?? alias }),
    },
    [...keys, ...required]
  )
  return workbenchCommand(description, input, (args) => {
    const body = { ...args }
    const endpoint = path.replace(/:(\w+)/g, (_, name) => {
      delete body[name]
      return encodeURIComponent(args[name])
    })
    const query = {}
    for (const name of queryKeys) {
      query[name] = body[name]
      delete body[name]
    }
    if (!fields.requestId) delete body.requestId
    return {
      method,
      path: "/api/social/v1/" + endpoint,
      query: writing ? query : body,
      body,
      binary: path.includes("/thumbnail/"),
      headers: writing ? { "x-request-id": args.requestId ?? randomUUID() } : {},
      project: (data) =>
        JSON.parse(
          JSON.stringify(data, (name, value) =>
            /^(session|loginDigest|cookieText|cookie|token|authorization|password|secret)$/i.test(
              name
            )
              ? undefined
              : value
          )
        ),
    }
  })
}
const get = (...args) => route("GET", ...args)
const post = (...args) => route("POST", ...args)

export const business = businessTools({
  id: "social",
  label: "Social",
  guide: {
    read: "先 overview 和 list_accounts，再查订阅、作品或任务。路径参数 id 取自对应列表。",
    run: "写入前核对账号和目标，同一请求复用 requestId，结果不明先查询。发布需 preflight，核对投递目标和重复风险后再提交。",
  },
  groups: {
    read: [
      "read",
      "账号、订阅、帖子、收藏与任务查询",
      {
        status: {
          description: "按需启动 Social 引擎和工作台，查询两项服务是否运行。",
          input: object(),
          async execute(service) {
            return formatToolResult(await service.probeStatus())
          },
        },
        overview: get("overview", "平台能力和服务概览。"),
        list_accounts: get("accounts", "列出账号及状态。", { platform: text }),
        limits: get("accounts/:id/limits", "读取账号传输限额及用量。"),
        list_roots: get("roots", "列出归档根目录。"),
        list_subscriptions: get("subscriptions", "列出订阅、来源、版本。"),
        list_posts: get(
          "posts",
          "筛选作品，before 续页。feed=stable 暂存新动态，返回 newCount 和 through。opened 查看本次新增。",
          {
            batchId: key,
            jobId: key,
            sourceId: text,
            feed: choice("stable"),
            opened: key,
            state: text,
            q: text,
            before: text,
            limit: num,
          }
        ),
        archives: get(
          "archives",
          "按最近保存时间查本地归档，state 可选 saved、partial、review，before 续页。",
          {
            rootId: key,
            platform: text,
            kind: text,
            state: text,
            q: text,
            before: text,
            limit: num,
          }
        ),
        preview_download: post(
          "posts/download/preview",
          "只读核对所选作品、实际目录和可用账号。仅提交 ready 项，逐项沿用 proof。",
          { rootId: key, items: selected },
          ["items"]
        ),
        preview_favorites: post(
          "accounts/:id/favorites/download/preview",
          "只读核对收藏下载。仅提交 ready 项，逐项沿用 proof。",
          { rootId: key, items: selected },
          ["items"]
        ),
        get_post: get("posts/:id", "作品详情和附件。"),
        thumbnail: get("posts/:id/thumbnail/:asset", "查看指定附件缩略图。", {
          favoriteAccount: key,
        }),
        favorites: get("accounts/:id/favorites", "分页列出账号收藏。", {
          q: text,
          offset: num,
          filter: choice("pending", "done", "remaining", "saved", "removed"),
        }),
        list_batches: get(
          "batches",
          "按批次查进度，可按作品、订阅或账号定位。未限定范围时返回共用故障及恢复标识。",
          {
            batchId: key,
            postId: key,
            subscriptionId: key,
            accountId: key,
            filter: choice("all", "active", "attention", "done"),
            limit: num,
            offset: num,
          }
        ),
        list_jobs: get("jobs", "分页查询任务及数量。", {
          batchId: key,
          postId: key,
          limit: num,
          filter: text,
          offset: num,
        }),
      },
    ],
    sources: [
      "read",
      "解析来源",
      {
        resolve_source: post(
          "sources/resolve",
          "解析平台主页，核对作者 remoteUid。",
          { platform: text, url: text },
          ["platform", "url"]
        ),
      },
    ],
    subscriptions: [
      "write",
      "订阅维护、同步和浏览",
      {
        save_subscription: post(
          "subscriptions",
          "新增或更新订阅。先解析作者，归档或首次下载需 rootId，initialDownload 可选 list 或 list_since 仅记录历史，修改时提供 id、expectedRevision，since 使用 YYYY-MM-DD。",
          {
            id: key,
            expectedRevision: revision,
            platform: text,
            profileUrl: text,
            expectedUid: text,
            sourceName: text,
            accountId: key,
            rootId: key,
            mode: choice("archive", "record_only"),
            intervalMinutes: num,
            initialDownload: choice("none", "all", "since", "list", "list_since"),
            since: text,
            includeImages: flag,
            includeVideos: flag,
            historyScope: text,
            recentDays: num,
          },
          ["platform", "profileUrl", "accountId", "expectedUid"]
        ),
        set_state: post(
          "subscriptions/:id/state",
          "暂停或恢复订阅。",
          { action: choice("pause", "resume") },
          ["action"]
        ),
        sync: post("subscriptions/:id/sync", "立即同步订阅，可能触发归档。"),
        open_feed: post(
          "posts/read",
          "按 list_posts 返回的 through 和同一 sourceId 打开新增动态，返回 opened。省略 sourceId 将标记全部作者。",
          { sourceId: text, through: { type: "integer", minimum: 1 } },
          ["through"]
        ),
        browse: post(
          "subscriptions/:id/browse",
          "浏览并记录历史作品，restart=1 从头开始。",
          { restart: choice("1") },
          [],
          ["restart"]
        ),
        sync_favorite_batch: post(
          "favorites/sync",
          "将所选本人账号的历史收藏同步加入同一批次，不下载附件。",
          { accountIds: array(key, { minItems: 1, maxItems: 200 }) },
          ["accountIds"]
        ),
        sync_favorites: post(
          "accounts/:id/favorites/sync",
          "默认同步最新收藏，保留历史续读位置。all 从头同步全部，older 继续历史。",
          { all: flag, older: flag }
        ),
      },
    ],
    remove_subscription: [
      "write",
      "退订和删除订阅",
      {
        unsubscribe: post(
          "subscriptions/:id/state",
          "取消订阅。",
          { action: choice("unsubscribe") },
          ["action"]
        ),
        delete_subscription: route("DELETE", "subscriptions/:id", "删除指定订阅。"),
      },
    ],
    downloads: [
      "write",
      "归档下载与补采",
      {
        download: post(
          "posts/download",
          "下载所选作品。rootId 仅用于新归档，省略 assetIds 表示全部附件。",
          { rootId: key, items: selected },
          ["items"]
        ),
        download_favorites: post(
          "accounts/:id/favorites/download",
          "下载收藏到指定归档根目录。",
          { rootId: key, items: selected },
          ["items"]
        ),
        backfill: post(
          "subscriptions/:id/backfill",
          "补采历史作品，日期格式 YYYY-MM-DD。recordOnly 为 true 只记录列表，省略则同时下载。",
          {
            from: text,
            to: text,
            singleBatch: flag,
            recordOnly: flag,
          }
        ),
        retry_assets: post("posts/:id/retry-assets", "重试失败附件。"),
        check_archive: post("posts/:id/check-archive", "核对作品归档并更新状态。"),
      },
    ],
    open: [
      "write",
      "打开本机媒体",
      {
        open_media: post(
          "posts/:id/open-media",
          "在本机打开作品或指定附件。folder=1 打开普通归档目录。",
          { assetId: key, folder: choice("1") },
          [],
          ["assetId", "folder"]
        ),
      },
    ],
    roots: [
      "write",
      "登记归档目录",
      { add_root: post("roots", "登记本机归档根目录。", { path: text }, ["path"]) },
    ],
    jobs: [
      "write",
      "任务控制",
      {
        control_batch: post(
          "batches/control",
          "按 batchId 暂停、继续或取消整批。recover 只传 issueId，核对后恢复受影响的任务，保留主动暂停项。",
          { batchId: key, issueId: key, action: choice("pause", "resume", "cancel", "recover") },
          ["action"]
        ),
        control: post(
          "jobs/:id/control",
          "按当前状态暂停、恢复、取消、重试或核对任务。",
          { action: choice("pause", "resume", "cancel", "retry", "reconcile") },
          ["action"]
        ),
      },
    ],
    accounts: [
      "write",
      "检查账号、启停与传输限额",
      {
        check_account: post("accounts/:id/check", "检查并刷新账号状态。"),
        account_state: post(
          "accounts/:id/state",
          "启用或停用账号。",
          { action: choice("enable", "disable") },
          ["action"]
        ),
        set_limits: post(
          "accounts/:id/limits",
          "完整更新传输限额，先查 limits。",
          limits,
          Object.keys(limits)
        ),
      },
    ],
    binding: [
      "write",
      "变更账号绑定",
      {
        bind_opencli: post(
          "accounts/opencli",
          "使用当前已登录的 OpenCLI 账号绑定或更新已有账号，先核对身份。",
          { platform: text, accountId: key },
          ["platform"]
        ),
        disconnect: post("accounts/:id/state", "断开账号连接。", { action: choice("disconnect") }, [
          "action",
        ]),
      },
    ],
    remove_favorite: [
      "write",
      "取消平台收藏",
      {
        remove_favorite: post(
          "accounts/:id/favorites/:post/remove",
          "真实取消平台收藏。核对账号、作品及 generation 后明确确认。",
          { generation: num, confirm: { const: true, type: "boolean" } },
          ["generation", "confirm"]
        ),
      },
    ],
    publishing_read: [
      "read",
      "发布账号、作品计划和素材查询",
      {
        plans: get(pub + "plans", "查询作品、计划和投递状态。"),
        changes: post(pub + "changes", "按进程号与已知版本分页查询变更。", {
          pid: num,
          items: { type: "object", additionalProperties: num },
          works: { type: "object", additionalProperties: num },
        }),
        attention: get(pub + "attention", "列出待处理投递提醒。"),
        identities: get(pub + "identities", "查询发布账号及可用状态。"),
        files: get(pub + "files", "列出发布素材目录文件。", { rootId: key, dir: text }, ["rootId"]),
      },
    ],
    drafts: [
      "write",
      "编辑发布作品和预检",
      {
        save_work: post(
          pub + "works",
          "保存发布作品，新增使用稳定 id 及 revision=0，编辑传当前版本。",
          { id: alias, revision: num, name: text, targets },
          ["id", "revision", "name", "targets"]
        ),
        preflight: post(
          pub + "preflight",
          "预检成稿、文件、账号和重复投递。核对结果中的 digest、previous 和 unverified。",
          plan,
          planKeys
        ),
        viewed: post(
          pub + "deliveries/:id/viewed",
          "按版本标记已查看提醒。",
          { expectedRevision: revision },
          ["expectedRevision"]
        ),
      },
    ],
    publishers: [
      "write",
      "检查及设置默认发布账号",
      {
        publisher: post(
          pub + "identities",
          "检查已有发布身份或指定默认身份。",
          { platform: text, alias, action: choice("check", "default") },
          ["platform", "alias", "action"]
        ),
      },
    ],
    publish: [
      "write",
      "确认发布及控制投递，可能立即对外发布",
      {
        submit: post(
          pub + "plans",
          "实际提交发布计划。沿用预检参数和 requestId，传入 digest。仅在用户已确认身份或重复投递后设置对应确认字段。",
          { ...plan, preflightDigest: text, confirmIdentity: flag, confirmRepeat: flag },
          [...planKeys, "preflightDigest"]
        ),
        delivery: post(
          pub + "deliveries/:id/control",
          "按投递版本改期、取消、重试、核对或登记发布结果。",
          {
            action: choice(
              "reschedule",
              "cancel",
              "retry",
              "scheduled",
              "reconcile",
              "rejected",
              "finish_check",
              "record"
            ),
            link: text,
            expectedRevision: revision,
            publishedAt: text,
            publishAt: text,
          },
          ["action", "expectedRevision"]
        ),
      },
    ],
  },
})
