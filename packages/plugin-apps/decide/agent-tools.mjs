import { businessTools } from "../../plugin-app-kit/src/business-tools.mjs"
import { formatToolResult } from "../../plugin-app-kit/src/tools.mjs"
import { askInput, getInput, recordInput, searchInput } from "./contract.mjs"

function command(name, description, input, select = data => data) {
  return {
    description, input,
    async execute(run, args, signal) {
      return formatToolResult(select(await run(name, args, signal)), { maxChars: 512 * 1024 })
    },
  }
}

// Only return the details the caller needs. Search results link to the full
// record, without repeating every option or the contents of unrelated replies.
function summary({ id, status, createdAt, prompt, record }) {
  const { projectId, topic } = prompt ?? record
  return { id, status, createdAt, projectId, topic,
    questions: prompt?.questions.map(q => q.text) ?? [record.question] }
}

export const agentTools = businessTools({
  id: "decide",
  label: "决策助手",
  guide: {
    read: "先检索同一项目的判断，按 ID 核对适用条件。仅在条件相同、选择多次一致、可撤销且无需额外授权时沿用，交付时简述依据。按需查询，不轮询。拒绝和未回答均不代表授权或偏好。",
    run: "方案清晰时直接执行。仅在需要本人取舍时提问，一次最多三问，不拆批追问。发出后继续其他工作。仅记录本人明确表达过的判断。新问题、回答和判断对 Evework 本站登录用户可见，禁止记录凭据、完整会话或推测。",
  },
  groups: {
    read: ["read", "检索记录、查询判断与回答", {
      get: command("get", "按 ID 核对背景、问题和结果。pending 待答，answered 已回答，declined 全部拒绝，recorded 已记录。逐题检查 declined，拒绝后不追问。", getInput),
      search: command("search", "按项目、专题或主记录关键词查找记录摘要。返回 nextPageToken 时可继续翻页，按 id 用 get 查看原文与答案。", searchInput,
        data => ({ ...data, items: data.items.map(summary) })),
    }],
    run: ["write", "提问或记录本人已做的判断", {
      ask: command("ask", "提供简短背景和 1–3 个具体问题。各选项说明实际后果。窗口自带拒绝回答。保存后立即返回 id，不等待或推送回答。", askInput),
      record: command("record", "直接记录本人在对话中明确作出的判断，不弹窗。不得代答、补写推测或重复记录已提交的问答。", recordInput),
    }],
  },
})
