# Moon 官方插件

本仓库维护 Moon 官方插件源码，以及供多个插件共用的 Next.js 工作台。Node.js 和 pnpm 版本见根目录 package.json。

## 开发一个插件

开发前先读 [Moon 插件开发规范的「应用开发选型」](https://github.com/ANIAN0/nianagent/blob/main/docs/plugin-spec.md#应用开发选型)。本地同时检出两个仓库时，见 `../nianagent/docs/plugin-spec.md`。

```sh
pnpm install --frozen-lockfile
pnpm --filter @moon/workbench dev
```

在 Moon「插件」开启「开发者模式」，进入「开发者 → 添加仓库」，选择受信任的仓库或单个子包目录并关联插件。在「开发者 → 工作台开发服务」点击「启动托管」可使用当前 Moon 数据目录，多个会话共用同一实例。也可手动连接已启动的工作台。Moon 按需执行独立后台的 `build:app` 和宿主页面的 `build:web`，也可在插件条目中选择「重新构建」。

AGENTS.md、项目管理和 Git 仓库通过 `POST /api/{模块}/{操作}` 直接使用工作台业务 API，复用 `packages/plugin-apps/` 中的实现与数据格式。系统目录选择器和 Moon MCP 管理通过单独授权的 `/api/plugins/` 调用宿主。独立启动和本机授权见[工作台说明](apps/workbench/README.md)。

本地需要验证完整安装包时，运行 `pnpm release:artifact board` 或 `pnpm release:artifact project-manager backend`。命令从当前源码构建单个包，输出归档路径；解压后可从 Moon 插件页安装。

## Board

Board 0.2 使用独立的 [Vercel Board](https://github.com/vercel/board) 和官方 Inspector。需要 Node.js 22.18 以上及 npm。插件页可以安装、检查更新、升级或卸载全局 `@vercel/board`。移除 Moon 插件会保留全局程序和看板数据。CLI 和 Inspector 使用本机用户权限，Moon 的授权只约束通过 Moon 发起的操作。

首次打开 Inspector 或调用业务工具时启动 `vb serve`，默认监听 `127.0.0.1:4100`。管理页可以复制完整的 PowerShell 启动命令。先停止托管服务或退出 Moon，再用同一个目录和端口独立运行。官方本地服务的定时器只在进程内生效，重启会丢失尚未触发的定时任务。

```powershell
npm install --global @vercel/board
vb serve --dir "<插件页显示的数据目录>" --port 4100
```

已独立启动时，在插件页选中「连接已有的本机 vb serve」。Moon 只连接指定端口，不接管进程。若外部服务以 `--no-inspect` 启动，Agent 仍可使用 API。其他 Agent 使用 `vb --url http://127.0.0.1:4100/api/board --as codex whoami` 或在各自环境设置 `BOARD_URL` 与 `BOARD_PROFILE`。按需使用[官方 Skill](https://github.com/vercel/board/tree/main/skills/board)。同一系统用户下的 Profile 共享本机权限。同一地址、同一 Profile 共享收件箱和任务租约。省略 `actor` 时沿用默认身份。

默认托管目录为 Moon 数据根下的 `plugins/board/instances/moon/`。SQLite 和附件由官方服务管理。插件不读取、迁移或删除旧版 `boards/`。曾开启旧版只读的用户，需先核对 Moon 的 MCP 共享设置，再在管理页确认恢复原有写入授权。普通设置保存不会恢复该授权。

共享工作台的 `/board`、`/api/board/*` 和 `workbench__board__*` 已移除。外部 MCP 客户端请使用已授权的 Moon 网关 `board__read`、`board__run`，传空对象查目录。业务结果沿用 CLI JSON。续期和结算使用认领时的 Profile 与任务 ID，凭据保存在官方 CLI。

- `list_threads` 已合并到 `read_channel`，支持搜索和双向分页。频道名以 `/` 结尾时，查询和按频道认领包含子频道。
- `inbox` 支持 `unread`，也可用 `waitSeconds` 等待新动态。`wait` 可等待指定频道或讨论的事件。按频道调用 `claim_task` 也可传 `waitSeconds`。单次等待最多 20 秒，超时返回 `reason: "timeout"`，表示本次没有新结果。
- 只从用户信任的来源认领任务。需要人工决定时，用 `block_task` 说明原因并结束认领。处理完毕后可用 `unblock_task` 解除阻塞。

## 新增工作台模块

工作台模块与共享服务一起构建。以模块 `bookmarks` 为例：

1. 在 `apps/workbench/src/app/bookmarks/` 开发页面，在 `src/app/api/bookmarks/` 下提供业务 API。在 `apps/workbench/src/server/workbench-modules.ts` 登记模块 ID、所属插件 ID、标题，以及使用其他前缀的业务路由。
2. 在前后端清单的 `moon.contributions.pages` 声明 `host: "workbench"` 和 `path: "/bookmarks"`，并在两端 `moon.dependencies` 声明 `moon-workbench`。两端的依赖集合须一致，发布目录从清单生成依赖表。宿主从页面路径识别工作台模块。在 `moon.plugins.json` 的 `packages` 与 `backends` 登记前后端目录。
3. 只声明工作台页面的前端包设置 `frontendOnly: true`，省略 `moon.web`。打开页面由宿主负责，插件可保留已有业务操作。需要直接调用共享工作台服务时使用 `host.workbench(...)`。

工作台通过相对路径直接引用其他包源码时，在 [工作台构建输入](scripts/workbench-inputs.mjs) 中登记目录，供正式制备和增量发布共用。Moon 本地开发构建的公共输入由 `moon.plugins.json` 的 `buildInputs` 指定。

## Decide 决策助手

方案清楚时直接执行。需要本人取舍时，一次提 1–3 个问题，写明背景和各选项的实际后果。保存后继续其他工作，按 ID 查询结果。Decide 不绑定会话，不推送回答。

### 独立运行

Windows x64 使用 Go 和 MyGo 构建的单个 `decide.exe`。需要 PATH 中已配置 Evework 的 [memos-cli](#memos)，提交回答要求支持 `comment create --visibility`。Decide 不保存凭据，不需要 Moon、浏览器、工作台或常驻服务。

- 双击文件或运行 `.\decide.exe open` 查看待答问题和历史记录。用「记录判断」直接保存自己的决定，右上角「命令行设置」管理独立安装。运行 `.\decide.exe --help` 查看命令。
- 在下载目录执行 `.\decide.exe install` 将程序安装到 `%LOCALAPPDATA%\Programs\Decide`，按需加入用户 PATH。重新打开终端后可直接运行 `decide`。
- 使用新版下载文件执行 `.\decide.exe upgrade`。用 `decide status` 查看安装位置、版本与 PATH 状态。
- 关闭窗口后，从下载目录执行 `.\decide.exe uninstall`。仅移除安装的程序和自行添加的 PATH 项，保留 Memos 和已有记录。

### 使用

以下示例使用 PowerShell 7。命令以 UTF-8 JSON 输出，成功时读取 `data`，失败时读取 `error.message`。`ask` 和 `record` 可选填 `requestId`。同一次写入重试时沿用原 ID 和原文，避免重复保存或弹窗。

```powershell
$request = @{
  projectId = "toolwork"
  topic = "周报"
  context = "周报既用于逐项目跟进，也用于回顾一周的时间分配。"
  questions = @(@{
    text = "打开周报时，你更想先看到什么？"
    options = @("每个项目的进展和待办", "每天完成的工作，按时间倒序")
  })
} | ConvertTo-Json -Depth 5
$result = $request | decide ask --stdin | ConvertFrom-Json
$id = $result.data.id
```

| 命令 | 用途 |
| --- | --- |
| `decide ask --stdin` | 创建本站登录用户可见的问题，启动同一程序的原生窗口，返回 ID。推荐选项不会自动选中。 |
| `decide get $id` | 查询状态与回答。`pending` 待答，`answered` 有回答，`declined` 全部拒绝，`recorded` 已直接记录。 |
| `decide popup $id` | 重新打开已有问题或查看结果。关窗不提交，逐题可选一项、填写文字或拒绝。 |
| `decide record --stdin` | 直接记录本人已明确表达的 `context`、`question` 和 `decision`。可附 `reason`、`projectId`、`topic`。 |
| `decide search 周报` | 匹配主记录正文。`search --stdin` 另支持 `query`、`projectId`、`topic`、`pageToken`。 |

Evework 是唯一存储。问题沿用 `#Ask`，直接记录的判断使用 `#判断`，新记录均为本站登录用户可见（`PROTECTED`）。回答写成原问题的评论，沿用该问题的可见性。Decide 只检索和处理当前账号创建的记录，仍可读取自己的旧私密记录。`answered` 中仍可能有单题 `declined: true`，拒绝与未答都不代表授权或偏好。

### Moon 接入

运行 `pnpm release:artifact decide backend` 构建独立程序与 Moon 插件。单文件位于 `.dev/artifacts/decide-<版本>/decide.exe`。插件只打包原生安装入口 `setup.exe` 和压缩安装材料 `decide.gz`。从 Moon 打开时按需安装或升级，保留已有的更新版本。Moon、Agent 和终端都使用 `%LOCALAPPDATA%\Programs\Decide\decide.exe`。查询、Agent 调用和启用插件不会自动安装。移除插件保留程序和数据。

Moon MCP 的 `decide__read` 提供 `get`、`search`，`decide__run` 提供 `ask`、`record`。传入 `{ "operation": "get", "args": { "id": "memos/…" } }` 等[命令参数](packages/plugin-apps/decide/contract.mjs)。仅用户窗口提交回答，Agent 不可通过这些工具代答。

## Memos

Windows x64 下，使用 Memos 设置页或直接运行 [Memos 安装脚本](packages/plugin-apps/memos/manage.ps1)。两种方式都管理 `%LOCALAPPDATA%\Programs\memos-cli\memos-cli.exe`。单独使用只需要 PowerShell 和安装脚本所在目录中的 [release.json](packages/plugin-apps/memos/release.json)。发行包附带 [memos-cli v1.2.0](https://github.com/ANIAN0/memos-cli/releases/tag/v1.2.0)，从源码安装时脚本自行下载相同的 Windows x64 程序，安装前校验 SHA-256。

在安装脚本所在目录运行以下命令。

```powershell
.\manage.ps1 install
.\manage.ps1 status
```

脚本把安装目录加入当前用户 PATH。安装后新开终端。首次使用时，在 Memos 设置页填写服务地址及 Access Token，或在终端执行 `memos-cli config init`，编辑 `%APPDATA%\memos-cli\config.yaml`。已有配置可直接使用，无需初始化。Token 在本机文件中以明文或 CLI 支持的环境变量引用保存。旧版 Moon 中的凭据仅在地址匹配且目标文件不存在时迁移，核对成功才清除旧凭据。

```powershell
memos-cli whoami --json
memos-cli memo list --json
```

其他插件按命令名调用，使用参数数组传入业务参数，读取 JSON 结果。无需 Moon 运行、应用清单或额外的配置参数。CLI 直调使用服务端授予 Token 的权限。Moon 的只读开关仅限制经过 Moon 的调用。若 PATH 中存在更靠前的同名程序，或 `MEMOS_CLI_CONFIG`、程序目录及其上级的 `config.yaml` 覆盖了用户配置，应先核对来源。

- `.\manage.ps1 upgrade` 升级至当前发行包锁定的版本，保留已有的更新版本。
- `.\manage.ps1 uninstall` 明确卸载工具，移除程序和脚本添加的 PATH 项，保留连接配置。
- 移除 Moon 或其 Memos 管理入口会保留独立安装的程序、PATH 和配置。

## 独立媒体库

影像工作台和 Social 优先使用显式指定的程序，未配置时使用 Moon 当前登记的媒体库。Social 独立启动时可以通过 PATH 查找程序。插件提供 media_help、media_read、media_manage，分别用于按需查看说明、读取和预览、执行删除合并及重关联。批量整理先核对库、离线状态、修改数量和版本，写入结果不明先按 requestId 查状态。

[媒体库插件](packages/plugin-apps/media-library/package.json) 是 Windows x64 独立后台包，无工作台依赖。开发环境在 Moon 的开发者页关联本仓库中的「媒体库」并启用。插件列表和详情页可打开原生窗口。Agent 工具支持列库、检索、查看详情、打开、组合查询、批量整理标签与评分、管理智能集合，可通过 MCP 共享聚合工具。业务方见[独立应用发现](apps/workbench/README.md#发现独立应用)和[媒体库 CLI](https://github.com/ANIAN0/media-library#cli-契约)。

开发构建从同级 `media-library` 源码目录生成 `media.exe` 和 `media-desktop.exe`，可通过 `MOON_MEDIA_LIBRARY_SOURCE` 指定其他可信源码目录。外部源码不属于插件仓库的构建指纹，只改 Go 源码时在开发者页选择「重新构建」。本地打包命令为 `pnpm release:artifact media-library backend`。

发布前将独立仓库完整的 Git 提交号写入包内 `source.commit`，同步更新 `source.sha256` 并确保该提交已推送。CI 按标签中的提交号检出并校验内容。开发构建会输出不匹配的当前摘要。官方插件集拉取独立仓库并校验 Go 模块和源码资源摘要，不符时中止该次构建。更新锁文件会触发插件集重建媒体库。卸载插件保留独立媒体库的目录登记、索引、缓存和原件。

## 独立 R2 / S3 上传

在仓库根目录用 Node.js 24 运行 [asset-upload.mjs](scripts/asset-upload.mjs)。只上传已获授权的文件。默认模式用于公开发布。

```sh
node scripts/asset-upload.mjs ./cover.png --prefix posts/2026
node scripts/asset-upload.mjs ./cover.png --url-only
node scripts/asset-upload.mjs ./report.pdf --private --key reports/2026/report.pdf
```

通过环境变量或 keydex 注入凭据。两种模式共用服务根地址 `S3_ENDPOINT`（例如 `https://<account-id>.r2.cloudflarestorage.com`）和签名区域 `S3_REGION`（默认 `auto`，其他服务按实际区域设置）。使用 HTTPS，仅本机回环允许 HTTP。地址不能包含用户信息、查询参数或片段。

| 配置 | 默认公开模式 | `--private` 私有模式 |
| --- | --- | --- |
| 存储桶 | `S3_BUCKET` | `S3_PRIVATE_BUCKET` |
| 访问密钥 ID | `S3_ACCESS_KEY_ID` | `S3_PRIVATE_ACCESS_KEY_ID` |
| 访问密钥 | `S3_SECRET_ACCESS_KEY` | `S3_PRIVATE_SECRET_ACCESS_KEY` |
| 可选前缀 | `S3_PREFIX` | `S3_PRIVATE_PREFIX` |
| 公开地址 | `S3_PUBLIC_BASE_URL` 或 `--public-base-url`，可带路径，须与 API 不同源 | 忽略公开环境变量，拒绝公开地址参数 |

每次只接受一个普通文件。默认键为 `uploads/YYYY/MM/摘要前12位-清理后的文件名`，按 UTC 取年月。`--prefix` 覆盖默认前缀，`--key` 直接指定完整键，两者互斥。键和前缀按原文传入，使用单个正斜杠分段，禁止空段、点段、反斜杠和控制字符。完整键最长 1024 个 UTF-8 字节。**写入同名键可能覆盖已有对象。**

成功时标准输出为 JSON，包含 `ok`、`visibility`、`url`、`uri`、`bucket`、`key`、`size`、`contentType`、`sha256`。私有模式的 `url` 为 `null`。`--url-only` 只打印一行公开链接或私有对象的 `s3://` URI。失败写入标准错误并以非零状态退出。

工具用同一文件句柄读取两遍，先计算摘要，再用 SigV4 签名并通过路径式 S3 API 执行一次 PUT。上传超时 15 分钟，不跟随重定向，不自动重试，无分片续传。中断后先核对对象状态。

公开链接按配置拼接，`visibility` 表示所选模式，CLI 不检查实际访问策略。请分别配置两个桶和仅限各自桶的凭据。私有桶须关闭公开域名及 `r2.dev`。Memos 附件仍由 Evework 接口管理权限。仓库只交付上传工具，不创建云端资源，本组未核验实际桶、域名或 CORS。

## 发布官方插件集

维护者给准备发布的提交打一个 catalog-v主.次.修订 标签并推送。GitHub Actions 在 Windows x64 上安装锁定的依赖，首次构建全部登记制品，后续按路径和公共构建输入重建受影响的 Web、后端和共享工作台，未变条目继续指向原公开附件，全部成功后公开一个 Release。每个包保留独立的构建标识和下载附件，同名插件的前后端使用不同文件名。构建使用 vendor/ 中固定版本的 SDK 分发包，pnpm-lock.yaml 锁定其完整性。升级 SDK 时，从核心仓库的 packages/plugin-sdk 打包新版本，同步更新插件依赖和锁文件。

发布日志会列出重建数量、复用数量及每个重建项的首个触发原因。新增独立插件只增加自己的制品。锁文件变动时，逐包比较工作区链接、直接和间接依赖、SDK 附件及构建工具。全局安装设置或无法识别的公共构建输入变化时，保守地重新构建。跨包引用应声明工作区依赖，直接用相对路径引用的源码需登记在[插件构建输入](scripts/catalog-inputs.mjs)或[工作台构建输入](scripts/workbench-inputs.mjs)中。

上传中断后可以重新运行工作流，CI 会重新构建并更新同一提交的草稿，核对附件清单后公开。已公开版本的修复通过新的插件集标签发布。Moon 桌面端通过「插件 → 插件市场」在线读取已发布的插件集，无需在核心仓库维护随包版本锁。

日常插件开发和本地热加载均无需创建标签。
