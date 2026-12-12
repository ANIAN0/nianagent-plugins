# Moon 共享工作台（`@moon/workbench`）

Moon 笔记（`/notes`）、Skill（`/skills`）与会话工作台（`/sessions`）共用的本地 Next.js 工作台应用。整体开发与发布流程见仓库根目录 [README.md](../../README.md)。

- 开发启动（默认监听 `http://127.0.0.1:19830`）：`pnpm --filter @moon/workbench dev`
- 类型与代码检查：`pnpm --filter @moon/workbench typecheck`、`pnpm --filter @moon/workbench lint`
- 页面入口位于 `src/app/`，模块登记位于 `src/server/workbench-modules.ts`，正式产物由 `prepare-standalone.mjs` 打包为本机 standalone 归档。

## 本地会话事件

外部 hook 可将一条 JSON 事件写入 `node scripts/session-hook.mjs` 的标准输入（在插件仓库根目录执行）。调用进程通过环境变量传入本机工作台的 `MOON_WORKBENCH_LINK_TOKEN` 和 `MOON_WORKBENCH_PORT`（默认 19830）。不要把令牌写入项目文件或命令行参数。适配器只连接本机，禁止跟随重定向。

```json
{"source":"codex","nativeId":"380b1522-cfc3-4685-8c26-459edead5040","event":"turn.started"}
```

同一轮结束时发送相同来源及 ID 的 `turn.completed` 或 `turn.failed`。支持带 ISO 时间的 `timestamp`，过期或重复事件返回 `accepted=false`。无文件记录在 60 秒无新信号后由下一轮轮询置为空闲。没有接入 hook 时继续使用原有文件解析。

## 验证裁剪后的工作台

在本目录运行 `pnpm exec next build` 后执行 `node prepare-standalone.mjs --verify-only`。该命令在临时目录制备运行文件并执行冷启动测试，不生成发布归档。正式打包沿用原有流程，冷启动测试仅在验证模式执行。
