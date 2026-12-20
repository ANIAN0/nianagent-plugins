// MCP 与内置 Pi 共用的工作台工具目录及效果声明。
export const readOnlyTools = new Set([
  "list_catalog",
  "read_document",
  "list_versions",
  "compare_versions",
  "read_asset",
  "list_comments",
])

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

const documentFields = {
  draftId: str("文档 ID", { minLength: 1 }),
  baseRevision: str(
    "read_document 或上次保存返回的 revision，首次写入空文档传 empty",
    { minLength: 1 }
  ),
  markdown: str("Markdown 全文", { maxLength: 2000000 }),
  edits: {
    type: "array",
    minItems: 1,
    maxItems: 100,
    description: "按顺序精确替换 Markdown，每项原文必须唯一",
    items: obj({
      oldText: str("原文", { minLength: 1 }),
      newText: str("替换内容，空串即删除"),
    }),
  },
  canvas: { type: "object", description: "完整画布，包含 nodes 和 edges" },
  sourceDir: str("完整内容包绝对路径，UI 包须含 preview.json", {
    minLength: 1,
  }),
  summary: str("修改说明", { maxLength: 2000 }),
  requestKey: requestKeySchema(),
}
const newDocument = obj({
  directoryId: str("目录 ID", { minLength: 1 }),
  title: str("标题", { minLength: 1, maxLength: 120 }),
  kind: str("文档类型", { enum: ["markdown", "board", "ui"] }),
})

