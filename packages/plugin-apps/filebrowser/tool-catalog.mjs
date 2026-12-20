import { schema } from "@moon/plugin-app-kit/tools.mjs";
const { object, string: str, integer: int, boolean: bool } = schema;
export const READ_ONLY_TOOLS = new Set([
  "list_dir",
  "get_info",
  "tree",
  "read_text_file",
  "search_files",
  "list_shares",
]);
export const DESTRUCTIVE_TOOLS = new Set(["delete_path", "delete_share"]);
import { declareApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";

export const toolSpecifications = [
  {
    shareable: true,
    name: "list_dir",
    description: "列出 FileBrowser 远程目录中的文件与子目录。",
    inputSchema: object({
      path: str("远程目录路径，默认 /"),
    }),
  },
  {
    shareable: true,
    name: "get_info",
    description: "获取 FileBrowser 远程文件或目录的元数据与 SHA-256 校验值。",
    inputSchema: object(
      {
        path: str("远程文件或目录路径", { minLength: 1 }),
      },
      ["path"],
    ),
  },
  {
    shareable: true,
    name: "tree",
    description: "递归列出 FileBrowser 远程目录树结构（带深度与条目上限）。",
    inputSchema: object({
      path: str("起始远程目录路径，默认 /"),
      maxDepth: int("最大递归深度（1-6，默认 3）", 1, 6),
      maxEntries: int("最多返回条目数（1-1000，默认 200）", 1, 1000),
    }),
  },
  {
    shareable: true,
    name: "read_text_file",
    description: "直接读取 FileBrowser 上不超过 256 KiB 的远程纯文本文件内容，免去先下载到本地。",
    inputSchema: object(
      {
        path: str("远程文本文件路径", { minLength: 1 }),
      },
      ["path"],
    ),
  },
  {
    shareable: true,
    name: "search_files",
    description: "在指定远程目录下按关键词搜索文件与目录。",
    inputSchema: object(
      {
        query: str("搜索关键词", { minLength: 1, maxLength: 500 }),
        path: str("起始搜索目录，默认 /"),
        limit: int("最多返回结果数（1-200，默认 50）", 1, 200),
      },
      ["query"],
    ),
  },
  {
    shareable: true,
    name: "list_shares",
    description: "列出 FileBrowser 当前所有分享链接，或指定路径的分享记录。",
    inputSchema: object({
      path: str("可选：按远程路径过滤分享"),
    }),
  },
  {
    shareable: true,
    name: "mkdir",
    description: "在 FileBrowser 上创建新的远程目录。",
    inputSchema: object(
      {
        path: str("要创建的远程目录路径", { minLength: 1 }),
      },
      ["path"],
    ),
  },
  {
    shareable: true,
    name: "upload_file",
    description: "将本机文件上传到 FileBrowser 指定远程路径。",
    inputSchema: object(
      {
        localPath: str("本机源文件路径（会话内可相对工作区，外部调用需绝对路径）", {
          minLength: 1,
        }),
        remotePath: str("目标远程文件路径", { minLength: 1 }),
        override: bool("目标已存在时是否覆盖，默认 false"),
      },
      ["localPath", "remotePath"],
    ),
  },
  {
    shareable: true,
    name: "download_file",
    description: "将 FileBrowser 远程文件下载到本机指定路径，默认不覆盖，明确允许后才替换可写的常规文件。",
    inputSchema: object(
      {
        override: bool("明确允许覆盖本机已有文件，默认 false"),
        remotePath: str("远程源文件路径", { minLength: 1 }),
        localPath: str("本机保存路径（会话内可相对工作区，外部调用需绝对路径）", {
          minLength: 1,
        }),
      },
      ["remotePath", "localPath"],
    ),
  },
  {
    shareable: true,
    name: "move_path",
    description: "移动或重命名 FileBrowser 远程文件/目录。",
    inputSchema: object(
      {
        src: str("源远程路径", { minLength: 1 }),
        dst: str("目标远程路径", { minLength: 1 }),
      },
      ["src", "dst"],
    ),
  },
  {
    shareable: true,
    name: "copy_path",
    description: "复制 FileBrowser 远程文件/目录到新路径。",
    inputSchema: object(
      {
        src: str("源远程路径", { minLength: 1 }),
        dst: str("目标远程路径", { minLength: 1 }),
      },
      ["src", "dst"],
    ),
  },
  {
    shareable: true,
    name: "delete_path",
    description: "永久删除 FileBrowser 远程文件或目录（不可恢复，禁止删除根目录）。",
    inputSchema: object(
      {
        path: str("要删除的远程路径", { minLength: 1 }),
      },
      ["path"],
    ),
  },
  {
    shareable: true,
    name: "create_share",
    description: "为 FileBrowser 远程文件或目录创建外链分享。",
    inputSchema: object(
      {
        path: str("要分享的远程路径", { minLength: 1 }),
        expires: int("有效期数值（默认使用插件配置）", 1, 3650),
        unit: str("有效期单位", {
          enum: ["seconds", "minutes", "hours", "days"],
        }),
        password: str("可选：分享提取密码"),
      },
      ["path"],
    ),
  },
  {
    shareable: true,
    name: "delete_share",
    description: "撤销并删除指定的 FileBrowser 分享链接。",
    inputSchema: object(
      {
        hash: str("分享链接 hash", { minLength: 1 }),
      },
      ["hash"],
    ),
  },
];

export const toolContract = declareApplicationTools(
  "filebrowser",
  "FileBrowser",
  "file",
  toolSpecifications,
  (spec) => {
    const readOnly = READ_ONLY_TOOLS.has(spec.name);
    return {
      readOnlyHint: readOnly,
      destructiveHint: DESTRUCTIVE_TOOLS.has(spec.name),
      idempotentHint: readOnly,
      openWorldHint: true,
    };
  },
);
