## Moon 应用与插件

开发或修改插件、共享工作台前，先读 [Moon 插件开发规范](../nianagent/docs/plugin-spec.md#应用开发选型) 的「应用开发选型」，再按任务查阅对应契约。没有同级核心仓库时，读[核心仓库中的规范](https://github.com/ANIAN0/nianagent/blob/main/docs/plugin-spec.md)。

目录、构建和发布流程见本仓库 [README](README.md)。修改共享工作台时同时遵循 [工作台开发指引](apps/workbench/AGENTS.md)。

日常调试默认复用 Moon「开发者 → 工作台开发服务」中的共享实例，不为单个会话重复启动、停止或重建共享工作台。托管使用当前 Moon 数据，未经授权不要切换正式环境或写入正式数据。独立后台按需单独构建。

本机工作台统一使用 `pnpm --filter @moon/workbench build:local`。默认只生成目录。正式更新先用 `--plan` 核对当前提交和全部工作区变更，范围与用户明确授权一致后再用 `--publish` 投递，核对回执及当前版本。不要手动绕过排队和基线检查。详见[工作台说明](apps/workbench/README.md#本机增量构建)。
