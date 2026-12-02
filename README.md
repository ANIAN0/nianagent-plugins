# Moon 官方插件

这里维护可独立构建和发布的 Moon 插件。使用 Node.js 24、仓库声明的 pnpm 版本以及具备本仓库读取权限的 GitHub CLI。

```sh
pnpm sdk:fetch
pnpm install --frozen-lockfile
pnpm --filter moon-example-note dev:web
```

在 Moon 的插件页关联仓库根目录，再选择「短记录」。插件发布从干净的发布提交执行。

```sh
pnpm --filter moon-example-note build:web
pnpm release:artifact example-note
```

构建制品和对应的 JSON 清单位于 `.dev/releases`。发布者在对应 GitHub Release 同时上传两份文件，标签为 `<插件 ID>-v<版本>`。Moon 可以从完整解压目录安装或经 `.inbox` 投递。SDK 的固定下载位置在 `moon-sdk.json`。