export const noteOperations = {
  v2_save_document: {
    title: "保存工作稿或留存快照",
    owner: "workbench",
    input: obj(
      {
        ...documentFields,
        create: newDocument,
        snapshot: bool("仅留存当前内容"),
      },
      ["baseRevision", "requestKey"]
    ),
    output: obj({
      value: obj({
        draftId: str("文档 ID"),
        versionId: str("内容 ID"),
        revision: str("修订标识"),
        sequence: int("0 表示工作稿"),
        replayed: bool("是否重放"),
        title: str("文档标题"),
        projectId: str("项目 ID"),
        openUrl: str("打开文档"),
      }),
    }),
    effect: "写入：按修订标识保存工作稿，或将当前内容留存为快照。",
  },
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
        baseRevision: str("要确认的正文修订标识"),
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
  v2_set_version_deleted: {
    title: "删除或恢复历史版本",
    owner: "workbench",
    input: obj({
      draftId: documentFields.draftId,
      versionId: str("历史版本 ID", { minLength: 1 }),
      deleted: bool("true 移入回收站，false 恢复原版本"),
      requestKey: requestKeySchema(),
    }),
    output: obj({
      value: obj({
        versionId: str("历史版本 ID"),
        sequence: int("原版本号"),
        deleted: bool("是否已删除"),
        replayed: bool("是否重放"),
      }),
    }),
    effect: "写入：移动历史版本及其讨论到回收站或恢复，工作稿不变。",
  },
  v2_list_versions: {
    title: "列出草稿版本",
    owner: "workbench",
    input: obj(
      {
        deleted: bool("只列出已删除的历史版本"),
        draftId: str("草稿标识", { minLength: 1 }),
        cursor: int("分页游标；可空", { minimum: 0 }),
      },
      ["draftId"]
    ),
    output: obj({
      value: obj({
        items: listOf("版本"),
        workingCopy: {
          type: ["object", "null"],
          description: "当前工作稿",
        },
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
          revision: str("正文修订标识"),
          current: bool("是否当前内容"),
          openUrl: str("文档入口"),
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
          revision: str("目标所在正文修订"),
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
        [
          "versionId",
          "revision",
          "draftId",
          "kind",
          "items",
          "complete",
          "nextCursor",
        ]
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
        revision: str("read_document 返回的修订"),
        path: str("包内资源路径", { minLength: 1, maxLength: 512 }),
        offset: int("分片偏移；可空", { minimum: 0 }),
      },
      ["versionId", "revision", "path"]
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
        left: obj({
          versionId: str("版本"),
          revision: str("正文修订"),
          sequence: int("序号"),
        }),
        right: obj({
          versionId: str("版本"),
          revision: str("正文修订"),
          sequence: int("序号"),
        }),
        kind: str("内容类型"),
        hunks: {
          type: "array",
          items: { type: "object" },
          description: "markdown：行级差异",
        },
        diff: {
          type: "object",
          description:
            "board：五类对象差异；ui：路由级差异（added/removed/changed）",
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
        revision: str("选择评论目标时的正文修订"),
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
            page: str(
              "ui：页面路由（kind=ui 时必填，须在 manifest.routes 中）"
            ),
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
              description:
                "markdown 跨块连续片段（相邻块且需连续覆盖到块边界）",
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
      ["versionId", "revision", "target", "body", "requestKey"]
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
      "写入：用户与 Agent 均可解决、重开讨论；状态变化记录操作者与请求身份。",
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
        sequence: int("版本序号，0 表示工作稿", { minimum: 0 }),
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

const id = (description) => str(description, { minLength: 1, maxLength: 64 })
const choice = (description, ...values) => str(description, { enum: values })
const cursor = str("下一页传上次的 nextCursor", { maxLength: 256 })
const documentId = id("文档 ID")
const versionId = id("read_document 或 list_versions 返回的版本 ID")
const baseRevision = documentFields.baseRevision
const kind = choice("文档类型", "markdown", "board", "ui")
const directoryId = id("所属目录 ID")
const projectId = id("所属项目 ID")
const archived = bool("true 归档，false 恢复")
const summary = documentFields.summary

function invalid(message) {
  throw Object.assign(new Error(message), { code: "validation_failed" })
}

// 各动作只接受与任务相关的字段，避免传错字段时静默执行部分修改。
function fields(input, required, optional = []) {
  const result = {}
  for (const key of required) {
    if (input[key] == null || input[key] === "") invalid("缺少参数 " + key)
  }
  for (const [key, value] of Object.entries(input)) {
    if (!required.includes(key) && !optional.includes(key))
      invalid("当前操作不接受 " + key)
    result[key] = value
  }
  return result
}

function tool(name, description, properties, required, dispatch) {
  const readOnly = readOnlyTools.has(name)
  return {
    spec: {
      name,
      description,
      shareable: true,
      annotations: { readOnlyHint: readOnly },
      inputSchema: obj(
        readOnly
          ? properties
          : {
              ...properties,
              requestKey: str(
                "自动生成。需要安全重试时自行指定唯一键，同一次重试复用",
                { minLength: 1, maxLength: 128 }
              ),
            },
        required
      ),
    },
    dispatch,
  }
}

function documentResult({ draftId, ...value }) {
  return { documentId: draftId, ...value }
}

const contentKeys = ["markdown", "edits", "canvas", "sourceDir"]
async function writeDocument({ action, ...input }, call, requestKey) {
  if (action === "update_metadata") {
    const { documentId, ...patch } = fields(
      input,
      ["documentId"],
      [
        "directoryId",
        "title",
        "archived",
        "consensusStatus",
        "metadataRevision",
        "baseRevision",
      ]
    )
    if (
      !["title", "directoryId", "archived", "consensusStatus"].some(
        (key) => key in patch
      )
    )
      invalid("请选择要修改的文档属性。")
    const { id, ...result } = await call("v2_update_draft", {
      draftId: documentId,
      ...patch,
      requestKey,
    })
    return { documentId: id, ...result }
  }
  if (action !== "create" && action !== "edit")
    invalid("请选择 create、edit 或 update_metadata。")
  const creating = action === "create"
  const content = contentKeys.filter((key) => input[key] !== undefined)
  if (content.length !== 1)
    invalid("正文请提供 markdown、edits、canvas 或 sourceDir 之一。")
  const key = content[0]
  fields(
    input,
    creating ? ["directoryId", "title"] : ["documentId", "baseRevision"],
    creating ? ["kind", "summary", key] : ["summary", key]
  )
  let destination = { draftId: input.documentId }
  if (creating) {
    const inferred =
      key === "markdown" ? "markdown" : key === "canvas" ? "board" : undefined
    const kind = input.kind ?? inferred
    if (key === "edits" || !kind || (inferred && kind !== inferred))
      invalid("新建需提供完整正文，导入目录时须指定 kind。")
    destination = {
      create: { directoryId: input.directoryId, title: input.title, kind },
    }
  }
  const result = await call("v2_save_document", {
    ...destination,
    baseRevision: creating ? "empty" : input.baseRevision,
    [key]: input[key],
    ...(input.summary !== undefined ? { summary: input.summary } : {}),
    requestKey,
  })
  return documentResult(result)
}

async function manageComment({ action, ...input }, call, requestKey) {
  if (action === "create") {
    const {
      versionId,
      body,
      target = { kind: "document" },
      revision,
    } = fields(input, ["versionId", "revision", "body"], ["target"])
    const { threadId, ...result } = await call("v2_create_thread", {
      versionId,
      revision,
      body,
      target,
      requestKey,
    })
    return { commentId: threadId, ...result }
  }
  if (action === "edit_reply" || action === "delete_reply") {
    const patch = fields(
      input,
      action === "edit_reply" ? ["replyId", "body"] : ["replyId"]
    )
    const { threadId, ...result } = await call(
      action === "edit_reply" ? "v2_update_reply" : "v2_delete_reply",
      { ...patch, requestKey }
    )
    return { commentId: threadId, ...result }
  }
  if (action === "reply") {
    const { commentId, ...reply } = fields(
      input,
      ["commentId", "body"],
      ["relatedVersionId"]
    )
    return {
      commentId,
      ...(await call("v2_add_reply", {
        threadId: commentId,
        ...reply,
        requestKey,
      })),
    }
  }
  const { commentId } = fields(input, ["commentId"])
  if (!["resolve", "reopen", "delete"].includes(action))
    invalid("未知评论操作。")
  const { threadId, draftId, ...result } =
    action === "delete"
      ? await call("v2_delete_thread", { threadId: commentId, requestKey })
      : await call("v2_set_thread_status", {
          threadId: commentId,
          status: action === "resolve" ? "resolved" : "open",
          requestKey,
        })
  return {
    commentId: threadId,
    ...(draftId ? { documentId: draftId } : {}),
    ...result,
  }
}

export const noteTools = [
  tool(
    "list_catalog",
    "查找文档、项目或目录。默认列出未归档文档。",
    {
      target: choice("查询对象", "documents", "projects", "directories"),
      projectId,
      kind,
      archived: bool("true 只查归档项"),
      cursor,
    },
    [],
    async ({ target = "documents", ...input }, call) => {
      const queries = {
        projects: ["v2_list_projects", "projectId", [], ["cursor", "archived"]],
        directories: [
          "v2_list_directories",
          "directoryId",
          ["projectId"],
          ["cursor", "archived"],
        ],
        documents: [
          "v2_list_drafts",
          "documentId",
          [],
          ["cursor", "archived", "projectId", "kind"],
        ],
      }
      if (!Object.hasOwn(queries, target)) invalid("未知查询对象。")
      const [operation, idField, required, optional] = queries[target]
      const page = await call(operation, fields(input, required, optional))
      return {
        ...page,
        items: page.items.map(({ id, ...item }) => ({
          [idField]: id,
          ...item,
        })),
      }
    }
  ),
  tool(
    "manage_catalog",
    "新建、改名、移动或归档项目和目录。文档操作用 write_document。",
    {
      action: choice(
        "操作",
        "create_project",
        "update_project",
        "create_directory",
        "update_directory"
      ),
      projectId,
      directoryId,
      name: str("名称", { minLength: 1, maxLength: 64 }),
      parentId: {
        type: ["string", "null"],
        description: "父目录 ID，null 移至根目录",
      },
      archived,
    },
    ["action"],
    async ({ action, ...input }, call, key) => {
      const actions = {
        create_project: [["name"], []],
        update_project: [["projectId"], ["name", "archived"]],
        create_directory: [["projectId", "name"], ["parentId"]],
        update_directory: [["directoryId"], ["name", "parentId", "archived"]],
      }
      if (!Object.hasOwn(actions, action)) invalid("未知目录操作。")
      const [required, optional] = actions[action]
      const args = fields(input, required, optional)
      if (action.startsWith("update_") && !optional.some((k) => k in args))
        invalid("缺少要更新的属性。")
      if (action === "create_directory" && args.parentId == null)
        delete args.parentId
      const { id, ...result } = await call("v2_" + action, {
        ...args,
        requestKey: key,
      })
      const idField = action.endsWith("_project") ? "projectId" : "directoryId"
      return { [idField]: id, ...result }
    }
  ),
  tool(
    "read_document",
    "读取当前正文、revision 和链接。查历史传 versionId，查可评论位置传 targets=true。",
    {
      documentId,
      versionId,
      targets: bool("仅列定位目标，含 Markdown 块号、画布对象或 UI 元素"),
      cursor: int("定位目标下一页游标", { minimum: 0 }),
    },
    ["documentId"],
    async ({ documentId: draftId, versionId, targets, cursor }, call) => {
      if (!targets && cursor !== undefined)
        invalid("cursor 仅用于 targets=true。")
      const data =
        targets && versionId
          ? { versionId }
          : await call("v2_read_version", {
              draftId,
              ...(versionId ? { versionId } : {}),
            })
      if (targets) {
        if (versionId) await call("v2_open_version", { draftId, versionId })
        return {
          documentId: draftId,
          versionId: data.versionId,
          ...(await call("v2_list_targets", {
            versionId: data.versionId,
            ...(cursor !== undefined ? { cursor } : {}),
          })),
        }
      }
      const { blocks, rawMarkdown, ...result } = data
      return {
        documentId: draftId,
        ...result,
        ...(rawMarkdown !== undefined ? { markdown: rawMarkdown } : {}),
      }
    }
  ),
  tool(
    "write_document",
    "create 用目录、标题和正文新建。edit 用 documentId、baseRevision 和内容保存工作稿，不新增版本。update_metadata 改属性或提交待确认。",
    {
      action: choice("操作", "create", "edit", "update_metadata"),
      documentId,
      directoryId,
      title: str("文档标题", { minLength: 1, maxLength: 120 }),
      kind,
      baseRevision,
      markdown: documentFields.markdown,
      edits: documentFields.edits,
      canvas: documentFields.canvas,
      sourceDir: documentFields.sourceDir,
      summary,
      archived,
      consensusStatus: choice(
        "仅用户可确认共识",
        "discussing",
        "pending_confirm"
      ),
      metadataRevision: int("list_catalog 返回的元数据修订号", { minimum: 0 }),
    },
    ["action"],
    writeDocument
  ),
  tool(
    "list_versions",
    "列出文档的历史快照及当前工作稿。",
    {
      documentId,
      cursor: int("下一页传 nextCursor", { minimum: 0 }),
    },
    ["documentId"],
    async ({ documentId: draftId, ...args }, call) => {
      const { workingCopy, items, ...page } = await call("v2_list_versions", {
        draftId,
        ...args,
      })
      const version = ({ id, artifactId, draftId, ...rest }) => ({
        versionId: id,
        revision: artifactId,
        ...rest,
      })
      return {
        ...page,
        workingCopy: workingCopy ? version(workingCopy) : null,
        items: items.map(version),
      }
    }
  ),
  tool(
    "create_version",
    "仅在用户明确要求创建版本时留存工作稿快照，返回版本链接。普通编辑和确认共识不建版。",
    {
      documentId,
      baseRevision,
      summary: str("版本说明（可选）", { maxLength: 2000 }),
    },
    ["documentId", "baseRevision"],
    async ({ documentId: draftId, ...args }, call, requestKey) =>
      documentResult(
        await call("v2_save_document", {
          draftId,
          ...args,
          snapshot: true,
          requestKey,
        })
      )
  ),
  tool(
    "compare_versions",
    "比较同一文档的两个版本并返回对比链接。",
    {
      documentId,
      leftVersionId: id("旧版本 ID"),
      rightVersionId: id("新版本 ID"),
    },
    ["documentId", "leftVersionId", "rightVersionId"],
    async ({ documentId: draftId, ...args }, call) => {
      const comparison = await call("v2_compare_versions", { draftId, ...args })
      const { openUrl } = await call("v2_open_version", {
        draftId,
        versionId: args.rightVersionId,
        compareVersionId: args.leftVersionId,
      })
      return { ...comparison, openUrl }
    }
  ),
  tool(
    "read_asset",
    "按 read_document 的文件路径读取附件。返回 Base64，续读传 nextOffset。",
    noteOperations.v2_read_asset.input.properties,
    ["versionId", "revision", "path"],
    (input, call) => call("v2_read_asset", input)
  ),
  tool(
    "list_comments",
    "传 documentId 列评论和引文，待办加 status=open。传 commentId 读取完整对话和回复 ID。",
    {
      documentId,
      commentId: id("单条评论 ID"),
      versionId,
      status: choice("筛选状态", "open", "resolved"),
      authorActor: str("按参与者筛选"),
      cursor,
    },
    [],
    async (input, call) => {
      if (input.commentId) {
        const { commentId, cursor } = fields(input, ["commentId"], ["cursor"])
        const { thread, replies } = await call("v2_read_thread", {
          threadId: commentId,
          ...(cursor ? { replyCursor: cursor } : {}),
        })
        const { id, draftId, ...detail } = thread
        return {
          commentId: id,
          documentId: draftId,
          ...detail,
          replies: {
            ...replies,
            items: replies.items.map(({ id, requestKey, ...reply }) => ({
              replyId: id,
              ...reply,
            })),
          },
        }
      }
      const { documentId: draftId, ...args } = fields(
        input,
        ["documentId"],
        ["versionId", "status", "authorActor", "cursor"]
      )
      const page = await call("v2_list_threads", { draftId, ...args })
      return {
        ...page,
        items: page.items.map(({ id, ...comment }) => ({
          commentId: id,
          ...comment,
        })),
      }
    }
  ),
  tool(
    "manage_comment",
    "发评论用 create 并传入原文 revision，回复用 reply。解决或重开只传 action 和 commentId。仅可修改、删除自己的内容。",
    {
      action: choice(
        "操作",
        "create",
        "reply",
        "resolve",
        "reopen",
        "edit_reply",
        "delete_reply",
        "delete"
      ),
      commentId: id("评论 ID"),
      replyId: id("回复 ID"),
      versionId,
      revision: id("create 时必填，读取文档或定位目标返回的 revision"),
      body: str("评论或回复正文", { minLength: 1, maxLength: 8000 }),
      target: {
        type: "object",
        description:
          '默认整篇。Markdown 用 {block,exact,prefix?,suffix?} 或 {segments:[...]}，白板用 {kind:"board",objectId}，UI 用 {kind:"ui",page,tag}。',
      },
      relatedVersionId: id("回复关联的版本 ID"),
    },
    ["action"],
    manageComment
  ),
]

export async function executeNoteTool(toolEntry, input, context, signal, ops) {
  const { requestKey, ...args } = input ?? {}
  const call = async (operationKey, opInput) => {
    const definition = ops[operationKey]
    if (!definition) throw new Error("未找到工作台操作：" + operationKey)
    const { value } = await definition.execute(opInput, context, signal)
    return value
  }
  return toolEntry.dispatch(
    args,
    call,
    requestKey ??
      (readOnlyTools.has(toolEntry.spec.name) ? undefined : crypto.randomUUID())
  )
}
