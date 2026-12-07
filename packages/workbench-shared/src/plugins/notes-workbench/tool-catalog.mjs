// MCP 与内置 Pi 共用的工作台工具目录及效果声明。
export const readOnlyTools = new Set([
  "list_catalog",
  "list_versions",
  "read_version",
  "list_targets",
  "read_asset",
  "compare_versions",
  "list_threads",
  "read_thread",
  "open_version",
])

export const toolOperations = [
  "v2_list_projects:list_projects",
  "v2_create_project:create_project",
  "v2_update_project:update_project",
  "v2_list_directories:list_directories",
  "v2_create_directory:create_directory",
  "v2_update_directory:update_directory",
  "v2_create_draft:create_draft",
  "v2_list_drafts:list_drafts",
  "v2_update_draft:update_draft",
  "v2_stage_package:stage_package",
  "v2_publish_version:publish_version",
  "v2_publish_inline:publish_inline",
  "v2_list_versions:list_versions",
  "v2_read_version:read_version",
  "v2_list_targets:list_targets",
  "v2_read_asset:read_asset",
  "v2_compare_versions:compare_versions",
  "v2_create_thread:create_thread",
  "v2_add_reply:add_reply",
  "v2_update_reply:update_reply",
  "v2_delete_reply:delete_reply",
  "v2_delete_thread:delete_thread",
  "v2_set_thread_status:set_thread_status",
  "v2_list_threads:list_threads",
  "v2_read_thread:read_thread",
  "v2_open_version:open_version",
]

const obj = (properties, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
})
const str = (description, extra = {}) => ({
  type: "string",
  description,
  ...extra,
})
const int = (description, extra = {}) => ({
  type: "integer",
  description,
  ...extra,
})
const bool = (description) => ({ type: "boolean", description })
const listOf = (description) => ({
  type: "array",
  items: { type: "object" },
  description,
})
const requestKeySchema = () =>
  str(
    "幂等请求键：每次新操作生成唯一值（如 UUID），仅原样重试同一失败请求时复用（同键异输入将被拒绝）",
    { minLength: 1, maxLength: 128 }
  )

