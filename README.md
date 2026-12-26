# Moon 官方插件

本仓库维护 Moon 官方插件源码，以及供多个插件共用的 Next.js 工作台。Node.js 和 pnpm 版本见根目录 package.json。

## 开发一个插件

开发前先读 [Moon 插件开发规范的「应用开发选型」](https://github.com/ANIAN0/nianagent/blob/main/docs/plugin-spec.md#应用开发选型)。本地同时检出两个仓库时，见 `../nianagent/docs/plugin-spec.md`。

```sh
pnpm install --frozen-lockfile
pnpm --filter @moon/workbench dev
```

在 Moon「插件」开启「开发者模式」，进入「开发者 → 添加仓库」，选择受信任的仓库或单个子包目录并关联插件。在「开发者 → 工作台开发服务」点击「启动托管」可使用当前 Moon 数据目录，多个会话共用同一实例。也可手动连接已启动的工作台。Moon 按需执行独立后台的 `build:app` 和宿主页面的 `build:web`，也可在插件条目中选择「重新构建」。

Board、AGENTS.md、项目管理和 Git 仓库通过 `POST /api/{模块}/{操作}` 直接使用工作台业务 API，复用 `packages/plugin-apps/` 中的实现与数据格式。系统目录选择器和 Moon MCP 管理通过单独授权的 `/api/plugins/` 调用宿主。独立启动和本机授权见[工作台说明](apps/workbench/README.md)。

本地需要验证完整安装包时，运行 `pnpm release:artifact board` 或 `pnpm release:artifact project-manager backend`。命令从当前源码构建单个包，输出归档路径；解压后可从 Moon 插件页安装。

## 新增工作台模块

工作台模块与共享服务一起构建。以模块 `bookmarks` 为例：

1. 在 `apps/workbench/src/app/bookmarks/` 开发页面，在 `src/app/api/bookmarks/` 下提供业务 API。在 `apps/workbench/src/server/workbench-modules.ts` 登记模块 ID、所属插件 ID、标题，以及使用其他前缀的业务路由。
2. 在前后端清单的 `moon.contributions.pages` 声明 `host: "workbench"` 和 `path: "/bookmarks"`，并在两端 `moon.dependencies` 声明 `moon-workbench`。两端的依赖集合须一致，发布目录从清单生成依赖表。宿主从页面路径识别工作台模块。在 `moon.plugins.json` 的 `packages` 与 `backends` 登记前后端目录。
3. 只声明工作台页面的前端包设置 `frontendOnly: true`，省略 `moon.web`。打开页面由宿主负责，插件可保留已有业务操作。需要直接调用共享工作台服务时使用 `host.workbench(...)`。

工作台通过相对路径直接引用其他包源码时，在 [工作台构建输入](scripts/workbench-inputs.mjs) 中登记目录，供正式制备和增量发布共用。Moon 本地开发构建的公共输入由 `moon.plugins.json` 的 `buildInputs` 指定。

## 独立媒体库

影像工作台和 Social 优先使用显式指定的程序，未配置时使用 Moon 当前登记的媒体库。Social 独立启动时可以通过 PATH 查找程序。插件提供 media_help、media_read、media_manage，分别用于按需查看说明、读取和预览、执行删除合并及重关联。批量整理先核对库、离线状态、修改数量和版本，写入结果不明先按 requestId 查状态。

[媒体库插件](packages/plugin-apps/media-library/package.json) 是 Windows x64 独立后台包，无工作台依赖。开发环境在 Moon 的开发者页关联本仓库中的「媒体库」并启用。插件列表和详情页可打开原生窗口。Agent 工具支持列库、检索、查看详情、打开、组合查询、批量整理标签与评分、管理智能集合，可通过 MCP 共享聚合工具。业务方见[独立应用发现](apps/workbench/README.md#发现独立应用)和[媒体库 CLI](https://github.com/ANIAN0/media-library#cli-契约)。

开发构建从同级 `media-library` 源码目录生成 `media.exe` 和 `media-desktop.exe`，可通过 `MOON_MEDIA_LIBRARY_SOURCE` 指定其他可信源码目录。外部源码不属于插件仓库的构建指纹，只改 Go 源码时在开发者页选择「重新构建」。本地打包命令为 `pnpm release:artifact media-library backend`。

发布前将独立仓库完整的 Git 提交号写入包内 `source.commit`，同步更新 `source.sha256` 并确保该提交已推送。CI 按标签中的提交号检出并校验内容。开发构建会输出不匹配的当前摘要。官方插件集拉取独立仓库并校验 Go 模块和源码资源摘要，不符时中止该次构建。更新锁文件会触发插件集重建媒体库。卸载插件保留独立媒体库的目录登记、索引、缓存和原件。

## 发布官方插件集

维护者给准备发布的提交打一个 catalog-v主.次.修订 标签并推送。GitHub Actions 在 Windows x64 上安装锁定的依赖，首次构建全部登记制品，后续按路径和公共构建输入重建受影响的 Web、后端和共享工作台，未变条目继续指向原公开附件，全部成功后公开一个 Release。每个包保留独立的构建标识和下载附件，同名插件的前后端使用不同文件名。构建使用 vendor/ 中固定版本的 SDK 分发包，pnpm-lock.yaml 锁定其完整性。升级 SDK 时，从核心仓库的 packages/plugin-sdk 打包新版本，同步更新插件依赖和锁文件。

上传中断后可以重新运行工作流，CI 会重新构建并更新同一提交的草稿，核对附件清单后公开。已公开版本的修复通过新的插件集标签发布。Moon 桌面端通过「插件 → 插件市场」在线读取已发布的插件集，无需在核心仓库维护随包版本锁。

日常插件开发和本地热加载均无需创建标签。
