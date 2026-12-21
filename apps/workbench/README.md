# Moon 共享工作台（`@moon/workbench`）

工作台可以单独启动，也可以由 Moon 托管。独立运行时显示全部内置模块，Social 另需运行其服务。连接 Moon 或由 Moon 托管时只显示已启用的模块。独立进程由启动者管理，托管进程随宿主退出。

- 本机浏览器直接打开即可，无需密钥。仅在可信的个人设备上运行，保持回环监听。工作台校验 Host 和请求来源，写操作要求同源或有效的本机服务凭据。Moon 专属操作仍须从 Moon 打开并通过独立 RPC 鉴权。
- Moon 0.3.25 起，在「插件 → 开发者」添加可信插件仓库，在「工作台开发服务」点击「启动托管」。所有会话共用一个实例，直接读写 Moon 当前数据。停止托管、关闭开发者模式或退出 Moon 时回收进程。
- 手动启动仍可用。在插件仓库运行 `pnpm --filter @moon/workbench dev`，打开 `http://127.0.0.1:19831`。如需宿主能力，在 Moon「插件」中开启「开发者模式」，进入「开发者 → 工作台开发服务」连接该地址。实例 ID 和密钥由程序自动管理，断开连接不停止工作台。
- 开发服务默认读取同级 `nianagent/.dev/moon/bootstrap.json` 指向的数据集。找不到时使用插件仓库自己的开发数据。自定义数据目录可用 `MOON_DATA_DIR` 指定，连接时须与 Moon 一致。
- 正式启动（已构建）运行 `pnpm --filter @moon/workbench start`，浏览器打开 `http://127.0.0.1:19830`。
- 类型与代码检查：`pnpm --filter @moon/workbench typecheck`、`pnpm --filter @moon/workbench lint`
- 页面入口位于 `src/app/`，模块登记位于 `src/server/workbench-modules.ts`，正式产物由 `prepare-standalone.mjs` 打包为本机 standalone 归档。

笔记仅使用当前数据格式，数据库位于笔记数据目录的 `v4/workbench.db`。首次使用创建空库，旧目录不会导入。程序回退要求目标构建支持相同的数据版本。

## 本机增量构建

在已安装依赖的插件仓库运行 `pnpm --filter @moon/workbench build:local`。它包含当前工作区的未提交改动，构建前应核对范围。首次安装依赖或锁文件变化时，在仓库根目录执行 `pnpm install --frozen-lockfile`。工作台还直接引用其他应用源码，需要完整的工作区依赖。

命令沿用 Next.js 生产构建和类型检查，按阶段输出耗时。保留 `apps/workbench/.next/cache` 和仓库根目录的 `.dev/workbench-cache`。运行依赖按锁文件、工作区配置、共享包内容、部署参数和工具环境区分。可在没有构建运行时清理旧缓存。同一仓库的本机请求排队，源码和依赖相同时复用上次产物。排队或打包期间源码改变会中止。不要同时运行另一套生产构建命令。

输出为 `.dev/releases/local/moon-workbench-<构建ID>/`。正式更新先停止开发托管，在插件仓库按下列步骤操作。默认构建和查看计划都不会投递。

1. `pnpm --filter @moon/workbench build:local --plan "<Moon 数据目录绝对路径>"` 显示当前提交、未提交变更、当前构建 ID 和源码指纹。核对范围，包含共享输入和未跟踪文件。
2. 仅在明确授权正式更新后执行 `pnpm --filter @moon/workbench build:local --publish "<Moon 数据目录绝对路径>" <当前构建ID> <源码指纹>`。命令复制完整目录至目标盘，最后原子提交投递标记。Moon 0.3.25 起在应用时再次检查正式版本，版本已变化时拒绝覆盖。
3. 按输出的投递 ID 查看数据目录下 `plugin-packages/.receipts/<投递ID>.json` 和 `plugin-packages/moon-workbench/current.json`。收到 done 且构建号一致才算更新完成。失败后重新核对计划。独立插件后台沿用各自的制品流程。

对外发布仍使用 `build` 和插件集流程，保留干净提交检查、归档及发布坐标。

## 发现独立应用

服务端统一使用 [resolveApplication](src/server/applications.ts)。传入稳定的插件 ID。实际调用前重新发现，避免长期保存旧构建路径。

```ts
import { resolveApplication } from "@/server/applications"

const media = await resolveApplication("media-library")
if (media?.protocolVersion === 1 && media.capabilities.includes("thumbnail")) {
  // 使用 media.executable 和独立 argv 调用 thumbnail --stdin --json。
}
```

返回 `{id, executable, buildId, version, protocolVersion, capabilities, source}`。未登记或未启用返回 `null`。文件损坏、路径失效或版本探测失败抛出 `application_unavailable`，可在业务边界提示用户修复并保留其他功能。相同构建的并发调用共享版本探测。只把所需能力与业务结果传给浏览器，禁止从 HTTP 参数接受可执行路径或任意命令。

- Moon 托管或连接中使用当前启用的插件。工作台独立运行时可以继续读取同一数据目录的最后生效构建，也可通过 `MOON_APPLICATION_MEDIA_LIBRARY` 指定独立安装的 `media.exe` 绝对路径。独立程序优先，构建 ID 为 `null`。其他应用环境变量按 ID 转大写、连字符改下划线。
- 其他本机 Node 后端可以从 `@moon/workbench-shared/native-applications.mjs` 导入同名函数，第二个参数传 `{ directory, managed }`，分别为可信的插件数据根目录和是否受 Moon 管理。工作台模块直接使用上面的服务端封装。

## 本地会话事件

外部 hook 可将一条 JSON 事件写入 `node scripts/session-hook.mjs` 的标准输入（在插件仓库根目录执行）。调用进程通过环境变量传入本机工作台的 `MOON_WORKBENCH_LINK_TOKEN` 和 `MOON_WORKBENCH_PORT`（默认 19830）。不要把令牌写入项目文件或命令行参数。适配器只连接本机，禁止跟随重定向。

```json
{"source":"codex","nativeId":"380b1522-cfc3-4685-8c26-459edead5040","event":"turn.started"}
```

同一轮结束时发送相同来源及 ID 的 `turn.completed` 或 `turn.failed`。支持带 ISO 时间的 `timestamp`，过期或重复事件返回 `accepted=false`。无文件记录在 60 秒无新信号后由下一轮轮询置为空闲。没有接入 hook 时继续使用原有文件解析。

## 验证裁剪后的工作台

在本目录运行 `pnpm exec next build` 后执行 `node prepare-standalone.mjs --verify-only`。该命令在临时目录制备运行文件并执行冷启动测试，不生成发布归档。正式打包沿用原有流程，冷启动测试仅在验证模式执行。
