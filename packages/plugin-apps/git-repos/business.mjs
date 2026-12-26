import { businessTools } from "@moon/plugin-app-kit/business-tools.mjs"
import { gitReposOperations } from "./contract.mjs"

export const business = businessTools({
  id: "git-repos",
  label: "Git 仓库",
  operations: gitReposOperations,
  respectReadOnly: true,
  guide: {
    read: "先从 status 查询根目录、仓库、后台任务和版本。",
    run: "拉取前检查上游，使用返回的 checkId。移除仅影响索引。",
  },
  groups: {
    index: [
      "read",
      "查询索引和任务进度",
      {
        status: "status",
      },
    ],
    updates: [
      "write",
      "检查上游并更新检查记录",
      {
        check_updates: "checkUpdates",
        check_all_updates: "checkAllUpdates",
      },
    ],
    pull: [
      "write",
      "快进更新当前分支",
      {
        pull_updates: "pullUpdates",
      },
    ],
    tasks: [
      "write",
      "后台克隆、关联项目及取消任务",
      {
        start_clone: "startClone",
        cancel_task: "cancelTask",
      },
    ],
    metadata: [
      "write",
      "更新标签、备注和项目关联（projectId）",
      {
        update_repo: "updateRepo",
      },
    ],
    remove: [
      "write",
      "移除根目录或仓库索引",
      {
        remove_root: "removeRoot",
        remove_repo: "removeRepo",
      },
    ],
  },
})
