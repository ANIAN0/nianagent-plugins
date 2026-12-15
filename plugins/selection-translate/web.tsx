import { useEffect, useState } from "react";
import type { PluginWebModule, PluginWebSDK } from "@moon/plugin-sdk";
import "./scope.css";

type TranslationProvider = "auto" | "tencent" | "openAi" | "deeplx";
type FreeChannelMode = "googleFirst" | "edgeFirst" | "google" | "edge";
type OcrEngine = "windows" | "umiOcr" | "rapidOcr" | "vision";
type TargetLang =
  | "auto"
  | "zh-Hans"
  | "en"
  | "ja"
  | "ko"
  | "fr"
  | "de"
  | "es"
  | "ru";

type TranslationPreferences = {
  provider: TranslationProvider;
  targetLang: TargetLang;
  fallbackToFree: boolean;
  saveHistory: boolean;
  tencentSecretId: string;
  tencentSecretKeyMasked: string;
  hasTencentSecretKey: boolean;
  tencentRegion: string;
  openaiBaseUrl: string;
  openaiApiKeyMasked: string;
  hasOpenaiApiKey: boolean;
  openaiModel: string;
  openaiPrompt: string;
  deeplxUrl: string;
  freeChannel: FreeChannelMode;
  ocrEngine: OcrEngine;
  ocrHttpUrl: string;
  rapidOcrCliPath: string;
  rapidOcrModelsDir: string;
  visionModel: string;
};

type TranslationTestResult = {
  translated: string;
  channel: string;
  langLabel: string;
};

type HistoryItem = {
  id: string;
  source: string;
  translated: string;
  channel: string;
  langLabel: string;
  createdAt: number;
};

const PROVIDER_LABELS: Record<TranslationProvider, string> = {
  auto: "免 API 自动（Edge 免费直连 + Google 降级）",
  tencent: "腾讯云机器翻译（每月 500 万字符免费，最稳定）",
  openAi: "AI 大模型翻译（支持单词词典模式 / OpenAI 兼容）",
  deeplx: "DeepLX（自定义 DeepL 兼容接口）",
};

const FREE_CHANNEL_LABELS: Record<FreeChannelMode, string> = {
  googleFirst: "Google 免费优先，Edge 备用（推荐）",
  edgeFirst: "Edge 免费优先，Google 降级",
  google: "仅使用 Google 免费翻译",
  edge: "仅使用 Edge 免费翻译",
};

const OCR_ENGINE_LABELS: Record<OcrEngine, string> = {
  windows: "Windows 本地 OCR（已开启 2x 放大与留白优化）",
  umiOcr: "Umi-OCR / RapidOCR 本地 HTTP 接口",
  rapidOcr: "RapidOCR 本地命令行（PP-OCRv4/v5 ONNX）",
  vision: "多模态大模型直接识图翻译（OpenAI 兼容）",
};

const TARGET_LANG_LABELS: Record<TargetLang, string> = {
  auto: "自动互译（中文→英文，外文→简体中文）",
  "zh-Hans": "简体中文",
  en: "English（英文）",
  ja: "日本語（日语）",
  ko: "한국어（韩语）",
  fr: "Français（法语）",
  de: "Deutsch（德语）",
  es: "Español（西班牙语）",
  ru: "Русский（俄语）",
};

const MODEL_PRESETS = [
  {
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
  },
  {
    label: "智谱 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-4-flash",
  },
  {
    label: "硅基流动",
    baseUrl: "https://api.siliconflow.cn/v1",
    model: "Qwen/Qwen2.5-7B-Instruct",
  },
  {
    label: "阿里云百炼",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-turbo",
  },
] as const;

function errorText(error: unknown, fallback: string) {
  if (typeof error === "string" && error) return error;
  if (error && typeof error === "object" && "message" in error) {
    const msg = (error as { message?: unknown }).message;
    if (typeof msg === "string" && msg) return msg;
  }
  return fallback;
}