export const noteOperations = {
  v2_create_project: {
    title: "创建工作台项目",
    owner: "workbench",
    input: obj({
      name: str("项目名", { maxLength: 64 }),
      requestKey: str("请求键（幂等；同键异输入拒绝）", {
        minLength: 1,
        maxLength: 128,
      }),
    }),
    output: obj({
      value: obj({
        id: str("项目标识"),
        name: str("项目名"),
        replayed: bool("是否为重放结果"),
      }),
    }),
    effect: "写入：新建项目；重放核对完整输入签名。",
  },
  v2_update_project: {
    title: "更新工作台项目",
    owner: "workbench",
    input: obj(
      {
        projectId: str("项目标识", { minLength: 1 }),
        name: str("新名称；可空", { maxLength: 64 }),
        archived: bool("归档(true)/恢复(false)；可空"),
        requestKey: str("请求键（幂等）", { minLength: 1, maxLength: 128 }),
      },
      ["projectId", "requestKey"]
    ),
    output: obj({
      value: obj({
        id: str("项目标识"),
        name: str("名称"),
        archived: bool("是否归档"),
        replayed: bool("是否为重放结果"),
      }),
    }),
    effect: "写入：改名与归档/恢复；请求身份幂等。",
  },
  v2_list_projects: {
    title: "列出工作台项目",
    owner: "workbench",
    input: obj(
      {
        cursor: str("分页游标（keyset，服务端签发原样回传）；可空", {
          maxLength: 256,
        }),
        archived: bool("包含已归档项目；缺省仅未归档（AC18 一致归档语义）"),
      },
      []
    ),
    output: obj({
      value: obj({
        items: listOf("项目"),
        complete: bool("本页是否完整"),
        nextCursor: {
          type: ["string", "null"],
          description: "下一页 keyset 游标",
        },
      }),
    }),
    effect:
      "读取：项目列表（keyset 分页；默认仅未归档，恢复浏览显式传 archived）。",
  },
  v2_create_directory: {
    title: "创建工作台目录",
    owner: "workbench",
    input: obj(
      {
        projectId: str("项目标识", { minLength: 1 }),
        parentId: str("父目录标识；空字符串为根", { maxLength: 64 }),
        name: str("目录名", { maxLength: 64 }),
        requestKey: str("请求键（幂等；同键异输入拒绝）", {
          minLength: 1,
          maxLength: 128,
        }),
      },
      ["projectId", "name", "requestKey"]
    ),
    output: obj({
      value: obj({
        id: str("目录标识"),
        name: str("目录名"),
        replayed: bool("是否为重放结果"),
      }),
    }),
    effect: "写入：新建目录；重放核对完整输入签名。",
  },
  v2_update_directory: {
    title: "更新工作台目录",
    owner: "workbench",
    input: obj(
      {
        directoryId: str("目录标识", { minLength: 1 }),
        parentId: {
          type: ["string", "null"],
          maxLength: 64,
          description: "新父目录；null 移到项目根，省略则不移动",
        },
        name: str("新名称；可空", { maxLength: 64 }),
        archived: bool("归档(true)/恢复(false)；可空"),
        requestKey: str("请求键（幂等）", { minLength: 1, maxLength: 128 }),
      },
      ["directoryId", "requestKey"]
    ),
    output: obj({
      value: obj({
        id: str("目录标识"),
        name: str("名称"),
        parentId: { type: ["string", "null"], description: "父目录" },
        archived: bool("是否归档"),
        replayed: bool("是否为重放结果"),
      }),
    }),
    effect: "写入：改名/移动/归档/恢复；目录环明确拒绝。",
  },
  v2_list_directories: {
    title: "列出项目目录",
    owner: "workbench",
    input: obj(
      {
        projectId: str("项目标识", { minLength: 1 }),
        cursor: str("分页游标（keyset）；可空", { maxLength: 256 }),
        archived: bool("包含已归档目录；缺省仅未归档（AC18 一致归档语义）"),
      },
      ["projectId"]
    ),
    output: obj({
      value: obj({
        items: listOf("目录（含完整归属）"),
        complete: bool("本页是否完整"),
        nextCursor: {
          type: ["string", "null"],
          description: "下一页 keyset 游标",
        },
      }),
    }),
    effect: "读取：目录列表（keyset 分页，含归属；默认仅未归档）。",
  },
  v2_create_draft: {
    title: "创建工作台草稿",
    owner: "workbench",
    input: obj({
      directoryId: str("目录标识", { minLength: 1 }),
      kind: str("草稿类型", { enum: ["markdown", "board", "ui"] }),
      title: str("草稿标题", { maxLength: 120 }),
      requestKey: str("请求键（幂等；同键异输入拒绝）", {
        minLength: 1,
        maxLength: 128,
      }),
    }),
    output: obj({
      value: obj({
        id: str("草稿标识"),
        kind: str("类型"),
        replayed: bool("是否为重放结果"),
      }),
    }),
    effect: "写入：新建草稿；重放核对完整输入签名。",
  },
  v2_update_draft: {
    title: "更新工作台草稿",
    owner: "workbench",
    input: obj(
      {
        draftId: str("草稿标识", { minLength: 1 }),
        title: str("新标题；可选", { maxLength: 120 }),
        directoryId: str("目标目录（移动）；可选", { maxLength: 64 }),
        archived: bool("归档(true)/恢复(false)；可选"),
        consensusStatus: str("共识状态；可选", {
          enum: ["discussing", "pending_confirm", "agreed"],
        }),
        metadataRevision: int(
          "并发覆盖保护（从 list_drafts 或上次 update_draft 返回值获取）；可选",
          { minimum: 0 }
        ),
        requestKey: str("请求键（幂等）", { minLength: 1, maxLength: 128 }),
      },
      ["draftId", "requestKey"]
    ),
    output: obj({
      value: obj(
        {
          id: str("草稿标识"),
          title: str("标题"),
          directoryId: str("目录"),
          consensusStatus: str("共识状态"),
          archived: bool("是否归档"),
          metadataRevision: int("修订号"),
          replayed: bool("是否为重放结果"),
        },
        [
          "id",
          "title",
          "directoryId",
          "archived",
          "metadataRevision",
          "replayed",
        ]
      ),
    }),
    effect:
      "写入：改名/移动/归档/恢复/共识状态；metadataRevision 过期明确冲突。",
  },
  v2_delete_draft: {
    title: "永久删除已归档草稿",
    owner: "workbench",
    input: obj({
      draftId: str("草稿标识", { minLength: 1 }),
      requestKey: str("请求键（幂等）", { minLength: 1, maxLength: 128 }),
    }),
    output: obj({
      value: obj({
        draftId: str("草稿标识"),
        deletedVersions: int("删除的版本数"),
        deletedThreads: int("删除的讨论线程数"),
        replayed: bool("是否为重放结果"),
      }),
    }),
    effect:
      "写入：仅本地用户可永久删除已归档草稿，级联清理其版本、产物与讨论。",
  },
  v2_list_drafts: {
    title: "查找工作台草稿",
    owner: "workbench",
    input: obj(
      {
        projectId: str("项目标识；可选", { maxLength: 64 }),
        kind: str("类型筛选；可选", { enum: ["markdown", "board", "ui"] }),
        archived: bool("是否包含已归档；可选，默认 false"),
        cursor: str("分页游标（keyset）；可选", { maxLength: 256 }),
      },
      []
    ),
    output: obj({
      value: obj({
        items: listOf("草稿"),
        complete: bool("本页是否完整"),
        nextCursor: {
          type: ["string", "null"],
          description: "下一页 keyset 游标",
        },
      }),
    }),
    effect: "读取：草稿列表（keyset 分页）。",
  },
  v2_stage_package: {
    title: "导入内容包",
    owner: "workbench",
    input: obj({
      sourceDir: str("本机源目录绝对路径", { minLength: 1 }),
      kind: str("内容类型", { enum: ["markdown", "board", "ui"] }),
    }),
    output: obj({
      value: obj({
        artifactId: str("产物标识"),
        fileCount: int("文件数"),
        totalBytes: int("总字节数"),
      }),
    }),
    effect: "写入：复制源目录、生成冻结表示并封存为不可变产物（记录导入者）。",
  },
  v2_publish_version: {
    title: "发布版本",
    owner: "workbench",
    input: obj(
      {
        draftId: str("草稿标识", { minLength: 1 }),
        baseSequence: int("基础版本序号", { minimum: 0 }),
        artifactId: str("产物标识", { minLength: 1 }),
        requestKey: str("请求键（幂等）", { minLength: 1, maxLength: 128 }),
        summary: str("发布说明；可空", { maxLength: 2000 }),
      },
      ["draftId", "baseSequence", "artifactId", "requestKey"]
    ),
    output: obj({
      value: obj({
        versionId: str("版本标识"),
        sequence: int("版本序号"),
        replayed: bool("是否为重放结果"),
        draftId: str("草稿标识"),
        reviewRevision: int("审阅修订号"),
        projectId: str("项目标识"),
        title: str("草稿标题"),
        openUrl: str("可打开的固定版本入口（无长期凭据）"),
      }),
    }),
    effect: "写入：封存产物绑定新版本；重放返回原结果；base 过期明确冲突。",
  },
  v2_publish_inline: {
    title: "直接编辑并发布版本",
    owner: "workbench",
    input: obj(
      {
        draftId: str("草稿标识", { minLength: 1 }),
        baseSequence: int("基础版本序号", { minimum: 0 }),
        kind: str("内容类型", { enum: ["markdown", "board"] }),
        markdown: str("markdown 正文；kind=markdown 时必填", {
          maxLength: 2000000,
        }),
        canvas: {
          type: "object",
          description: "board 画布 JSON；kind=board 时必填",
        },
        requestKey: str("请求键（幂等）", { minLength: 1, maxLength: 128 }),
        summary: str("发布说明；可空", { maxLength: 2000 }),
      },
      ["draftId", "baseSequence", "kind", "requestKey"]
    ),
    output: obj({
      value: obj({
        versionId: str("版本标识"),
        artifactId: str("封存产物标识"),
        sequence: int("版本序号"),
        replayed: bool("是否为重放结果"),
        draftId: str("草稿标识"),
        reviewRevision: int("审阅修订号"),
        projectId: str("项目标识"),
        title: str("草稿标题"),
        openUrl: str("可打开的固定版本入口（无长期凭据）"),
      }),
    }),
    effect:
      "写入：将工作台内编辑的文档/白板封装为不可变产物并发布新版本；base 过期明确冲突。",
  },
  v2_list_versions: {
    title: "列出草稿版本",
    owner: "workbench",
    input: obj(
      {
        draftId: str("草稿标识", { minLength: 1 }),
        cursor: int("分页游标；可空", { minimum: 0 }),
      },
      ["draftId"]
    ),
    output: obj({
      value: obj({
        items: listOf("版本"),
        complete: bool("本页是否完整"),
        nextCursor: {
          type: ["integer", "null"],
          description: "下一页游标",
        },
      }),
    }),
    effect: "读取：版本列表（分页）。",
  },
  v2_read_version: {
    title: "读取版本内容",
    owner: "workbench",
    input: obj(
      {
        draftId: str("草稿标识", { minLength: 1 }),
        versionId: str("版本标识；可空则最新", {
          minLength: 1,
          maxLength: 64,
        }),
      },
      ["draftId"]
    ),
    output: obj({
      value: obj(
        {
          versionId: str("实际版本标识"),
          sequence: int("版本序号"),
          kind: str("内容类型"),
          rawMarkdown: str("markdown：原文"),
          blocks: {
            type: "array",
            items: { type: "object" },
            description: "markdown：冻结块投影",
          },
          canvas: {
            type: "object",
            description: "board：规范化画布（nodes/edges）",
          },
          manifest: {
            type: "object",
            description: "ui：路由清单（routes）",
          },
          files: { type: "array", items: str("包内文件路径") },
          reviewRevision: int("审阅修订号"),
        },
        ["versionId", "sequence", "kind", "files", "reviewRevision"]
      ),
    }),
    effect:
      "读取：按类型返回封存的冻结表示（markdown 块投影 / board 画布）与文件清单。",
  },
  v2_list_targets: {
    title: "列出定位目标",
    owner: "workbench",
    input: obj(
      {
        versionId: str("版本标识", { minLength: 1 }),
        cursor: int("分页游标；可空", { minimum: 0 }),
      },
      ["versionId"]
    ),
    output: obj({
      value: obj(
        {
          versionId: str("实际版本标识"),
          draftId: str("草稿标识"),
          kind: str("版本产物类型", { enum: ["markdown", "board", "ui"] }),
          items: listOf(
            "定位目标（markdown 块引用；board 对象；ui 路由+运行时元素清单）"
          ),
          complete: bool("本页是否完整"),
          nextCursor: {
            type: ["integer", "null"],
            description: "下一页游标",
          },
          elementsSupported: bool("ui：运行时元素清单能力（AC22）"),
          dynamicCaptured: int("ui：已采集页数"),
          note: str("采集说明"),
        },
        ["versionId", "draftId", "kind", "items", "complete", "nextCursor"]
      ),
    }),
    effect:
      "读取：markdown 冻结块分页；board 对象（含组归属/连线端点）；ui 路由+最近一次用户预览采集的运行时元素清单。",
  },
  v2_read_asset: {
    title: "读取版本资源",
    owner: "workbench",
    input: obj(
      {
        versionId: str("版本标识", { minLength: 1 }),
        path: str("包内资源路径", { minLength: 1, maxLength: 512 }),
        offset: int("分片偏移；可空", { minimum: 0 }),
      },
      ["versionId", "path"]
    ),
    output: obj({
      value: obj({
        path: str("资源路径"),
        totalBytes: int("总字节数"),
        offset: int("本片偏移"),
        data: str("本片内容（base64）"),
        nextOffset: {
          type: ["integer", "null"],
          description: "下一片偏移；null 为读取完整",
        },
        complete: bool("是否已读取完整"),
      }),
    }),
    effect: "读取：版本内资源分片（base64）；路径越界与符号链接逃逸明确拒绝。",
  },
  v2_compare_versions: {
    title: "比较两个版本",
    owner: "workbench",
    input: obj({
      draftId: str("草稿标识", { minLength: 1 }),
      leftVersionId: str("左版本标识", { minLength: 1 }),
      rightVersionId: str("右版本标识", { minLength: 1 }),
    }),
    output: obj({
      value: obj({
        left: obj({ versionId: str("版本"), sequence: int("序号") }),
        right: obj({ versionId: str("版本"), sequence: int("序号") }),
        kind: str("内容类型"),
        hunks: {
          type: "array",
          items: { type: "object" },
          description: "markdown：行级差异",
        },
        diff: {
          type: "object",
          description: "board：五类对象差异；ui：路由级差异（added/removed/changed）",
        },
        leftRaw: { type: "string", description: "markdown：左版原文" },
        rightRaw: { type: "string", description: "markdown：右版原文" },
      }),
    }),
    effect:
      "读取：markdown 行级差异与两侧原文；board 对象五类差异；ui 路由级差异；两侧版本必须属于输入草稿。",
  },
  v2_create_thread: {
    title: "创建定位评论",
    owner: "workbench",
    input: obj(
      {
        versionId: str("版本标识", { minLength: 1 }),
        target: {
          type: "object",
          description:
            'markdown 定位：block+exact+可选 prefix/suffix；跨块传 segments 数组；整篇评论传 kind="document"',
          properties: {
            kind: str(
              "定位类型：document 整篇 / board 白板对象 / ui 界面元素 / markdown（或省略）为块级定位",
              { enum: ["document", "markdown", "board", "ui"] }
            ),
            objectId: str("board：节点/组/连线对象标识（kind=board 时必填）"),
            objectType: str(
              "board：node/edge/group；可选（服务端按版本画布重建）",
              { enum: ["node", "edge", "group"] }
            ),
            attributes: {
              type: "object",
              description:
                "ui：桥采集的元素属性（键值均字符串，宿主按快照保留）；可选",
              properties: {},
              additionalProperties: { type: "string" },
            },
            page: str("ui：页面路由（kind=ui 时必填，须在 manifest.routes 中）"),
            tag: str("ui：元素标签（kind=ui 时必填）", { minLength: 1 }),
            id: str("ui：元素 id；可选"),
            classes: str("ui：元素类名；可选"),
            text: str("ui：元素文本摘录；可选"),
            rect: { type: "object", description: "ui：元素矩形；可选" },
            viewport: { type: "object", description: "ui：视口；可选" },
            block: int("markdown：0 基块索引", { minimum: 0 }),
            exact: str("markdown：块内精确引文"),
            prefix: str("markdown：前文消歧；可选"),
            suffix: str("markdown：后文消歧；可选"),
            segments: {
              type: "array",
              description: "markdown 跨块连续片段（相邻块且需连续覆盖到块边界）",
              items: {
                type: "object",
                properties: {
                  block: int("0 基块索引", { minimum: 0 }),
                  exact: str("块内精确引文"),
                  prefix: str("前文消歧；可选"),
                  suffix: str("后文消歧；可选"),
                },
                required: ["block", "exact"],
                additionalProperties: false,
              },
            },
          },
          additionalProperties: false,
        },
        body: str("评论正文", { maxLength: 8000 }),
        requestKey: str("请求键（幂等）", { minLength: 1, maxLength: 128 }),
      },
      ["versionId", "target", "body", "requestKey"]
    ),
    output: obj({
      value: obj({
        threadId: str("线程标识"),
        replyId: str("回复标识"),
        replayed: bool("是否为重放结果"),
        anchor: { type: "object" },
      }),
    }),
    effect:
      "写入：线程固定创建时版本；服务端唯一解析锚点并持久化 resolved 快照。",
  },
  v2_add_reply: {
    title: "回复讨论",
    owner: "workbench",
    input: obj(
      {
        threadId: str("线程标识", { minLength: 1 }),
        body: str("回复正文", { maxLength: 8000 }),
        relatedVersionId: str("关联修改版本；可空", { maxLength: 64 }),
        requestKey: str("请求键（幂等）", { minLength: 1, maxLength: 128 }),
      },
      ["threadId", "body", "requestKey"]
    ),
    output: obj({
      value: obj({
        replyId: str("回复标识"),
        replayed: bool("是否为重放结果"),
      }),
    }),
    effect: "写入：回复可关联修改版本。",
  },
  v2_update_reply: {
    title: "编辑评论回复",
    owner: "workbench",
    input: obj({
      replyId: str("回复标识", { minLength: 1 }),
      body: str("新的回复正文", { maxLength: 8000 }),
      requestKey: str("请求键（幂等）", { minLength: 1, maxLength: 128 }),
    }),
    output: obj({
      value: obj({
        replyId: str("回复标识"),
        threadId: str("所属线程标识"),
        body: str("更新后的正文"),
        replayed: bool("是否为重放结果"),
      }),
    }),
    effect:
      "写入：更新指定回复正文；用户可编辑任意回复，Agent 仅可编辑自己发布的回复。",
  },
  v2_delete_reply: {
    title: "删除评论回复",
    owner: "workbench",
    input: obj({
      replyId: str("回复标识", { minLength: 1 }),
      requestKey: str("请求键（幂等）", { minLength: 1, maxLength: 128 }),
    }),
    output: obj({
      value: obj({
        replyId: str("回复标识"),
        threadId: str("所属线程标识"),
        threadDeleted: bool("是否因最后一条回复被删除而一并移除线程"),
        replayed: bool("是否为重放结果"),
      }),
    }),
    effect: "写入：删除指定回复；若为线程最后一条回复则一并删除线程。",
  },
  v2_delete_thread: {
    title: "删除讨论线程",
    owner: "workbench",
    input: obj({
      threadId: str("线程标识", { minLength: 1 }),
      requestKey: str("请求键（幂等）", { minLength: 1, maxLength: 128 }),
    }),
    output: obj({
      value: obj({
        threadId: str("线程标识"),
        draftId: str("所属草稿标识"),
        deletedReplies: int("删除的回复数"),
        replayed: bool("是否为重放结果"),
      }),
    }),
    effect: "写入：删除讨论线程及其全部回复与状态事件。",
  },
  v2_set_thread_status: {
    title: "设置讨论状态",
    owner: "workbench",
    input: obj({
      threadId: str("线程标识", { minLength: 1 }),
      status: str("目标状态", { enum: ["open", "resolved"] }),
      requestKey: str("请求键（幂等；重复请求返回原事件）", {
        minLength: 1,
        maxLength: 128,
      }),
    }),
    output: obj({
      value: obj({
        threadId: str("线程标识"),
        status: str("状态"),
        changed: bool("是否发生变化"),
        replayed: bool("是否为重放结果"),
      }),
    }),
    effect:
      "写入：用户可解决任何线程；Agent 仅自己发起的线程；状态变化记录操作者与请求身份。",
  },
  v2_list_threads: {
    title: "列出讨论线程",
    owner: "workbench",
    input: obj(
      {
        draftId: str("草稿标识", { minLength: 1 }),
        versionId: str("按版本筛选；可选", { minLength: 1, maxLength: 64 }),
        status: str("按状态筛选；可选", { enum: ["open", "resolved"] }),
        authorActor: str(
          "按线程或回复参与作者筛选（可从返回的 authorActors 获取）；可选",
          {
            minLength: 1,
            maxLength: 128,
          }
        ),
        cursor: str("分页游标（keyset）；可选", { maxLength: 256 }),
      },
      ["draftId"]
    ),
    output: obj({
      value: obj({
        items: listOf("线程（含持久化锚点）"),
        authorActors: {
          type: "array",
          items: { type: "string" },
          description: "该草稿全部讨论参与者，不受当前分页/筛选限制",
        },
        complete: bool("本页是否完整"),
        nextCursor: {
          type: ["string", "null"],
          description: "下一页 keyset 游标",
        },
        reviewRevision: int("审阅修订号"),
      }),
    }),
    effect:
      "读取：线程固定版本归属并携带锚点快照（keyset 分页）；实时列表语义。",
  },
  v2_read_thread: {
    title: "读取讨论线程与回复",
    owner: "workbench",
    input: obj(
      {
        threadId: str("线程标识", { minLength: 1 }),
        replyCursor: str("回复分页游标（keyset）；可空", {
          maxLength: 256,
        }),
      },
      ["threadId"]
    ),
    output: obj({
      value: obj({
        thread: { type: "object" },
        replies: obj({
          items: listOf("回复"),
          complete: bool("本页是否完整"),
          nextCursor: {
            type: ["string", "null"],
            description: "下一页 keyset 游标",
          },
        }),
      }),
    }),
    effect: "读取：线程详情与 keyset 分页回复。",
  },
  v2_open_version: {
    title: "打开固定版本入口",
    owner: "workbench",
    input: obj(
      {
        draftId: str("草稿标识", { minLength: 1 }),
        versionId: str("版本标识", { minLength: 1 }),
        compareVersionId: str("比较版本标识；可空", {
          minLength: 1,
          maxLength: 64,
        }),
      },
      ["draftId", "versionId"]
    ),
    output: obj({
      value: obj({
        draftId: str("草稿标识"),
        versionId: str("实际版本标识"),
        sequence: int("版本序号", { minimum: 1 }),
        title: str("草稿标题"),
        compareVersionId: {
          type: ["string", "null"],
          description: "比较版本",
        },
        openUrl: str("可打开的固定版本入口（无长期凭据）"),
      }),
    }),
    effect: "读取：签发固定版本深链；版本必须属于输入草稿。",
  },
}

