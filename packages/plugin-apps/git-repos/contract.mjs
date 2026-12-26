// Pure metadata. Importing this catalog must never activate the git-repos plugin or perform disk I/O.
const object = (properties = {}, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const str = (description, extra = {}) => ({
  type: "string",
  description,
  ...extra,
});
const bool = (description) => ({ type: "boolean", description });
const int = (description, minimum = 0, maximum) => ({
  type: "integer",
  description,
  minimum,
  ...(maximum !== undefined ? { maximum } : {}),
});
const nullable = (schema) => ({ anyOf: [schema, { type: "null" }] });

const rootItem = object({
  id: str("扫描根目录唯一标识"),
  path: str("扫描根目录绝对路径"),
  maxDepth: int("最大向下扫描深度", 1, 6),
  addedAt: str("添加时间 ISO 8601"),
  total: int("关联总数"),
  removable: int("独占扫描记录数"),
  stamp: str("关联快照"),
  repoCount: int("该根目录下当前可用的仓库数量", 0),
});

const repoItem = object({
  id: str("仓库唯一标识"),
  path: str("仓库本机绝对路径"),
  name: str("仓库目录名"),
  remoteUrl: str("origin 远程地址；未配置时为空"),
  ownerRepo: str("解析出的 owner/repo；无法解析时为空"),
  branch: str("当前检出分支或短提交哈希；未知时为空"),
  tags: {
    type: "array",
    items: str("仓库标签"),
    maxItems: 32,
  },
  note: str("仓库备注说明"),
  projectId: str("可选：关联的项目 ID；未关联时为空"),
  source: str("来源类型", { enum: ["scan", "manual"] }),
  rootIds: { type: "array", items: str("关联扫描根目录 ID") },
  available: bool("本机路径当前是否可访问且包含 .git"),
  lastScannedAt: str("最近扫描或核验时间 ISO 8601"),
  updatedAt: str("最近标签或备注更新时间 ISO 8601"),
});

const tagSummary = object({
  tag: str("标签名称"),
  count: int("关联的可用仓库数量", 0),
});

const projectSummary = object({
  id: str("项目登记 ID"),
  aliases: { type: "array", items: str("兼容入口的历史标识") },
  name: str("项目名称"),
  path: str("项目目录路径"),
  available: bool("项目目录当前是否可访问"),
});

const toolItem = object({
  name: str("工具本地稳定标识"),
  description: str("工具说明"),
  effect: str("读写分类", { enum: ["read", "write"] }),
  destructive: bool("是否属于破坏性操作"),
  enabled: bool("当前模式下是否允许执行"),
});

const cloneInput = object(
  {
    repo: str("GitHub owner/repo 或任意 Git 服务的 HTTPS、SSH 地址", {
      minLength: 1,
    }),
    parentDir: str("存放克隆仓库的本机父目录绝对路径", { minLength: 1 }),
    folderName: str("可选：自定义目标文件夹名，留空默认使用仓库名"),
    tags: { type: "array", items: str("初始标签"), maxItems: 32 },
    note: str("仓库备注说明", { maxLength: 500 }),
    projectId: str("可选：关联的项目 ID", { maxLength: 128 }),
  },
  ["repo", "parentDir"],
);
const task = object({
  id: str("任务 ID"),
  kind: str("操作类型", { enum: ["clone", "check", "pull"] }),
  path: str("目标路径"),
  repoId: str("仓库 ID"),
  projectId: str("克隆补登记使用的项目 ID"),
  running: bool("运行中"),
  message: str("操作结果"),
  branch: str("检查的分支"),
  upstream: str("跟踪分支"),
  behind: int("落后提交数"),
  ahead: int("领先提交数"),
  canPull: bool("可快进"),
  tip: str("上游提交"),
  head: str("本地提交"),
  cancellable: bool("可安全取消"),
  checkedAt: str("最近成功检查时间"),
  recover: bool("允许补登记已下载目录"),
  tags: { type: "array", items: str("标签") },
  note: str("备注"),
});

export const gitReposStatus = object({
  tasks: { type: "array", items: task },
  defaultScanDepth: int("默认扫描深度", 1, 6),
  readOnly: bool("Agent 工具是否处于只读模式"),
  ghAvailable: bool("本机是否已安装 GitHub CLI（gh）"),
  ghAuthenticated: bool("本机 GitHub CLI 是否已登录"),
  ghVersion: str("本机 gh 版本说明；未安装时为空"),
  lastScannedAt: nullable(str("最近扫描时间 ISO 8601")),
  roots: { type: "array", items: rootItem, maxItems: 200 },
  repos: {
    type: "array",
    items: object({
      ...repoItem.properties,
      resolvedProjectId: nullable(str("按显式关联或最深层项目目录解析的项目 ID")),
      projectMatchType: str("关联来源", { enum: ["explicit", "path", "unresolved", "unlinked"] }),
    }),
    maxItems: 2000,
  },
  projectsError: nullable(str("项目列表读取错误")),
  tags: { type: "array", items: tagSummary, maxItems: 500 },
  projects: { type: "array", items: projectSummary, maxItems: 500 },
  tools: { type: "array", items: toolItem, maxItems: 64 },
});

const scanSummary = object({
  scannedRoots: int("本次扫描的根目录数量", 0),
  totalRepos: int("索引中的仓库总数", 0),
  availableRepos: int("当前可用仓库数量", 0),
  added: int("新增发现的仓库数量", 0),
  updated: int("更新的仓库数量", 0),
  missing: int("标记失联的仓库数量", 0),
  truncated: bool("是否达到单次扫描上限"),
  errors: {
    type: "array",
    items: object({
      rootPath: str("扫描失败的根目录路径"),
      error: str("失败原因"),
    }),
  },
  scannedAt: str("扫描完成时间 ISO 8601"),
});

const addRootResult = object({
  errors: scanSummary.properties.errors,
  root: rootItem,
  existed: bool("该根目录是否此前已配置"),
  added: int("新增发现的仓库数量", 0),
  updated: int("更新的仓库数量", 0),
  missing: int("标记失联的仓库数量", 0),
  truncated: bool("是否达到单次扫描上限"),
});

const removeRootResult = object({
  removedRoot: object({
    id: str("已移除根目录 ID"),
    path: str("已移除根目录路径"),
    maxDepth: int("最大向下扫描深度", 1, 6),
    addedAt: str("添加时间 ISO 8601"),
  }),
  removedRepos: int("同时移出索引的仓库数量", 0),
});

const addRepoResult = object({
  repo: repoItem,
  created: bool("是否为新登记仓库"),
});

const removeRepoResult = object({
  removed: repoItem,
});

const updateRepoResult = object({
  repo: repoItem,
});

const pickDirectoryResult = object({
  path: nullable(str("用户选择的目录绝对路径；取消时为 null")),
});

const cloneRepoResult = object({
  outcome: str("克隆与登记结果状态", {
    enum: ["cloned", "exists", "cloned_but_register_failed"],
  }),
  repoSpec: str("克隆来源"),
  targetPath: str("最终落盘绝对路径"),
  isGitRepo: bool("当目标路径已存在时，该目录本身是否为 Git 仓库"),
  alreadyIndexed: bool("当目标路径已存在时，该目录是否已在索引中"),
  repo: nullable(repoItem),
  message: str("结果或后续操作说明"),
});

const operation = (title, input, value, effect, example = {}) => ({
  title,
  input,
  output: object({ value }),
  documentationOutput: object({ value }),
  module: "本地 Git 仓库插件",
  remote: false,
  effect,
  example,
  condition: "本地 Git 仓库插件已启用，仅本机插件管理页可调用。",
  errors: "目录不存在、不是有效 Git 仓库、项目关联冲突、索引锁定失败或系统目录选择器不可用。",
});

export const gitReposModule = {
  source: "backend/plugins/git-repos/host.mjs",
  storage: "插件私有数据目录 catalog.json（保存扫描根目录、仓库路径索引、标签、备注与 projectId）",
  responsibility:
    "扫描并索引本机 Git 仓库路径，维护自定义标签、备注与项目关联，向 Pi 会话与 MCP 网关提供读写分离的仓库查询与标签管理工具。",
};

export const gitReposOperations = {
  status: operation(
    "读取本地 Git 仓库索引与插件状态",
    object(),
    gitReposStatus,
    "读取当前配置、扫描根目录列表、已索引仓库、标签统计及可用工具清单。",
  ),
  pickDirectory: operation(
    "打开系统目录选择器",
    object(),
    pickDirectoryResult,
    "调用桌面宿主弹出系统目录选择对话框，返回用户选中的目录绝对路径。",
  ),
  addRoot: operation(
    "添加扫描根目录",
    object(
      {
        path: str("待添加的本机根目录绝对路径", { minLength: 1 }),
        maxDepth: int("最大向下扫描深度（1-6）", 1, 6),
        scanNow: bool("添加后是否立即扫描该目录"),
      },
      ["path"],
    ),
    addRootResult,
    "登记本地扫描根目录并可选立即递归扫描其中的 Git 仓库。",
    { path: "D:\\projects", maxDepth: 3, scanNow: true },
  ),
  removeRoot: operation(
    "移除扫描根目录",
    object(
      {
        id: str("扫描根目录 ID", { minLength: 1 }),
        stamp: str("确认时的关联快照"),
        removeRepos: bool("是否同时将该根目录下扫描到的仓库移出索引"),
      },
      ["id"],
    ),
    removeRootResult,
    "移除已登记的扫描根目录；不会删除磁盘上的任何文件。",
    { id: "root-id", removeRepos: false },
  ),
  scan: operation(
    "扫描本地 Git 仓库",
    object(
      {
        rootId: str("可选：仅扫描指定根目录 ID"),
      },
      [],
    ),
    scanSummary,
    "重新扫描全部或指定根目录下的本地 Git 仓库，增量更新分支和远程信息并保留已有标签与备注。",
  ),
  addRepo: operation(
    "手动登记单个 Git 仓库",
    object(
      {
        path: str("Git 仓库本机绝对路径", { minLength: 1 }),
        tags: { type: "array", items: str("初始标签"), maxItems: 32 },
        note: str("仓库备注说明", { maxLength: 500 }),
        projectId: str("可选：关联的项目 ID", { maxLength: 128 }),
      },
      ["path"],
    ),
    addRepoResult,
    "将单个本机 Git 仓库登记到索引中，可选附加标签、备注和 projectId。重复登记保留原关联，改绑请通过编辑操作。",
    { path: "D:\\projects\\demo", tags: ["reference"], note: "" },
  ),
  removeRepo: operation(
    "从索引移除仓库",
    object({ id: str("仓库 ID", { minLength: 1 }) }, ["id"]),
    removeRepoResult,
    "仅从索引移除该仓库记录，不删除磁盘上的仓库文件。",
    { id: "repo-id" },
  ),
  updateRepo: operation(
    "更新仓库标签与备注",
    object(
      {
        id: str("仓库 ID", { minLength: 1 }),
        expected: str("编辑时的更新时间"),
        tags: { type: "array", items: str("仓库标签"), maxItems: 32 },
        note: str("仓库备注说明", { maxLength: 500 }),
        projectId: str("可选：关联的项目 ID；传空字符串解除关联", { maxLength: 128 }),
      },
      ["id"],
    ),
    updateRepoResult,
    "更新指定仓库的标签集合、备注说明或可选项目关联。",
    { id: "repo-id", tags: ["agent", "react"], note: "前端参考项目" },
  ),
  startClone: operation("后台克隆并登记", cloneInput, task, "任务保留 projectId 供补登记使用，同一目标路径互斥。"),
  checkAllUpdates: operation(
    "检查全部仓库更新",
    object(),
    object({ accepted: int("已受理仓库数量") }),
    "顺序检查可用仓库，跳过正在执行任务的路径。",
  ),
  checkUpdates: operation(
    "检查上游提交",
    object({ id: str("仓库 ID") }),
    task,
    "获取当前跟踪分支并比较提交，不修改工作区。",
  ),
  pullUpdates: operation(
    "快进更新当前分支",
    object({ id: str("仓库 ID"), checkId: str("已检查任务 ID") }),
    task,
    "重新核验同一分支与上游后，仅对干净工作区执行快进。",
  ),
  cancelTask: operation(
    "取消后台任务",
    object({ id: str("任务 ID") }),
    object({ accepted: bool("已请求取消") }),
    "取消指定任务。",
  ),
  cloneRepo: operation(
    "克隆 Git 仓库并登记",
    cloneInput,
    cloneRepoResult,
    "使用本机 Git 或 GitHub CLI 将仓库拉取到指定本地父目录并按可选 projectId 自动登记；若目标目录已存在则保留原内容并提示本地登记。",
    {
      repo: "owner/repo",
      parentDir: "D:\\projects",
      tags: ["reference"],
      note: "",
    },
  ),
};
