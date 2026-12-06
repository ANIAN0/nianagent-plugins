# Moon 共享工作台（`@moon/workbench`）

Moon 笔记（`/notes`）、Skill（`/skills`）与会话工作台（`/sessions`）共用的本地 Next.js 工作台应用。整体开发与发布流程见仓库根目录 [README.md](../../README.md)。

- 开发启动（默认监听 `http://127.0.0.1:19830`）：`pnpm --filter @moon/workbench dev`
- 类型与代码检查：`pnpm --filter @moon/workbench typecheck`、`pnpm --filter @moon/workbench lint`
- 页面入口位于 `src/app/`，模块登记位于 `src/server/workbench-modules.ts`，正式产物由 `prepare-standalone.mjs` 打包为本机 standalone 归档。
