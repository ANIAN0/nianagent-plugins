import { combineTools } from "@moon/plugin-app-kit/business-tools.mjs";
import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs";
import { business } from "./business.mjs";
import { toolContract } from "./tool-catalog.mjs";

export const agentTools = combineTools(
  createCommandTools(toolContract, {
    id: "memos",
    label: "Memos",
    summary: "Memos 碎片记录、备忘录、评论和附件",
    guide: {
      read: "按关键词用 search_memos，按条件或分页用 list_memos。用 get_memo 读取原文。评论使用 memoId，附件使用 attachmentId。",
      run: "更新前核对原文。评论使用 memoId。上传仅创建附件，不自动关联笔记，下载和删除使用 attachmentId。省略可见性会使用插件配置的默认值，私密内容显式指定 PRIVATE，公开前确认用户意图。永久删除前核对目标。",
    },
    scopes: {
      read: "搜索和阅读 Memos 备忘录、评论与附件列表",
      run: "创建或编辑 Memos 备忘录、修改可见性、发表评论、上传和下载附件、永久删除备忘录或附件",
    },
    splitRead: true,
    respectReadOnly: true,
  }),
  business,
);
