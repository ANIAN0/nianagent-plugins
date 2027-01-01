import { combineTools } from "@moon/plugin-app-kit/business-tools.mjs";
import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs";
import { business } from "./business.mjs";
import { toolContract } from "./tool-catalog.mjs";

const connectionGuide =
  "本机可直接执行 memos-cli memo list --json。命令自动读取用户配置，Moon 的 Memos 设置页管理同一份连接。授权失败时先核对该连接，勿改投其他实例。";

export const agentTools = combineTools(
  createCommandTools(toolContract, {
    id: "memos",
    label: "Memos",
    summary: "Memos 碎片记录、备忘录、评论和附件",
    guide: {
      read: [
        "按关键词用 search_memos，按条件用 list_memos。Evework 按专题筛选时，filter 可用 \"专题/Agent协作\" in tags，标签名省略 #。",
        "用返回的 name 作为 memoId，get_memo 读取正文，list_comments 读取直接评论。分页沿用原条件，将 nextPageToken 作为 pageToken 传入。",
        connectionGuide,
      ].join("\n"),
      run: [
        "用 create_memo 写入 Markdown。首条正文中加入 #专题/Agent协作 即可建立该专题，后续沿用标签。创建私密笔记指定 visibility 为 PRIVATE，省略时使用插件默认值。",
        "补充原记录用 create_comment，传 memoId 和 content。更新前读取原文，公开需要用户明确授权，永久删除前核对目标。",
        "上传仅创建独立附件，下载和删除附件使用 attachmentId。提交结果不明确时先查原记录，避免重复写入。",
        connectionGuide,
      ].join("\n"),
    },
    scopes: {
      read: "按关键词或专题标签查询 Memos（Evework）备忘录，读取正文、评论和附件列表",
      run: "创建或编辑 Memos（Evework）备忘录、用标签组织专题、修改可见性、发表评论、上传和下载附件、永久删除备忘录或附件",
    },
    splitRead: true,
    respectReadOnly: true,
  }),
  business,
);
