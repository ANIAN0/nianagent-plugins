import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs";
import { toolContract } from "./tool-catalog.mjs";

export const agentTools = createCommandTools(toolContract, {
  id: "filebrowser",
  label: "FileBrowser",
  summary: "远程文件浏览、检索、传输和分享",
  guide:
    "用 list_dir 查询 / 获取允许的根路径，后续使用返回的完整远程路径。search_files、list_dir 按 nextOffset 续读。read_text_file 分段读取小文本。upload_file 读取 Moon 本机文件，download_file 写入 Moon 本机，覆盖前须确认。delete_path 永久删除。分享用 list_shares、create_share、delete_share，创建外链前确认范围和有效期。",
  scopes: {
    read: "查找远程文件、读取文本与元数据、列出目录树",
    run: "新建远程目录、移动或复制，移动会改变原路径",
  },
  splitRead: true,
  respectReadOnly: true,
  standalone: [
    "upload_file",
    "download_file",
    "list_shares",
    "delete_path",
    "create_share",
    "delete_share",
  ],
});