export default function createPlugin(sdk: PluginWebSDK): PluginWebModule {
  const {
    Alert,
    AlertDescription,
    AlertTitle,
    Badge,
    Button,
    Input,
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
    Skeleton,
    Switch,
    Textarea,
  } = sdk.ui;

  function SettingsPage() {
    const [saved, setSaved] = useState<TranslationPreferences>();
    const [draft, setDraft] = useState<TranslationPreferences>();
    const [tencentSecretKeyInput, setTencentSecretKeyInput] = useState("");
    const [openaiApiKeyInput, setOpenaiApiKeyInput] = useState("");
    const [loadError, setLoadError] = useState("");
    const [saving, setSaving] = useState(false);

    const [quickText, setQuickText] = useState(
      "Hello, world! Screenshot OCR and translation are working."
    );
    const [quickTarget, setQuickTarget] = useState<TargetLang>("auto");
    const [testing, setTesting] = useState(false);
    const [testResult, setTestResult] = useState<TranslationTestResult>();
    const [testError, setTestError] = useState("");

    const [history, setHistory] = useState<HistoryItem[]>([]);

    async function refreshHistory(signal?: AbortSignal) {
      try {
        const res = await sdk.call<{ items: HistoryItem[] }>(
          "getHistory",
          {},
          undefined,
          signal
        );
        if (!signal?.aborted) {
          setHistory(Array.isArray(res.items) ? res.items : []);
        }
      } catch {
        // ignore history load errors
      }
    }

    useEffect(() => {
      const ac = new AbortController();
      void sdk
        .call<TranslationPreferences>("getPreferences", {}, undefined, ac.signal)
        .then(
          (prefs) => {
            if (ac.signal.aborted) return;
            setSaved(prefs);
            setDraft(prefs);
            setQuickTarget(prefs.targetLang);
            setLoadError("");
          },
          (error: unknown) => {
            if (!ac.signal.aborted) {
              setLoadError(errorText(error, "无法读取翻译配置。"));
            }
          }
        );
      void refreshHistory(ac.signal);
      return () => ac.abort();
    }, []);

    const dirty = Boolean(
      (draft && saved && JSON.stringify(draft) !== JSON.stringify(saved)) ||
        tencentSecretKeyInput.trim() ||
        openaiApiKeyInput.trim()
    );

    async function save() {
      if (!draft || saving) return;
      setSaving(true);
      try {
        const next = await sdk.call<TranslationPreferences>("savePreferences", {
          provider: draft.provider,
          targetLang: draft.targetLang,
          fallbackToFree: draft.fallbackToFree,
          saveHistory: draft.saveHistory,
          tencentSecretId: draft.tencentSecretId,
          ...(tencentSecretKeyInput.trim()
            ? { tencentSecretKey: tencentSecretKeyInput.trim() }
            : {}),
          tencentRegion: draft.tencentRegion,
          openaiBaseUrl: draft.openaiBaseUrl,
          ...(openaiApiKeyInput.trim()
            ? { openaiApiKey: openaiApiKeyInput.trim() }
            : {}),
          openaiModel: draft.openaiModel,
          openaiPrompt: draft.openaiPrompt,
          deeplxUrl: draft.deeplxUrl,
          freeChannel: draft.freeChannel,
          ocrEngine: draft.ocrEngine,
          ocrHttpUrl: draft.ocrHttpUrl,
          rapidOcrCliPath: draft.rapidOcrCliPath,
          rapidOcrModelsDir: draft.rapidOcrModelsDir,
          visionModel: draft.visionModel,
        });
        setSaved(next);
        setDraft(next);
        setTencentSecretKeyInput("");
        setOpenaiApiKeyInput("");
        sdk.host.notify("翻译配置已保存并立即生效。", { tone: "success" });
      } catch (error) {
        sdk.host.notify(errorText(error, "翻译配置保存失败。"), {
          tone: "error",
        });
      } finally {
        setSaving(false);
      }
    }

    async function runTranslate() {
      if (testing) return;
      if (dirty && draft) {
        await save();
      }
      setTesting(true);
      setTestError("");
      setTestResult(undefined);
      try {
        const res = await sdk.call<TranslationTestResult>("testTranslate", {
          text: quickText,
          targetLang: quickTarget,
        });
        setTestResult(res);
        void refreshHistory();
      } catch (error) {
        setTestError(errorText(error, "翻译失败。"));
      } finally {
        setTesting(false);
      }
    }

    async function copyText(text: string) {
      try {
        await navigator.clipboard.writeText(text);
        sdk.host.notify("已复制译文。", { tone: "success" });
      } catch {
        sdk.host.notify("无法访问剪贴板。", { tone: "error" });
      }
    }

    async function clearHistory() {
      try {
        await sdk.call("clearHistory", {});
        setHistory([]);
        sdk.host.notify("已清空翻译历史。", { tone: "success" });
      } catch (error) {
        sdk.host.notify(errorText(error, "清空历史失败。"), { tone: "error" });
      }
    }

    return (
      <div className="mx-auto grid max-w-3xl gap-5 p-6">
        <header className="space-y-1.5">
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-semibold text-foreground">
              翻译与截图 OCR
            </h1>
            <Badge variant="secondary">Windows 桌面能力</Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            支持弹窗图钉固定（Pin）、拖拽缩放、深色模式自适应与 PDF/OCR 智能断行合并。快捷键可在 Moon「设置 → 快捷键」中修改（默认划词{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">Alt+1</code>
            、截图{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">Alt+2</code>
            ）。
          </p>
        </header>

        <section className="grid gap-4 rounded-xl border bg-card p-5">
          {loadError ? (
            <Alert variant="destructive">
              <AlertTitle>加载失败</AlertTitle>
              <AlertDescription>{loadError}</AlertDescription>
            </Alert>
          ) : !draft ? (
            <div className="grid gap-3">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : (
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-2">
                  <label
                    htmlFor="translation-provider"
                    className="text-sm font-medium text-foreground"
                  >
                    首选翻译渠道
                  </label>
                  <Select
                    value={draft.provider}
                    onValueChange={(value: string) => {
                      if (
                        value === "auto" ||
                        value === "tencent" ||
                        value === "openAi" ||
                        value === "deeplx"
                      ) {
                        setDraft({ ...draft, provider: value });
                      }
                    }}
                  >
                    <SelectTrigger id="translation-provider">
                      <SelectValue>{PROVIDER_LABELS[draft.provider]}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">
                        {PROVIDER_LABELS.auto}
                      </SelectItem>
                      <SelectItem value="tencent">
                        {PROVIDER_LABELS.tencent}
                      </SelectItem>
                      <SelectItem value="openAi">
                        {PROVIDER_LABELS.openAi}
                      </SelectItem>
                      <SelectItem value="deeplx">
                        {PROVIDER_LABELS.deeplx}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="grid gap-2">
                  <label
                    htmlFor="target-lang"
                    className="text-sm font-medium text-foreground"
                  >
                    默认目标语言
                  </label>
                  <Select
                    value={draft.targetLang}
                    onValueChange={(value: string) => {
                      if (value in TARGET_LANG_LABELS) {
                        const lang = value as TargetLang;
                        setDraft({ ...draft, targetLang: lang });
                        setQuickTarget(lang);
                      }
                    }}
                  >
                    <SelectTrigger id="target-lang">
                      <SelectValue>
                        {TARGET_LANG_LABELS[draft.targetLang]}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(TARGET_LANG_LABELS) as TargetLang[]).map(
                        (lang) => (
                          <SelectItem key={lang} value={lang}>
                            {TARGET_LANG_LABELS[lang]}
                          </SelectItem>
                        )
                      )}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {draft.provider === "tencent" && (
                <div className="grid gap-3 rounded-lg border p-4">
                  <p className="text-xs text-muted-foreground">
                    在腾讯云控制台开通「机器翻译 TMT」（个人实名后每月 500
                    万字符免费），并在访问管理中创建 SecretId 与
                    SecretKey。密钥保存在插件受保护凭据存储中。
                  </p>
                  <div className="grid gap-1.5">
                    <label
                      htmlFor="tx-secret-id"
                      className="text-sm font-medium"
                    >
                      SecretId
                    </label>
                    <Input
                      id="tx-secret-id"
                      value={draft.tencentSecretId}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setDraft({ ...draft, tencentSecretId: e.target.value })
                      }
                      placeholder="AKID..."
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <label
                      htmlFor="tx-secret-key"
                      className="text-sm font-medium"
                    >
                      SecretKey
                      {draft.hasTencentSecretKey && (
                        <span className="ml-2 text-xs font-normal text-muted-foreground">
                          已保存（{draft.tencentSecretKeyMasked}）
                        </span>
                      )}
                    </label>
                    <Input
                      id="tx-secret-key"
                      type="password"
                      value={tencentSecretKeyInput}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setTencentSecretKeyInput(e.target.value)
                      }
                      placeholder={
                        draft.hasTencentSecretKey
                          ? "留空保持现有密钥不变，输入新值以替换"
                          : "输入 SecretKey"
                      }
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <label htmlFor="tx-region" className="text-sm font-medium">
                      地域（默认 ap-guangzhou）
                    </label>
                    <Input
                      id="tx-region"
                      value={draft.tencentRegion}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setDraft({ ...draft, tencentRegion: e.target.value })
                      }
                      placeholder="ap-guangzhou"
                    />
                  </div>
                </div>
              )}

              {(draft.provider === "openAi" || draft.ocrEngine === "vision") && (
                <div className="grid gap-3 rounded-lg border p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-muted-foreground">
                      快速填入常用平台：
                    </span>
                    {MODEL_PRESETS.map((preset) => (
                      <Button
                        key={preset.label}
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            openaiBaseUrl: preset.baseUrl,
                            openaiModel: preset.model,
                          })
                        }
                      >
                        {preset.label}
                      </Button>
                    ))}
                  </div>
                  <div className="grid gap-1.5">
                    <label
                      htmlFor="oa-base-url"
                      className="text-sm font-medium"
                    >
                      接口地址（Base URL）
                    </label>
                    <Input
                      id="oa-base-url"
                      value={draft.openaiBaseUrl}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setDraft({ ...draft, openaiBaseUrl: e.target.value })
                      }
                      placeholder="https://api.deepseek.com/v1"
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <label htmlFor="oa-api-key" className="text-sm font-medium">
                      API Key
                      {draft.hasOpenaiApiKey && (
                        <span className="ml-2 text-xs font-normal text-muted-foreground">
                          已保存（{draft.openaiApiKeyMasked}）
                        </span>
                      )}
                    </label>
                    <Input
                      id="oa-api-key"
                      type="password"
                      value={openaiApiKeyInput}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setOpenaiApiKeyInput(e.target.value)
                      }
                      placeholder={
                        draft.hasOpenaiApiKey
                          ? "留空保持现有 API Key 不变，输入新值以替换"
                          : "sk-..."
                      }
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <label htmlFor="oa-model" className="text-sm font-medium">
                      模型名称
                    </label>
                    <Input
                      id="oa-model"
                      value={draft.openaiModel}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setDraft({ ...draft, openaiModel: e.target.value })
                      }
                      placeholder="deepseek-chat"
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <label htmlFor="oa-prompt" className="text-sm font-medium">
                      系统提示词（单个英文单词会自动附加词典格式指令）
                    </label>
                    <Textarea
                      id="oa-prompt"
                      rows={2}
                      value={draft.openaiPrompt}
                      onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                        setDraft({ ...draft, openaiPrompt: e.target.value })
                      }
                    />
                  </div>
                </div>
              )}

              {draft.provider === "deeplx" && (
                <div className="grid gap-3 rounded-lg border p-4">
                  <p className="text-xs text-muted-foreground">
                    填写自建或第三方 DeepLX 服务地址（接收 POST{" "}
                    <code className="rounded bg-muted px-1 py-0.5">
                      {"{ text, source_lang, target_lang }"}
                    </code>
                    ）。
                  </p>
                  <div className="grid gap-1.5">
                    <label
                      htmlFor="deeplx-url"
                      className="text-sm font-medium"
                    >
                      DeepLX 接口地址
                    </label>
                    <Input
                      id="deeplx-url"
                      value={draft.deeplxUrl}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setDraft({ ...draft, deeplxUrl: e.target.value })
                      }
                      placeholder="http://127.0.0.1:1188/translate"
                    />
                  </div>
                </div>
              )}

              {draft.provider !== "auto" && (
                <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
                  <div className="grid gap-0.5">
                    <label
                      htmlFor="fallback-free"
                      className="text-sm font-medium"
                    >
                      失败时自动降级到免费渠道
                    </label>
                    <span className="text-xs text-muted-foreground">
                      主渠道失败时，会将原文发送到 Edge 或 Google 翻译。
                    </span>
                  </div>
                  <Switch
                    id="fallback-free"
                    checked={draft.fallbackToFree}
                    onCheckedChange={(checked: boolean) =>
                      setDraft({ ...draft, fallbackToFree: checked })
                    }
                  />
                </div>
              )}

              {(draft.provider === "auto" || draft.fallbackToFree) && (
                <div className="grid gap-2">
                  <label
                    htmlFor="free-channel"
                    className="text-sm font-medium text-foreground"
                  >
                    免费直连渠道策略
                  </label>
                  <Select
                    value={draft.freeChannel}
                    onValueChange={(value: string) => {
                      if (value in FREE_CHANNEL_LABELS) {
                        setDraft({
                          ...draft,
                          freeChannel: value as FreeChannelMode,
                        });
                      }
                    }}
                  >
                    <SelectTrigger id="free-channel">
                      <SelectValue>
                        {FREE_CHANNEL_LABELS[draft.freeChannel]}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(FREE_CHANNEL_LABELS) as FreeChannelMode[]).map(
                        (mode) => (
                          <SelectItem key={mode} value={mode}>
                            {FREE_CHANNEL_LABELS[mode]}
                          </SelectItem>
                        )
                      )}
                    </SelectContent>
                  </Select>
                </div>
              )}

              <div className="grid gap-3 rounded-lg border p-4">
                <div className="grid gap-2">
                  <label
                    htmlFor="ocr-engine"
                    className="text-sm font-medium text-foreground"
                  >
                    截图识别引擎（Alt+2）
                  </label>
                  <Select
                    value={draft.ocrEngine}
                    onValueChange={(value: string) => {
                      if (value in OCR_ENGINE_LABELS) {
                        setDraft({ ...draft, ocrEngine: value as OcrEngine });
                      }
                    }}
                  >
                    <SelectTrigger id="ocr-engine">
                      <SelectValue>
                        {OCR_ENGINE_LABELS[draft.ocrEngine]}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(OCR_ENGINE_LABELS) as OcrEngine[]).map(
                        (engine) => (
                          <SelectItem key={engine} value={engine}>
                            {OCR_ENGINE_LABELS[engine]}
                          </SelectItem>
                        )
                      )}
                    </SelectContent>
                  </Select>
                </div>

                {draft.ocrEngine === "umiOcr" && (
                  <div className="grid gap-1.5">
                    <label htmlFor="ocr-http-url" className="text-sm font-medium">
                      Umi-OCR / RapidOCR HTTP 接口地址
                    </label>
                    <Input
                      id="ocr-http-url"
                      value={draft.ocrHttpUrl}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setDraft({ ...draft, ocrHttpUrl: e.target.value })
                      }
                      placeholder="http://127.0.0.1:1224/api/ocr"
                    />
                    <p className="text-xs text-muted-foreground">
                      兼容 Umi-OCR 默认接口（POST {"{ base64 }"}）或通用{" "}
                      <code className="rounded bg-muted px-1 py-0.5">
                        {"{ image / base64 }"}
                      </code>{" "}
                      JSON 接口。
                    </p>
                  </div>
                )}

                {draft.ocrEngine === "rapidOcr" && (
                  <div className="grid gap-3">
                    <div className="grid gap-1.5">
                      <label htmlFor="rapid-cli" className="text-sm font-medium">
                        RapidOCR 可执行文件路径（如 RapidOCR-json.exe）
                      </label>
                      <Input
                        id="rapid-cli"
                        value={draft.rapidOcrCliPath}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setDraft({
                            ...draft,
                            rapidOcrCliPath: e.target.value,
                          })
                        }
                        placeholder="C:\Tools\RapidOCR-json\RapidOCR-json.exe"
                      />
                    </div>
                    <div className="grid gap-1.5">
                      <label htmlFor="rapid-models" className="text-sm font-medium">
                        模型目录（可选，留空使用程序默认 models 目录）
                      </label>
                      <Input
                        id="rapid-models"
                        value={draft.rapidOcrModelsDir}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setDraft({
                            ...draft,
                            rapidOcrModelsDir: e.target.value,
                          })
                        }
                        placeholder="C:\Tools\RapidOCR-json\models"
                      />
                    </div>
                  </div>
                )}

                {draft.ocrEngine === "vision" && (
                  <div className="grid gap-1.5">
                    <label htmlFor="vision-model" className="text-sm font-medium">
                      视觉模型名称（留空则复用上方大模型配置）
                    </label>
                    <Input
                      id="vision-model"
                      value={draft.visionModel}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setDraft({ ...draft, visionModel: e.target.value })
                      }
                      placeholder="例如：Qwen/Qwen2.5-VL-7B-Instruct 或 glm-4v-flash"
                    />
                    <p className="text-xs text-muted-foreground">
                      使用上方「AI 大模型翻译」的 Base URL 与 API Key 直接识图并翻译，识别失败时将回退到 Windows OCR。
                    </p>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-3">
                <label htmlFor="save-history" className="text-sm">在本机保存最近 50 条原文和译文，直到手动清空或被新记录替换</label>
                <Switch id="save-history" checked={draft.saveHistory}
                  onCheckedChange={(saveHistory: boolean) => setDraft({...draft, saveHistory})} />
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button type="submit" disabled={saving || !dirty}>
                  {saving ? "保存中..." : "保存配置"}
                </Button>
              </div>
            </form>
          )}
        </section>

        <section className="grid gap-3 rounded-xl border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-foreground">
              文本快速翻译 / 渠道测试
            </h2>
            <div className="w-56">
              <Select
                value={quickTarget}
                onValueChange={(value: string) => {
                  if (value in TARGET_LANG_LABELS) {
                    setQuickTarget(value as TargetLang);
                  }
                }}
              >
                <SelectTrigger>
                  <SelectValue>{TARGET_LANG_LABELS[quickTarget]}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(TARGET_LANG_LABELS) as TargetLang[]).map(
                    (lang) => (
                      <SelectItem key={lang} value={lang}>
                        {TARGET_LANG_LABELS[lang]}
                      </SelectItem>
                    )
                  )}
                </SelectContent>
              </Select>
            </div>
          </div>

          <Textarea
            rows={3}
            value={quickText}
            onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
              setQuickText(e.target.value)
            }
            placeholder="输入要翻译的单词、句子或段落..."
          />

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={testing || saving || !quickText.trim()}
              onClick={() => void runTranslate()}
            >
              {testing ? "翻译中..." : "立即翻译"}
            </Button>
            {testResult && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void copyText(testResult.translated)}
              >
                复制译文
              </Button>
            )}
          </div>

          {testResult && (
            <div className="rounded-md border bg-muted/40 p-3 text-sm">
              <div className="text-xs text-muted-foreground">
                {testResult.langLabel} · 命中渠道：{testResult.channel}
              </div>
              <div className="mt-1.5 whitespace-pre-wrap font-medium">
                {testResult.translated}
              </div>
            </div>
          )}
          {testError && (
            <p className="text-sm text-destructive">{testError}</p>
          )}
        </section>

        <section className="grid gap-3 rounded-xl border bg-card p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-foreground">
              最近翻译历史（{history.length}）
            </h2>
            {history.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void clearHistory()}
              >
                清空历史
              </Button>
            )}
          </div>
          {history.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              暂无翻译记录，使用划词（Alt+1）、截图（Alt+2）或上方快速翻译后将自动记录。
            </p>
          ) : (
            <div className="grid gap-2">
              {history.slice(0, 15).map((item) => (
                <div
                  key={item.id}
                  className="grid gap-1 rounded-lg border bg-muted/20 p-3 text-sm"
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>
                      {item.langLabel} · {item.channel}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-xs"
                      onClick={() => void copyText(item.translated)}
                    >
                      复制
                    </Button>
                  </div>
                  <div className="line-clamp-2 text-xs text-muted-foreground">
                    {item.source}
                  </div>
                  <div className="whitespace-pre-wrap font-medium text-foreground">
                    {item.translated}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    );
  }

  return {
    id: sdk.pluginId || "selection-translate",
    apiVersion: 1,
    pages: [
      {
        id: "settings",
        component: SettingsPage,
      },
    ],
  };
}
