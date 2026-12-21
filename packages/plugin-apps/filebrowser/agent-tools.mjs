import { combineTools } from "@moon/plugin-app-kit/business-tools.mjs";
import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs";
import { business } from "./business.mjs";
import { toolContract } from "./tool-catalog.mjs";

export const agentTools = combineTools(
  createCommandTools(toolContract, {
    id: "filebrowser",
    label: "FileBrowser",
    summary: "远程文件浏览、检索、传输和分享",
    guide:
      "用 list_dir 查询 / 获取允许的根路径，后续使用返回的完整远程路径。search_files、list_dir 按 nextOffset 续读。read_text_file 分段读取小文本。upload_file、download_file 分别在 Moon 本机与远程之间传输文件。永久删除和分享变更分别使用独立工具 delete_path、create_share 和 delete_share。",
    scopes: {
      read: "查找远程文件、读取文本与元数据、列出目录树和分享",
      run: "新建远程目录、移动或复制文件、上传及下载到本机",
    },
    splitRead: true,
    respectReadOnly: true,
    standalone: ["delete_path", "create_share", "delete_share"],
  }),
  business,
);
