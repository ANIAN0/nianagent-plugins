import { createCommandTools } from "@moon/plugin-app-kit/command-tools.mjs"
import { declareOperationTools } from "@moon/plugin-app-kit/named-tools.mjs"

const TARGET_LANGS = ["auto", "zh-Hans", "en", "ja", "ko", "fr", "de", "es", "ru"]

const rawTools = declareOperationTools("service", [
  {
    name: "moon_ext__selection-translate__translate",
    sharedName: "translate",
    target: "testTranslate",
    label: "翻译文本",
    description:
      "将指定文本发送到已配置的翻译服务，可能产生费用。返回译文、目标语言与渠道。省略 targetLang 时使用当前配置。",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", pattern: "\\S", minLength: 1, maxLength: 10000 },
        targetLang: { type: "string", enum: TARGET_LANGS },
      },
      required: ["text"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "moon_ext__selection-translate__translate_image",
    sharedName: "translate_image",
    target: "translateImage",
    label: "图片翻译",
    description:
      "按配置使用视觉模型、UmiOCR 或 RapidOCR 识别并翻译 PNG，可能向外部服务发送图片并产生费用。Windows OCR 依赖桌面截取，需另传识别文字 text。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["imageBase64"],
      properties: {
        imageBase64: {
          type: "string",
          pattern: "^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$",
          maxLength: 8000000,
        },
        text: { type: "string", maxLength: 10000 },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "moon_ext__selection-translate__history",
    sharedName: "history",
    target: "getHistory",
    label: "读取本机翻译历史，可能包含私人文本",
    description: "读取本机翻译历史，可能包含私人文本。",
    annotations: { readOnlyHint: true, destructiveHint: false },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "moon_ext__selection-translate__clear_history",
    sharedName: "clear_history",
    target: "clearHistory",
    label: "清空本机翻译历史",
    description: "清空本机翻译历史。",
    annotations: { readOnlyHint: false, destructiveHint: true },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "moon_ext__selection-translate__preferences",
    sharedName: "preferences",
    target: "getPreferences",
    label: "读取渠道、目标语言和 OCR 偏好，不返回密钥或服务地址",
    description: "读取渠道、目标语言和 OCR 偏好，不返回密钥或服务地址。",
    annotations: { readOnlyHint: true, destructiveHint: false },
    project: publicPreferences,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "moon_ext__selection-translate__configure",
    sharedName: "configure",
    target: "savePreferences",
    label: "按当前 revision 更新翻译偏好和历史记录设置",
    description: "按当前 revision 更新翻译偏好和历史记录设置。",
    annotations: { readOnlyHint: false, destructiveHint: false },
    project: publicPreferences,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["provider", "fallbackToFree", "revision"],
      properties: {
        provider: { type: "string", enum: ["auto", "tencent", "openAi", "deeplx"] },
        revision: { type: "string" },
        fallbackToFree: { type: "boolean" },
        saveHistory: { type: "boolean" },
        visionFallback: { type: "boolean" },
        targetLang: { type: "string", enum: TARGET_LANGS },
        freeChannel: { type: "string", enum: ["googleFirst", "edgeFirst", "google", "edge"] },
        ocrEngine: { type: "string", enum: ["windows", "umiOcr", "rapidOcr", "vision"] },
      },
    },
  },
])

const commandTools = createCommandTools(rawTools, {
  id: "selection-translate",
  label: "划词翻译",
  summary: "划词翻译文本与图片、查看或清空翻译历史、读写偏好配置",
  guide: {
    read: "用 preferences 读取当前渠道、目标语言和 revision。",
    run: "configure 更新偏好时需提供当前 revision。translate 和 translate_image 可能调用外部服务并产生费用。",
  },
  scopes: {
    read: "读取翻译历史和偏好配置",
    run: "翻译文本或图片、清空历史记录、更新翻译偏好",
  },
  splitRead: true,
})

export const agentTools = {
  ...commandTools,
  bind(application, handlers = application.operations) {
    return commandTools.bind(rawTools.bind(application, handlers))
  },
}

function publicPreferences({
  provider,
  targetLang,
  revision,
  fallbackToFree,
  saveHistory,
  visionFallback,
  freeChannel,
  ocrEngine,
}) {
  return {
    provider,
    targetLang,
    revision,
    fallbackToFree,
    saveHistory,
    visionFallback,
    freeChannel,
    ocrEngine,
  }
}
