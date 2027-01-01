const object = (properties, required = Object.keys(properties)) => ({
  type: "object", properties, required, additionalProperties: false,
})
const text = (maxLength, description, pattern = "^(?=[\\s\\S]*\\S)[^\\x00]+$") => ({
  type: "string", minLength: 1, maxLength, pattern, description,
})
const line = (max, description) => text(max, description, "^(?=.*\\S)[^\\r\\n\\x00]+$")
const tag = (description) => text(80, description, "^[^\\s#/\\x00-\\x1f]+(?:/[^\\s#/\\x00-\\x1f]+)*$")
const index = { type: "integer", minimum: 1, maximum: 6 }
const question = object({
  text: line(300, "一件需要本人取舍的事。"),
  options: {
    type: "array", minItems: 2, maxItems: 6, uniqueItems: true,
    items: line(240, "具体选项。可省略整个 options，仅接受文字回复。"),
  },
  recommended: { ...index, description: "推荐选项序号，从 1 开始，不替用户选择。" },
  reason: line(300, "推荐理由。"),
}, ["text"])
const id = text(96, "创建返回的 id，格式为 memos/…", "^memos/[A-Za-z0-9_-]+$")
const source = {
  context: text(1600, "判断所需的简短背景和适用条件，不含凭据或完整对话。"),
  topic: tag("专题名称，不带 #专题/。"),
  projectId: tag("已有的项目 ID。"),
  requestId: text(64, "可选。重试同一次写入时沿用，不能复用于其他内容。", "^[A-Za-z0-9_-]{8,64}$"),
}
export const askInput = object({
  ...source,
  questions: { type: "array", minItems: 1, maxItems: 3, items: question },
}, ["context", "questions"])
export const getInput = object({ id })
export const recordInput = object({
  ...source,
  question: line(300, "当时需要判断的具体问题。"),
  decision: text(2000, "本人明确表达过的判断。"),
  reason: text(2000, "本人说明的原因，未说明时省略。"),
}, ["context", "question", "decision"])
export const searchInput = object({
  projectId: source.projectId,
  topic: source.topic,
  query: line(300, "主记录中的关键词。"),
  pageToken: text(2048, "下一页游标。"),
}, [])
