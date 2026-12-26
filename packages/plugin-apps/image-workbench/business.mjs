import { businessTools, workbenchCommand } from "@moon/plugin-app-kit/business-tools.mjs"
import { formatToolResult, schema } from "@moon/plugin-app-kit/tools.mjs"

const { object, array } = schema
const text = { type: "string" }
const flag = { type: "boolean" }
const number = { type: "integer", minimum: 0 }
const choice = (...values) => ({ ...text, enum: values })
const fields = { type: "object", additionalProperties: text }
const kind = choice(
  "project",
  "training",
  "character",
  "prompt",
  "reference",
  "preset",
  "asset",
  "recipe",
  "run"
)
const id = { ...text, pattern: "^[a-f0-9-]{32,64}$" }
const ids = array(id, { minItems: 1, maxItems: 256 })
const one = object({ ids: { ...ids, maxItems: 1 } }, ["ids"])
const many = object({ ids }, ["ids"])
const photo = {
  ...fields,
  required: ["src", "role", "detail", "origin"],
  properties: { src: text, role: text, detail: text, origin: text },
}
const shelf = choice("", "training", "archive", "trash")
const item = object(
  {
    id: { ...text, description: "新建使用 36 位小写 UUID，更新沿用原 ID" },
    kind,
    rev: { ...number, description: "新建为 0，更新须传当前版本" },
    name: text,
    fields,
    photos: array(photo),
    outputs: array(photo),
    shelf,
    previousShelf: shelf,
    versions: array(fields),
    meta: fields,
    updated: number,
    note: text,
  },
  ["id", "kind", "rev", "name", "fields", "photos", "outputs", "note"]
)
const items = array(item, { minItems: 1, maxItems: 200 })
const trash = object(
  {
    items: array(object({ id: text, rev: number }, ["id", "rev"]), { minItems: 1 }),
    clear: flag,
  },
  ["items"]
)
const api = (name, description, input = object()) =>
  workbenchCommand(description, input, (body) => ({
    path: "/api/images/" + name,
    body,
    unwrap: true,
  }))

export const business = businessTools({
  id: "image-workbench",
  label: "图片工作台",
  guide: {
    read: "list 按 scope 和 kind 分页，按 next 续读。先 media_status 再 search_assets。训练与生成仅准备清单。",
    run: "select_assets 按顺序传 id 与 ticket。写入保留原记录字段和 rev，冲突后重读。",
  },
  groups: {
    read: [
      "read",
      "记录、媒体库和图片查询",
      {
        status: {
          description: "按需启动图片工作台，查询服务是否运行。",
          input: object(),
          async execute(service) {
            return formatToolResult({ running: await service.isRunning() })
          },
        },
        list: api(
          "list",
          "列出项目、训练、角色、提示词、参考图、预设、资产、方案和生成记录。history 指定要带版本历史的类型。",
          object({
            kind,
            scope: choice("active", "archive", "training", "trash"),
            history: array(kind),
            offset: number,
            limit: { ...number, minimum: 1, maximum: 500 },
          })
        ),
        storage: api("storage", "查询存储配置和受管范围。"),
        workspaces: api(
          "workspaces",
          "读取注册项目名录，供创作项目按需关联 projectId。读取失败时返回 available=false 和 error。"
        ),
        media_status: api("mediaStatus", "查询媒体库 ID 和能力。"),
        search_assets: api(
          "searchAssets",
          "分页搜索可用的图片或视频素材。",
          object(
            {
              libraryId: text,
              query: text,
              cursor: text,
              mediaType: choice("image", "video"),
            },
            ["libraryId"]
          )
        ),
        asset_info: api("assetInfo", "读取已登记素材的位置及模式。", one),
        fingerprints: api("fingerprints", "批量读取素材指纹。", many),
        image: workbenchCommand(
          "读取图片，默认缩略图，original=true 读取原件。",
          object({ id, original: flag }, ["id"]),
          ({ id, original }) => ({
            method: "GET",
            path: "/api/images",
            query: { asset: id, size: original ? "original" : "thumb" },
            binary: true,
          })
        ),
        check_trash: api("checkTrash", "检查回收站引用及永久清理影响。", trash),
      },
    ],
    manage: [
      "write",
      "保存、归档、恢复记录及登记素材",
      {
        batch_update: api(
          "batchUpdate",
          "批量创建或完整更新记录。shelf 设为 archive 归档、trash 移入回收站、空串恢复到常规区，训练记录用 training。",
          object({ items }, ["items"])
        ),
        upload: workbenchCommand(
          "保存记录并上传 JPEG、PNG、WebP 图片或 MP4、WebM、MOV 视频。素材 src 使用 blob: 开头的唯一键，与 files 对应。",
          object(
            {
              items,
              files: array(
                object(
                  {
                    src: { ...text, pattern: "^blob:.+" },
                    base64: { ...text, pattern: "^[A-Za-z0-9+/]+={0,2}$" },
                  },
                  ["src", "base64"]
                ),
                { minItems: 1 }
              ),
            },
            ["items", "files"]
          ),
          ({ items, files }) => {
            const body = new FormData()
            for (const record of items) body.append("item", JSON.stringify(record))
            for (const file of files)
              body.set(file.src, new Blob([Buffer.from(file.base64, "base64")]), "photo")
            return { path: "/api/images", method: "PATCH", body }
          }
        ),
        select_assets: api(
          "selectAssets",
          "按搜索结果登记图片或视频素材，返回可写入 photos/outputs 的 src。",
          object(
            {
              libraryId: text,
              ids,
              tickets: array(text),
              mediaType: choice("image", "video"),
            },
            ["libraryId", "ids", "tickets"]
          )
        ),
        resolve_assets: api("resolveAssets", "检查原件，更新已移动素材的位置。", many),
      },
    ],
    open: ["write", "打开本机素材", { open_asset: api("openAsset", "在本机打开指定素材。", one) }],
    training: [
      "read",
      "训练校验与准备",
      {
        validate_training: api("validateTraining", "检查训练任务及原件。", one),
        prepare_training: api("prepareTraining", "生成手动训练所需的分组、标注和验证清单。", one),
      },
    ],
    execution: [
      "read",
      "生成准备和权重校验",
      {
        prepare_execution: api("prepareExecution", "根据正式 run 记录生成执行参数。", one),
        check_weights: api("checkWeights", "检查 LoRA 文件及校验值。", many),
      },
    ],
    migrate: [
      "write",
      "迁移存储和训练数据",
      {
        migrate: api(
          "migrate",
          "迁移素材，paths 为校验值到相对路径的映射。",
          object({ paths: fields })
        ),
        migrate_training: api("migrateTraining", "迁移旧版训练记录。"),
      },
    ],
    trash: [
      "write",
      "永久清理回收站",
      {
        purge_trash: api(
          "purgeTrash",
          "先 check_trash。永久删除指定版本及无引用本地文件，clear 要求清单覆盖整个回收站。",
          trash
        ),
      },
    ],
  },
})
