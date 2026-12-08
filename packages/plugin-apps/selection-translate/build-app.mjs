export const entry = "host.mjs";

const preferencesOutputSchema = {
  type: "object",
  properties: {
    provider: { type: "string", enum: ["auto", "tencent", "openAi"] },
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
  },
  required: [
    "provider",
    "fallbackToFree",
    "tencentSecretId",
    "tencentSecretKeyMasked",
    "hasTencentSecretKey",
    "tencentRegion",
    "openaiBaseUrl",
    "openaiApiKeyMasked",
    "hasOpenaiApiKey",
    "openaiModel",
    "openaiPrompt",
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
        provider: { type: "string", enum: ["auto", "tencent", "openAi"] },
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
      },
      additionalProperties: false,
    },
    output: {
      type: "object",
      properties: {
        translated: { type: "string" },
        channel: { type: "string" },
      },
      required: ["translated", "channel"],
      additionalProperties: false,
    },
  },
};

export const piTools = undefined;
