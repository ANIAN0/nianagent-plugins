import { combineTools } from "@moon/plugin-app-kit/business-tools.mjs";
import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs";
import { business } from "./business.mjs";
import { toolContract } from "./tool-catalog.mjs";

export const agentTools = combineTools(
  createCommandTools(toolContract, {
    id: "filebrowser",
    label: "FileBrowser",
    summary: "远程文件浏览、检索、传输和分享",
    guide: {
      read: "用 list_dir 查询 / 获取允许的根路径，后续使用返回的完整远程路径。search_files、list_dir 按 nextOffset 续读。read_text_file 分段读取小文本。",
      run: "upload_file、download_file 分别在 Moon 本机与远程之间传输文件。用 run 调用 delete_path 永久删除，create_share 创建外部分享，delete_share 撤销分享。操作前核对路径和分享范围。",
    },
    scopes: {
      read: "查找远程文件、读取文本与元数据、列出目录树和分享",
      run: "新建远程目录、移动或复制文件、上传及下载到本机、永久删除文件或目录、创建或撤销外部分享",
    },
    splitRead: true,
    respectReadOnly: true,
  }),
  business,
);
