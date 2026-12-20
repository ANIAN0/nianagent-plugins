const guides = {
  overview:
    "先用 media_libraries 查库。media_search 单库检索，media_query 跨库。素材整理使用 mediaId，社交附件定位用 assetId，精确原件引用保留 libraryId 和 fileRef。实况图的两份文件共享 mediaId。索引命中不能保证原件可用。media_info 可按需读取正文、备注和同目录信息，sha256=true 会读原件。media_open 打开独立窗口，launched 仅表示启动请求已发出。",
  query:
    "media_query 的 request 是 JSON 字符串。例 " +
    JSON.stringify({
      libraryIds: ["lib_001"],
      filter: {
        all: [
          { field: "tags", op: "any", value: ["tag_001"] },
          { field: "rating", op: "gte", value: 4 },
        ],
      },
      limit: 20,
    }) +
    "。省略库范围会搜索所有登记库。filter 可嵌套 all、any 或 not。续页沿用原条件并传 cursor=nextCursor。offline 表示离线库的缓存，failed 表示未能打开的索引。默认摘要省略正文与备注，必要时传 summary=false 并减小 limit。仅本次索引范围可见。",
  catalog:
    "media_read 的 kind 可用 tag、tag-group、collection、collection-group，action 为 list 或 get。list 传 {} 或 keyword、limit，续页传 offset=next 及 metadataRevision。get 传 id。tag 可用 usage 查各库影响与引用集合，list 可加 unused。collection 可用 preview 传 filter 或 query 传 collectionId。media_tags 或 media_collections 的 create/update 传 entries 数组，如 " +
    JSON.stringify({ entries: [{ name: "候选" }] }) +
    "。集合必填 filter，可加 libraryIds、scopeRel。更新传完整条目、id 及最近的 metadataRevision。media_manage delete 传 id 和版本，tag merge 另传 targetId。删除或合并全局标签影响所有库且不可撤销，单独移除关联请用 change.remove。",
  organize:
    "media_read 传 kind=metadata，get 最多 256 项，preview 传 mediaIds 或 query，query 可附 exclude。核对 count、byLibrary、offline、excluded、shared 和 tagCounts。media_organize 的 request 沿用同一选择，加 snapshot、metadataRevision、唯一 requestId 和 change。例 " +
    JSON.stringify({
      mediaIds: ["med_001"],
      requestId: "替换为唯一值",
      snapshot: "预览值",
      metadataRevision: 12,
      change: { add: ["tag_001"], rating: 4 },
    }) +
    "。tags 只允许 add、remove 或互斥的 replace。update 还支持 rating 0–5、favorite 和 note。replace 空数组清空标签，空 note 清空备注。覆盖前确认不同原值的影响。",
  recovery:
    "超时不代表写入失败。media_read 用 metadata status 传 requestId 先查回执。同一请求重试保留参数和 ID。media_organize undo 用原 requestId，后续冲突时不能撤销。标签和集合变更超时后先读实际结果。冲突重新读取和预览。missing 用 after=next 翻页，用户确认后 media_manage 用 metadata relink 传 fromMediaId、toMediaId、metadataRevision，保留原 ID。程序不可用检查安装及启用，未登记或缺少索引请从桌面登记或刷新，离线检查原目录，busy 稍后重试。",
}

export function help({ topic = "overview" }) {
  if (!Object.hasOwn(guides, topic)) throw new Error("未知主题")
  return {
    topic,
    topics: Object.keys(guides),
    guide: guides[topic],
    request: "request 为单个 JSON 对象序列化后的字符串",
  }
}
