# Moon 官方插件

本仓库维护 Moon 官方插件源码，以及供多个插件共用的 Next.js 工作台。Node.js 和 pnpm 版本见根目录 package.json。

## 开发一个插件

```sh
pnpm install --frozen-lockfile
pnpm --filter moon-example-note dev:web
```

在 Moon 插件页关联仓库根目录，选择「短记录」。可以一次勾选多个插件，前后端同名的插件在列表中只占一项。组合开发须先在对应的两个包目录运行各自的构建，再在 Moon 中关联；只开发一端也可直接关联其子目录。Web 子包在 plugins/ 下，独立后端在 packages/plugin-apps/ 下。开发后端时可关联对应子目录并运行其 build:app。工作台源码在 apps/workbench/。

本地需要验证完整安装包时，运行 `pnpm release:artifact example-note` 或 `pnpm release:artifact agents-md backend`。命令从当前源码构建单个包，输出归档路径；解压后可从 Moon 插件页安装。

## 发布官方插件集

维护者给准备发布的提交打一个 catalog-v主.次.修订 标签并推送。GitHub Actions 在 Windows x64 上安装锁定的依赖，首次构建全部登记制品，后续按路径和公共构建输入重建受影响的 Web、后端和共享工作台，未变条目继续指向原公开附件，全部成功后公开一个 Release。每个包保留独立的构建标识和下载附件，同名插件的前后端使用不同文件名。构建使用 vendor/ 中固定版本的 SDK 分发包，pnpm-lock.yaml 锁定其完整性。升级 SDK 时，从核心仓库的 packages/plugin-sdk 打包新版本，同步更新插件依赖和锁文件。

上传中断后可以重新运行工作流，CI 会重新构建并更新同一提交的草稿，核对附件清单后公开。已公开版本的修复通过新的插件集标签发布。

核心维护者可在核心仓库运行以下命令，从已发布的插件集更新 official-plugin-releases.json，再审查锁文件差异。新加入的插件默认不随桌面应用分发。

```sh
node scripts/adopt-plugin-catalog.mjs catalog-v1.0.0
```

日常插件开发和本地热加载均无需创建标签。
