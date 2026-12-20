import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs";
import { toolContract } from "./tool-catalog.mjs";

export const agentTools = createCommandTools(toolContract, {
  id: "memos", label: "Memos",
  summary: "Memos 碎片记录、备忘录、评论和附件",
  guide: "按关键词用 search_memos，按条件或分页用 list_memos。用 get_memo 核对原文后再更新。评论和附件沿用 memoId。删除使用独立工具 delete_memo 或 delete_attachment。",
  scopes: {
    read: "搜索和阅读 Memos 备忘录、评论与附件列表",
    run: "创建或编辑 Memos 备忘录、修改可见性、发表评论、上传和下载附件",
  },
  splitRead: true, respectReadOnly: true,
  standalone: ["delete_memo", "delete_attachment"],
});