const requireArg = (value, message) => {
  if (value === undefined || value === null || value === "") {
    throw Object.assign(new Error(message), { code: "validation_failed" })
  }
  return value
}

const singleOpTool = (operation, name, description, inputSchema) => ({
  operation,
  spec: {
    name,
    shareable: true,
    description,
    inputSchema,
    annotations: readOnlyTools.has(name) ? { readOnlyHint: true } : undefined,
  },
})

const mergedTool = (name, description, inputSchema, dispatch) => ({
  dispatch,
  spec: {
    name,
    shareable: true,
    description,
    inputSchema,
    annotations: readOnlyTools.has(name) ? { readOnlyHint: true } : undefined,
  },
})

export const noteTools = [
  mergedTool(
    "list_catalog",
    "列出工作台项目、目录或草稿（只读分页）。target=projects 列出项目；target=directories 列出指定 projectId 的目录（含父子归属）；target=drafts 列出草稿（可按 projectId、kind 筛选）。默认仅返回未归档条目，传 archived=true 可包含已归档。若 complete=false，将 nextCursor 原样传入 cursor 继续翻页。",
    obj(
      {
        target: str("要列出的对象类型", {
          enum: ["projects", "directories", "drafts"],
        }),
        projectId: str(
          "项目标识；target=directories 时必填，target=drafts 时可选（不传则跨项目列出）",
          { minLength: 1, maxLength: 64 }
        ),
        kind: str("仅 target=drafts 时有效：按草稿类型筛选；可选", {
          enum: ["markdown", "board", "ui"],
        }),
        archived: bool("是否包含已归档条目；可选，默认 false"),
        cursor: str("分页游标（上页返回的 nextCursor）；可选", {
          maxLength: 256,
        }),
      },
      ["target"]
    ),
    async (input, callOp) => {
      if (input.target === "projects") {
        return callOp("v2_list_projects", {
          ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
          ...(input.archived !== undefined ? { archived: input.archived } : {}),
        })
      }
      if (input.target === "directories") {
        const projectId = requireArg(
          input.projectId,
          "target=directories 时必须提供 projectId。"
        )
        return callOp("v2_list_directories", {
          projectId,
          ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
          ...(input.archived !== undefined ? { archived: input.archived } : {}),
        })
      }
      return callOp("v2_list_drafts", {
        ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.archived !== undefined ? { archived: input.archived } : {}),
        ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
      })
    }
  ),
  mergedTool(
    "manage_project",
    "创建或更新工作台项目。action=create 时必填 name；action=update 时必填 projectId，可修改 name 或 archived（true 归档 / false 恢复）。",
    obj(
      {
        action: str("操作类型：create 新建 / update 修改", {
          enum: ["create", "update"],
        }),
        projectId: str("项目标识；action=update 时必填", { minLength: 1 }),
        name: str("项目名称；action=create 时必填，action=update 时可选", {
          minLength: 1,
          maxLength: 64,
        }),
        archived: bool("仅 action=update 时有效：true 归档 / false 恢复；可选"),
        requestKey: requestKeySchema(),
      },
      ["action", "requestKey"]
    ),
    async (input, callOp) => {
      if (input.action === "create") {
        const name = requireArg(input.name, "action=create 时必须提供 name。")
        return callOp("v2_create_project", {
          name,
          requestKey: input.requestKey,
        })
      }
      const projectId = requireArg(
        input.projectId,
        "action=update 时必须提供 projectId。"
      )
      return callOp("v2_update_project", {
        projectId,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.archived !== undefined ? { archived: input.archived } : {}),
        requestKey: input.requestKey,
      })
    }
  ),
  mergedTool(
    "manage_directory",
    "创建或更新工作台目录。action=create 时必填 projectId 与 name（parentId 省略或传 null/空字符串表示建在项目根）；action=update 时必填 directoryId，可改名、移动父目录（parentId 传 null 移到项目根，省略保持不变）或归档/恢复。",
    obj(
      {
        action: str("操作类型：create 新建 / update 修改", {
          enum: ["create", "update"],
        }),
        directoryId: str("目录标识；action=update 时必填", { minLength: 1 }),
        projectId: str("所属项目标识；action=create 时必填", { minLength: 1 }),
        parentId: {
          type: ["string", "null"],
          maxLength: 64,
          description:
            "父目录标识；create 时省略或传 null/空字符串表示建在项目根；update 时传 null 移到项目根，省略则不移动",
        },
        name: str("目录名称；action=create 时必填，action=update 时可选", {
          minLength: 1,
          maxLength: 64,
        }),
        archived: bool("仅 action=update 时有效：true 归档 / false 恢复；可选"),
        requestKey: requestKeySchema(),
      },
      ["action", "requestKey"]
    ),
    async (input, callOp) => {
      if (input.action === "create") {
        const projectId = requireArg(
          input.projectId,
          "action=create 时必须提供 projectId。"
        )
        const name = requireArg(input.name, "action=create 时必须提供 name。")
        return callOp("v2_create_directory", {
          projectId,
          ...(input.parentId ? { parentId: input.parentId } : {}),
          name,
          requestKey: input.requestKey,
        })
      }
      const directoryId = requireArg(
        input.directoryId,
        "action=update 时必须提供 directoryId。"
      )
      return callOp("v2_update_directory", {
        directoryId,
        ...(Object.hasOwn(input, "parentId") ? { parentId: input.parentId } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.archived !== undefined ? { archived: input.archived } : {}),
        requestKey: input.requestKey,
      })
    }
  ),
  mergedTool(
    "manage_draft",
    "创建或更新工作台草稿。action=create 时必填 directoryId、kind（markdown/board/ui，创建后不可更改）与 title；action=update 时必填 draftId，可改名、移动目录、归档恢复或更新 consensusStatus。若传递 metadataRevision（来自 list_catalog 或上次返回值），会在并发修改时进行冲突检查。",
    obj(
      {
        action: str("操作类型：create 新建 / update 修改", {
          enum: ["create", "update"],
        }),
        draftId: str("草稿标识；action=update 时必填", { minLength: 1 }),
        directoryId: str(
          "目录标识；action=create 时必填，action=update 时可选（用于移动目录）",
          { minLength: 1, maxLength: 64 }
        ),
        kind: str("草稿类型；action=create 时必填", {
          enum: ["markdown", "board", "ui"],
        }),
        title: str("草稿标题；action=create 时必填，action=update 时可选", {
          minLength: 1,
          maxLength: 120,
        }),
        archived: bool("仅 action=update 时有效：true 归档 / false 恢复；可选"),
        consensusStatus: str("仅 action=update 时有效：共识状态；可选", {
          enum: ["discussing", "pending_confirm", "agreed"],
        }),
        metadataRevision: int(
          "仅 action=update 时有效：并发覆盖保护版本号（来自 list_catalog）；可选",
          { minimum: 0 }
        ),
        requestKey: requestKeySchema(),
      },
      ["action", "requestKey"]
    ),
    async (input, callOp) => {
      if (input.action === "create") {
        const directoryId = requireArg(
          input.directoryId,
          "action=create 时必须提供 directoryId。"
        )
        const kind = requireArg(input.kind, "action=create 时必须提供 kind。")
        const title = requireArg(input.title, "action=create 时必须提供 title。")
        return callOp("v2_create_draft", {
          directoryId,
          kind,
          title,
          requestKey: input.requestKey,
        })
      }
      const draftId = requireArg(
        input.draftId,
        "action=update 时必须提供 draftId。"
      )
      return callOp("v2_update_draft", {
        draftId,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.directoryId !== undefined
          ? { directoryId: input.directoryId }
          : {}),
        ...(input.archived !== undefined ? { archived: input.archived } : {}),
        ...(input.consensusStatus !== undefined
          ? { consensusStatus: input.consensusStatus }
          : {}),
        ...(input.metadataRevision !== undefined
          ? { metadataRevision: input.metadataRevision }
          : {}),
        requestKey: input.requestKey,
      })
    }
  ),
  mergedTool(
    "publish_version",
    "发布草稿新版本（返回 versionId、sequence 与 openUrl）。baseSequence 为基础版本序号：首次发布传 0，更新草稿传当前最新版本的 sequence（从 list_versions 或 read_version 获取），序号过期会冲突拒绝。内容来源必须三选一：1) markdown（直接发布 markdown 正文）；2) canvas（直接发布 board 画布 JSON {nodes, edges}）；3) sourceDir（本地目录绝对路径，需同时传 kind：markdown 目录根级恰一个 .md；board 目录根级恰一个 .canvas；ui 目录根级须有 preview.json 且 routes 包含 \"/\" 并指向包内文件）。",
    obj(
      {
        draftId: str("草稿标识", { minLength: 1 }),
        baseSequence: int(
          "基础版本序号：首次发布传 0，更新传当前最新版本的 sequence",
          { minimum: 0 }
        ),
        markdown: str(
          "直接发布 Markdown 正文（与 canvas/sourceDir/artifactId 互斥，仅用于 markdown 草稿）",
          { maxLength: 2000000 }
        ),
        canvas: {
          type: "object",
          description:
            "直接发布白板画布 JSON（与 markdown/sourceDir/artifactId 互斥，仅用于 board 草稿）：需包含 nodes（text/group 节点，含 id/x/y/width/height 与 text 或 label）与 edges（含 id/from/to 或 fromNode/toNode）",
        },
        sourceDir: str(
          "本地产物包目录绝对路径（与 markdown/canvas/artifactId 互斥；传入时自动打包封存并发布）",
          { minLength: 1 }
        ),
        kind: str("传入 sourceDir 时必填：产物包类型", {
          enum: ["markdown", "board", "ui"],
        }),
        artifactId: str(
          "已封存产物标识（与 markdown/canvas/sourceDir 互斥）；可选",
          { minLength: 1 }
        ),
        summary: str("发布说明；可选", { maxLength: 2000 }),
        requestKey: requestKeySchema(),
      },
      ["draftId", "baseSequence", "requestKey"]
    ),
    async (input, callOp) => {
      const modes = [
        input.markdown !== undefined,
        input.canvas !== undefined,
        input.sourceDir !== undefined,
        input.artifactId !== undefined,
      ].filter(Boolean).length
      if (modes !== 1) {
        throw Object.assign(
          new Error(
            "markdown、canvas、sourceDir、artifactId 必须且只能提供其中一项。"
          ),
          { code: "validation_failed" }
        )
      }
      if (input.markdown !== undefined) {
        return callOp("v2_publish_inline", {
          draftId: input.draftId,
          baseSequence: input.baseSequence,
          kind: "markdown",
          markdown: input.markdown,
          ...(input.summary !== undefined ? { summary: input.summary } : {}),
          requestKey: input.requestKey,
        })
      }
      if (input.canvas !== undefined) {
        return callOp("v2_publish_inline", {
          draftId: input.draftId,
          baseSequence: input.baseSequence,
          kind: "board",
          canvas: input.canvas,
          ...(input.summary !== undefined ? { summary: input.summary } : {}),
          requestKey: input.requestKey,
        })
      }
      let artifactId = input.artifactId
      if (input.sourceDir !== undefined) {
        const kind = requireArg(
          input.kind,
          "传入 sourceDir 时必须同时提供 kind（markdown/board/ui）。"
        )
        const staged = await callOp("v2_stage_package", {
          sourceDir: input.sourceDir,
          kind,
        })
        artifactId = staged.artifactId
      }
      return callOp("v2_publish_version", {
        draftId: input.draftId,
        baseSequence: input.baseSequence,
        artifactId,
        ...(input.summary !== undefined ? { summary: input.summary } : {}),
        requestKey: input.requestKey,
      })
    }
  ),
  singleOpTool(
    "v2_list_versions",
    "list_versions",
    "按分页列出草稿的历史版本（包含 versionId 与 sequence）。若 complete=false，将 nextCursor 传入 cursor 继续读取。",
    obj(
      {
        draftId: str("草稿标识", { minLength: 1 }),
        cursor: int("分页游标（上页返回的 nextCursor）；可选", {
          minimum: 0,
        }),
      },
      ["draftId"]
    )
  ),
  singleOpTool(
    "v2_read_version",
    "read_version",
    "读取草稿指定版本（省略 versionId 则读最新版本）的冻结内容与文件清单：markdown 返回 rawMarkdown 与 blocks；board 返回 canvas（nodes/edges）；ui 返回 manifest（routes）。",
    obj(
      {
        draftId: str("草稿标识", { minLength: 1 }),
        versionId: str("版本标识；可选，省略则读取最新版本", {
          minLength: 1,
          maxLength: 64,
        }),
      },
      ["draftId"]
    )
  ),
  singleOpTool(
    "v2_list_targets",
    "list_targets",
    "列出指定版本的可评论定位目标（分页）：markdown 返回带 0 基 block 索引的块文本；board 返回节点/组/连线 objectId 与归属关系；ui 返回路由及最近一次用户预览采集的运行时元素（无采集记录时请用 read_version + read_asset 查看页面源码）。",
    obj(
      {
        versionId: str("版本标识", { minLength: 1 }),
        cursor: int("分页游标（上页返回的 nextCursor）；可选", {
          minimum: 0,
        }),
      },
      ["versionId"]
    )
  ),
  singleOpTool(
    "v2_read_asset",
    "read_asset",
    "分片读取版本包内指定文件的 base64 内容（路径来自 read_version.files 或 manifest.routes）。若 complete=false，将 nextOffset 作为 offset 继续读取。",
    obj(
      {
        versionId: str("版本标识", { minLength: 1 }),
        path: str("包内资源相对路径", { minLength: 1, maxLength: 512 }),
        offset: int("分片字节偏移；可选，默认 0", { minimum: 0 }),
      },
      ["versionId", "path"]
    )
  ),
  singleOpTool(
    "v2_compare_versions",
    "compare_versions",
    "比较同一草稿下的两个版本（leftVersionId 与 rightVersionId 须同属 draftId）：markdown 返回行级 hunks 与两侧原文；board 返回五类对象 diff（added/removed/content/connection/layout）；ui 返回路由级 diff（added/removed/changed）。",
    noteOperations.v2_compare_versions.input
  ),
  singleOpTool(
    "v2_create_thread",
    "create_thread",
    "在指定版本上发起定位评论（线程永久绑定该 versionId）。target 按类型传入：1) 整篇：{kind:\"document\"}；2) markdown 单块：{block, exact, prefix?, suffix?}（block 为 0 基索引，exact 在块内重复时需传 prefix/suffix 消歧）；3) markdown 跨块：{segments:[{block, exact, prefix?, suffix?}, ...]}（相邻块且需连续覆盖到块边界）；4) board：{kind:\"board\", objectId}；5) ui：{kind:\"ui\", page, tag, id?, classes?, text?, rect?, viewport?, attributes?}（page 须在 manifest.routes 中）。",
    obj(
      {
        versionId: str("版本标识", { minLength: 1 }),
        target: noteOperations.v2_create_thread.input.properties.target,
        body: str("评论正文", { minLength: 1, maxLength: 8000 }),
        requestKey: requestKeySchema(),
      },
      ["versionId", "target", "body", "requestKey"]
    )
  ),
  mergedTool(
    "manage_reply",
    "回复评论线程，或编辑/删除自己发布的回复。当用户发起评论且 Agent 完成改稿后，应使用 action=\"add\" 并传 relatedVersionId 关联新版本通知用户，由用户确认解决。",
    obj(
      {
        action: str(
          "操作类型：add 回复线程 / update 编辑自己的回复 / delete 删除自己的回复（若为最后一条将一并删除线程）",
          { enum: ["add", "update", "delete"] }
        ),
        threadId: str("讨论线程标识；action=add 时必填", { minLength: 1 }),
        replyId: str("回复标识；action=update 或 delete 时必填", {
          minLength: 1,
        }),
        body: str("回复正文；action=add 或 update 时必填", {
          minLength: 1,
          maxLength: 8000,
        }),
        relatedVersionId: str("仅 action=add 时有效：关联的修改版本标识；可选", {
          minLength: 1,
          maxLength: 64,
        }),
        requestKey: requestKeySchema(),
      },
      ["action", "requestKey"]
    ),
    async (input, callOp) => {
      if (input.action === "add") {
        const threadId = requireArg(
          input.threadId,
          "action=add 时必须提供 threadId。"
        )
        const body = requireArg(input.body, "action=add 时必须提供 body。")
        return callOp("v2_add_reply", {
          threadId,
          body,
          ...(input.relatedVersionId !== undefined
            ? { relatedVersionId: input.relatedVersionId }
            : {}),
          requestKey: input.requestKey,
        })
      }
      const replyId = requireArg(
        input.replyId,
        `action=${input.action} 时必须提供 replyId。`
      )
      if (input.action === "update") {
        const body = requireArg(input.body, "action=update 时必须提供 body。")
        return callOp("v2_update_reply", {
          replyId,
          body,
          requestKey: input.requestKey,
        })
      }
      return callOp("v2_delete_reply", {
        replyId,
        requestKey: input.requestKey,
      })
    }
  ),
  mergedTool(
    "manage_thread",
    "切换讨论线程状态（open/resolved）或删除讨论线程。权限限制：Agent 仅可操作自己发起的线程；对用户发起的线程调用会返回 identity_denied，请改用 manage_reply 回复。",
    obj(
      {
        action: str("操作类型：set_status 切换状态 / delete 删除线程", {
          enum: ["set_status", "delete"],
        }),
        threadId: str("讨论线程标识", { minLength: 1 }),
        status: str("action=set_status 时必填：目标状态", {
          enum: ["open", "resolved"],
        }),
        requestKey: requestKeySchema(),
      },
      ["action", "threadId", "requestKey"]
    ),
    async (input, callOp) => {
      if (input.action === "set_status") {
        const status = requireArg(
          input.status,
          "action=set_status 时必须提供 status（open/resolved）。"
        )
        return callOp("v2_set_thread_status", {
          threadId: input.threadId,
          status,
          requestKey: input.requestKey,
        })
      }
      return callOp("v2_delete_thread", {
        threadId: input.threadId,
        requestKey: input.requestKey,
      })
    }
  ),
  singleOpTool(
    "v2_list_threads",
    "list_threads",
    "列出草稿的讨论线程（实时状态与定位快照，keyset 分页）。返回中的 authorActors 列出全部参与者标识，可用于 authorActor 筛选。",
    obj(
      {
        draftId: str("草稿标识", { minLength: 1 }),
        versionId: str("按版本筛选；可选", { minLength: 1, maxLength: 64 }),
        status: str("按状态筛选；可选", { enum: ["open", "resolved"] }),
        authorActor: str(
          "按线程或回复参与作者筛选（可从返回的 authorActors 获取）；可选",
          { minLength: 1, maxLength: 128 }
        ),
        cursor: str("分页游标（上页返回的 nextCursor）；可选", {
          maxLength: 256,
        }),
      },
      ["draftId"]
    )
  ),
  singleOpTool(
    "v2_read_thread",
    "read_thread",
    "读取单个讨论线程详情及其分页回复列表。若 replies.complete=false，将 replies.nextCursor 传入 replyCursor 继续翻页。",
    obj(
      {
        threadId: str("线程标识", { minLength: 1 }),
        replyCursor: str("回复分页游标（上页 replies.nextCursor）；可选", {
          maxLength: 256,
        }),
      },
      ["threadId"]
    )
  ),
  singleOpTool(
    "v2_open_version",
    "open_version",
    "生成可直接打开指定版本（或双版本对比视图）的工作台深链 openUrl。",
    obj(
      {
        draftId: str("草稿标识", { minLength: 1 }),
        versionId: str("版本标识", { minLength: 1 }),
        compareVersionId: str("对比版本标识；可选", {
          minLength: 1,
          maxLength: 64,
        }),
      },
      ["draftId", "versionId"]
    )
  ),
]

export async function executeNoteTool(toolEntry, input, context, signal, ops) {
  if (toolEntry.dispatch) {
    return toolEntry.dispatch(input ?? {}, async (operationKey, opInput) => {
      const definition = ops[operationKey]
      if (!definition) {
        throw new Error(`未找到工作台操作：${operationKey}`)
      }
      const { value } = await definition.execute(opInput, context, signal)
      return value
    })
  }
  const definition = ops[toolEntry.operation]
  if (!definition) {
    throw new Error(`未找到工作台操作：${toolEntry.operation}`)
  }
  const { value } = await definition.execute(input ?? {}, context, signal)
  return value
}
