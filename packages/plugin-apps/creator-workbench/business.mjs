import { businessTools, workbenchCommand } from "@moon/plugin-app-kit/business-tools.mjs"
import { schema } from "@moon/plugin-app-kit/tools.mjs"

const text = { type: "string" }
const location = { rootId: text, path: text }
const node = { ...location, id: text, post: { type: "boolean" } }
function call(method, command, description, properties) {
  return workbenchCommand(
    description,
    schema.object(properties, Object.keys(properties)),
    (args) => ({
      path: "/api/creator/" + command,
      method,
      ...(command === "root" && { project: (data) => ({ root: data }) }),
      ...(method === "GET" ? { query: args } : { body: args }),
    })
  )
}

export const business = businessTools({
  id: "creator-workbench",
  label: "创作空间管理",
  guide: {
    read: "仅查当前空间用 root，需要节点 ID 用 tree。路径相对空间根目录。保存单个目录的规则前用 rules 核对该目录的 revision。",
    run: "切换空间会影响当前工作台。",
  },
  groups: {
    workspace_read: [
      "read",
      "空间、目录和规则",
      {
        root: call("GET", "root", "读取当前创作根目录。", {}),
        image: workbenchCommand(
          "按空间根 ID 与图片相对路径读取作品图片。",
          schema.object(location, ["rootId", "path"]),
          (query) => ({ path: "/api/creator/file", method: "GET", query, binary: true })
        ),
        tree: call("GET", "tree", "读取目录树和节点 ID。", { rootId: text }),
        rules: call("GET", "rules", "读取目录规范和版本。", location),
        validate: call("POST", "validate", "检查目录或作品身份是否变化。", node),
      },
    ],
    workspace_select: [
      "write",
      "切换创作根",
      {
        select_root: call(
          "POST",
          "root",
          "按本机绝对路径切换空间，previous 为旧 rootId，首次空串。",
          { path: text, previous: text }
        ),
      },
    ],
    workspace_edit: [
      "write",
      "保存规范或变更目录",
      {
        save_rules: call("PUT", "rules", "按目录 ID 及版本完整保存规则。", {
          ...location,
          id: text,
          text,
          revision: text,
        }),
        folders: call(
          "POST",
          "folders",
          "创建、移动或重命名目录。target 为新相对路径，parentId 为目标父目录 ID。",
          {
            ...node,
            target: text,
            parentId: text,
            action: { ...text, enum: ["create", "move", "rename"] },
          }
        ),
      },
    ],
    workspace_open: [
      "write",
      "打开系统目录",
      {
        open: call("POST", "open", "在本机文件管理器打开空间内目录。", location),
      },
    ],
  },
})
