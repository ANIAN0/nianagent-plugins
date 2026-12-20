import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs";
import { toolContract } from "./tool-catalog.mjs";

export const agentTools = createCommandTools(toolContract, {
  id: "filebrowser", label: "FileBrowser",
  summary: "远程文件浏览、检索、传输和分享",
  guide: "先 list_dir 或 search_files 定位远程路径。小文本直接用 read_text_file。上传下载前区分本机与远程路径。永久删除和分享变更分别使用独立工具 delete_path、create_share 和 delete_share。",
  scopes: {
    read: "查找远程文件、读取文本与元数据、列出目录树和分享",
    run: "在远程目录新建文件夹、移动或复制文件、上传及下载到本机，可能覆盖文件",
  },
  splitRead: true, respectReadOnly: true,
  standalone: ["delete_path", "create_share", "delete_share"],
});
