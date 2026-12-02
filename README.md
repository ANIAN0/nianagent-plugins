# Moon 官方插件

这里维护可独立构建和发布的 Moon 插件。开发使用 Node.js 24 和仓库声明的 pnpm 版本。公开的 SDK 可直接下载，发布制品使用具备仓库写入权限的 GitHub CLI。

```sh
node scripts/fetch-sdk.mjs
pnpm install --frozen-lockfile
pnpm --filter moon-example-note dev:web
```

在 Moon 的插件页关联仓库根目录，再选择「短记录」。插件发布从干净的发布提交执行。

```sh
pnpm --filter moon-example-note build:web
pnpm release:artifact example-note
```

Web 制品使用 `build:web`。后端源码位于 `packages/plugin-apps/<插件 ID>`。以 AGENTS.md 管理为例，先执行 `pnpm --filter @moon/agents-md-app build:app`，再执行 `pnpm release:artifact agents-md backend`。在 Moon 中可直接关联相应后台子包目录。共享工作台使用 `pnpm --filter @moon/workbench build`，它的标签还包含平台和架构。

构建制品和对应的 JSON 清单位于 `.dev/releases`。发布者在对应 GitHub Release 同时上传两份文件，插件标签为 `<插件 ID>-v<版本>`。Moon 可以从完整解压目录安装或经 `.inbox` 投递。SDK 的固定下载位置在 `moon-sdk.json`。
