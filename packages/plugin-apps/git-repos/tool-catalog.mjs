import { schema } from "@moon/plugin-app-kit/tools.mjs";
const { object, string: str, integer: int, boolean: bool } = schema;
export const READ_ONLY_TOOLS = new Set(["list_repos", "list_tags", "get_repo", "list_roots"]);
const DESTRUCTIVE_TOOLS = new Set();
import { declareApplicationTools } from "@moon/plugin-app-kit/tool-bridge.mjs";
import { DEFAULT_SCAN_DEPTH, MAX_SCAN_DEPTH } from "./scanner.mjs";

export const toolSpecifications = [
  {
    shareable: true,
    name: "list_repos",
    description:
      "列出本机已索引的 Git 仓库及其绝对路径、远程 owner/repo、当前分支、标签与备注。支持按标签（tag/tags）或关键词（query）过滤，可按 projectId 筛选，显式关联优先，否则匹配最深层项目目录。",
    inputSchema: object({
      tag: str("按单个标签精确过滤（不区分大小写）"),
      tags: {
        type: "array",
        description: "按多个标签过滤（不区分大小写）",
        items: str("标签名"),
        maxItems: 16,
      },
      matchMode: str("多标签匹配方式：all（同时包含，默认）或 any（包含任一）", {
        enum: ["all", "any"],
      }),
      query: str("关键词模糊过滤（匹配仓库名、owner/repo、路径、标签或备注）"),
      projectId: str("可选：按关联的项目 ID 过滤", { maxLength: 128 }),
      includeUnavailable: bool("是否包含本地已失联的仓库，默认 false"),
      limit: int("最多返回条数（1-200，默认 50）", 1, 200),
    }),
  },
  {
    shareable: true,
    name: "list_tags",
    description: "列出所有本地 Git 仓库已使用的标签及其对应仓库数量，帮助先了解有哪些分类标签。",
    inputSchema: object({
      includeUnavailable: bool("是否计入已失联仓库的标签，默认 false"),
    }),
  },
  {
    shareable: true,
    name: "get_repo",
    description:
      "按 id、name、ownerRepo（如 owner/repo）或绝对路径获取单个本地 Git 仓库的完整详情与实时可用状态。",
    inputSchema: object({
      id: str("仓库唯一标识 ID"),
      name: str("仓库目录名称"),
      ownerRepo: str("远程 owner/repo 名称"),
      path: str("仓库本机绝对路径"),
    }),
  },
  {
    shareable: true,
    name: "list_roots",
    description: "列出已配置的本地 Git 仓库扫描根目录及其已发现仓库数量。",
    inputSchema: object(),
  },
  {
    shareable: true,
    name: "scan_repos",
    description:
      "重新扫描全部或指定根目录下的本地 Git 仓库，增量更新路径、分支与远程信息，保留已有标签和备注。",
    inputSchema: object({
      rootId: str("可选：仅扫描指定根目录 ID"),
      rootPath: str("可选：仅扫描指定已配置的根目录路径"),
    }),
  },
  {
    shareable: true,
    name: "set_repo_tags",
    description: "为指定的本地 Git 仓库设置、追加或移除标签，可更新备注和 projectId，空字符串解除显式关联。",
    inputSchema: object({
      id: str("仓库 ID"),
      name: str("仓库目录名称"),
      ownerRepo: str("远程 owner/repo 名称"),
      path: str("仓库本机绝对路径"),
      tags: {
        type: "array",
        description: "标签列表",
        items: str("标签名"),
        maxItems: 32,
      },
      mode: str("标签更新模式：replace（替换全部，默认）、add（追加）、remove（移除）", {
        enum: ["replace", "add", "remove"],
      }),
      note: str("可选：更新仓库备注说明", { maxLength: 500 }),
      projectId: str("可选：设置或清空关联的项目 ID（空字符串表示解除关联）", {
        maxLength: 128,
      }),
    }),
  },
  {
    shareable: true,
    name: "add_root",
    description: "添加一个新的本地扫描根目录并立即扫描其中的 Git 仓库。",
    inputSchema: object(
      {
        path: str("本机根目录绝对路径", { minLength: 1 }),
        maxDepth: int("最大向下扫描深度（1-6）", 1, 6),
      },
      ["path"],
    ),
  },
  {
    shareable: true,
    name: "add_repo",
    description: "手动登记单个本地 Git 仓库，可附加标签、备注与 projectId。重复登记不能覆盖已有项目关联。",
    inputSchema: object(
      {
        path: str("Git 仓库本机绝对路径", { minLength: 1 }),
        tags: {
          type: "array",
          description: "初始标签列表",
          items: str("标签名"),
          maxItems: 32,
        },
        note: str("备注说明", { maxLength: 500 }),
        projectId: str("可选：关联的项目 ID", { maxLength: 128 }),
      },
      ["path"],
    ),
  },
  {
    shareable: true,
    name: "clone_repo",
    description:
      "使用本机 Git 或 GitHub CLI 将仓库克隆到指定本地父目录并按可选 projectId 自动登记到索引（不覆盖已存在目录）。",
    inputSchema: object(
      {
        repo: str("GitHub owner/repo 或任意 Git 服务的 HTTPS、SSH 地址", {
          minLength: 1,
        }),
        parentDir: str("本地存放父目录绝对路径", { minLength: 1 }),
        folderName: str("可选：自定义目标文件夹名"),
        tags: {
          type: "array",
          description: "初始标签列表",
          items: str("标签名"),
          maxItems: 32,
        },
        note: str("备注说明", { maxLength: 500 }),
        projectId: str("可选：关联的项目 ID", { maxLength: 128 }),
      },
      ["repo", "parentDir"],
    ),
    openWorld: true,
  },
];

export const toolContract = declareApplicationTools(
  "git-repos",
  "本地仓库",
  "record",
  toolSpecifications,
  (spec) => {
    const readOnly = READ_ONLY_TOOLS.has(spec.name);
    return {
      readOnlyHint: readOnly,
      destructiveHint: DESTRUCTIVE_TOOLS.has(spec.name),
      idempotentHint: readOnly || spec.name === "scan_repos",
      openWorldHint: Boolean(spec.openWorld),
    };
  },
);
