import { businessTools, combineTools } from "@moon/plugin-app-kit/business-tools.mjs"
import { agentTools } from "./agent-tools.mjs"
import { monitorOperations } from "./contract.mjs"

export const business = combineTools(businessTools({
  id: "resource-monitor",
  label: "桌面浮窗",
  operations: monitorOperations,
  guide: {
    read: "先查询角色或偏好。剪贴板可能含隐私信息，仅在明确需要时使用。",
    run: "删除常用文本先核对 ID。",
  },
  groups: {
    characters: [
      "read",
      "角色目录和预览",
      {
        character_list: "characterList",
        character_media: {
          target: "characterMedia",
          maxChars: 3 * 1024 * 1024,
        },
      },
    ],
    appearance: [
      "write",
      "切换角色",
      {
        character_apply: "characterApply",
      },
    ],
    preferences: [
      "read",
      "读取浮窗偏好",
      {
        prefs_get: "prefsGet",
      },
    ],
    configure: [
      "write",
      "设置浮窗行为和剪贴板偏好",
      {
        prefs_patch: "prefsPatch",
      },
    ],
    snippets: [
      "read",
      "检索常用文本",
      {
        snippet_list: "snippetList",
      },
    ],
    edit_snippets: [
      "write",
      "保存常用文本",
      {
        snippet_save: "snippetSave",
      },
    ],
    delete_snippet: [
      "write",
      "删除常用文本",
      {
        snippet_delete: "snippetDelete",
      },
    ],
    clipboard: [
      "read",
      "读取本机剪贴板历史，可能包含敏感信息",
      {
        clipboard_local_list: "clipboardLocalList",
      },
    ],
    clear_clipboard: [
      "write",
      "清空本地剪贴板历史",
      {
        clipboard_local_clear: "clipboardLocalClear",
      },
    ],
  },
}), agentTools)
