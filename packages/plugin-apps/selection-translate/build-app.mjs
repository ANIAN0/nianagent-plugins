export const entry = "host.mjs";

const PROVIDERS = ["auto", "tencent", "openAi", "deeplx"];
const TARGET_LANGS = [
  "auto",
  "zh-Hans",
  "en",
  "ja",
  "ko",
  "fr",
  "de",
  "es",
  "ru",
];

const preferencesOutputSchema = {
  type: "object",
  properties: {
    provider: { type: "string", enum: PROVIDERS },
    targetLang: { type: "string", enum: TARGET_LANGS },
    saveHistory: { type: "boolean" },
    fallbackToFree: { type: "boolean" },
    tencentSecretId: { type: "string" },
    tencentSecretKeyMasked: { type: "string" },
    hasTencentSecretKey: { type: "boolean" },
    tencentRegion: { type: "string" },
    openaiBaseUrl: { type: "string" },
    openaiApiKeyMasked: { type: "string" },
    hasOpenaiApiKey: { type: "boolean" },
    openaiModel: { type: "string" },
    openaiPrompt: { type: "string" },
    deeplxUrl: { type: "string" },
  },
  required: [
    "provider",
    "targetLang",
    "fallbackToFree",
    "saveHistory",
    "tencentSecretId",
    "tencentSecretKeyMasked",
    "hasTencentSecretKey",
    "tencentRegion",
    "openaiBaseUrl",
    "openaiApiKeyMasked",
    "hasOpenaiApiKey",
    "openaiModel",
    "openaiPrompt",
    "deeplxUrl",
  ],
  additionalProperties: false,
};

export const operations = {
  getPreferences: {
    title: "读取翻译渠道配置（密钥仅返回脱敏状态）",
    input: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    output: preferencesOutputSchema,
  },
  savePreferences: {
    title: "保存翻译渠道配置与密钥",
    input: {
      type: "object",
      properties: {
        provider: { type: "string", enum: PROVIDERS },
        targetLang: { type: "string", enum: TARGET_LANGS },
        saveHistory: { type: "boolean" },
        fallbackToFree: { type: "boolean" },
        tencentSecretId: { type: "string" },
        tencentSecretKey: { type: "string" },
        clearTencentSecretKey: { type: "boolean" },
        tencentRegion: { type: "string" },
        openaiBaseUrl: { type: "string" },
        openaiApiKey: { type: "string" },
        clearOpenaiApiKey: { type: "boolean" },
        openaiModel: { type: "string" },
        openaiPrompt: { type: "string" },
        deeplxUrl: { type: "string" },
      },
      required: ["provider", "fallbackToFree"],
      additionalProperties: false,
    },
    output: preferencesOutputSchema,
  },
  testTranslate: {
    title: "使用当前配置测试翻译并返回命中渠道",
    input: {
      type: "object",
      properties: {
        text: { type: "string" },
        targetLang: { type: "string" },
      },
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        translated: { type: "string" },
        channel: { type: "string" },
        langLabel: { type: "string" },
      },
      required: ["translated", "channel", "langLabel"],
      additionalProperties: false,
    },
  },
  getHistory: {
    title: "读取最近翻译历史记录",
    input: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: { type: "object" },
        },
      },
      required: ["items"],
      additionalProperties: false,
    },
  },
  clearHistory: {
    title: "清空翻译历史记录",
    input: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        ok: { type: "boolean" },
      },
      required: ["ok"],
      additionalProperties: false,
    },
  },
};

export const piTools = undefined;
