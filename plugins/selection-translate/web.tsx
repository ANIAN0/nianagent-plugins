import { useEffect, useRef, useState } from "react";
import type { PluginWebModule, PluginWebSDK } from "@moon/plugin-sdk";
import "./scope.css";

type TranslationProvider = "auto" | "tencent" | "openAi" | "deeplx";
type FreeChannelMode = "googleFirst" | "edgeFirst" | "google" | "edge";
type OcrEngine = "windows" | "umiOcr" | "rapidOcr" | "vision";
type TargetLang = "auto" | "zh-Hans" | "en" | "ja" | "ko" | "fr" | "de" | "es" | "ru";

type TranslationPreferences = {
  provider: TranslationProvider;
  targetLang: TargetLang;
  fallbackToFree: boolean;
  revision: string;
  visionFallback: boolean;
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

const triggerClassName =
  "w-full min-w-0 py-1 text-left whitespace-normal data-[size=default]:h-auto";

const PROVIDER_LABELS: Record<TranslationProvider, string> = {
  auto: "免费直连（按下方策略选择 Google 或 Edge）",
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

  function ReadError({
    title,
    message,
    retry,
  }: {
    title: string;
    message: string;
    retry: () => void;
  }) {
    return (
      <Alert variant="destructive">
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1">{message}</span>
          <Button size="sm" variant="outline" onClick={retry}>
            重试
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  function origin(url: string) {
    try {
      return new URL(url).origin;
    } catch {
      return "";
    }
  }
  function SettingsPage() {
    const [saved, setSaved] = useState<TranslationPreferences>();
    const [draft, setDraft] = useState<TranslationPreferences>();
    const [tencentSecretKeyInput, setTencentSecretKeyInput] = useState("");
    const [openaiApiKeyInput, setOpenaiApiKeyInput] = useState("");
    const [clearTencent, setClearTencent] = useState(false);
    const [clearOpenai, setClearOpenai] = useState(false);
    const [historyWarning, setHistoryWarning] = useState("");
    const quickOverride = useRef(false);
    const sameOrigin = Boolean(
      saved && draft && origin(saved.openaiBaseUrl) === origin(draft.openaiBaseUrl),
    );
    function updateEndpoint(url: string, model?: string) {
      if (!draft) return;
      if (origin(draft.openaiBaseUrl) !== origin(url)) setOpenaiApiKeyInput("");
      setDraft({ ...draft, openaiBaseUrl: url, openaiModel: model ?? draft.openaiModel });
    }
    const [loadError, setLoadError] = useState("");
    const [loadAttempt, setLoadAttempt] = useState(0);
    const [saving, setSaving] = useState(false);

    const [quickText, setQuickText] = useState(
      "Hello, world! Screenshot OCR and translation are working.",
    );
    const [quickTarget, setQuickTarget] = useState<TargetLang>("auto");
    const [testing, setTesting] = useState(false);
    const [testResult, setTestResult] = useState<TranslationTestResult>();
    const [testError, setTestError] = useState("");

    const [history, setHistory] = useState<HistoryItem[]>();
    const [historyError, setHistoryError] = useState("");
    const historyRequest = useRef(0);
    const page = useRef<AbortController | null>(null);
    useEffect(() => {
      const controller = new AbortController();
      page.current = controller;
      return () => controller.abort();
    }, []);

    async function refreshHistory(signal?: AbortSignal) {
      const request = ++historyRequest.current;
      setHistoryError("");
      try {
        const res = await sdk.call<{ items: HistoryItem[]; warning?: string }>(
          "getHistory",
          {},
          undefined,
          signal ?? page.current?.signal,
        );
        if (!signal?.aborted && request === historyRequest.current) {
          setHistoryWarning(res.warning || "");
          setHistory(Array.isArray(res.items) ? res.items : []);
        }
      } catch (error) {
        if (!signal?.aborted && request === historyRequest.current) {
          setHistoryError(errorText(error, "无法读取翻译历史。"));
        }
      }
    }

    useEffect(() => {
      const ac = new AbortController();
      void sdk.call<TranslationPreferences>("getPreferences", {}, undefined, ac.signal).then(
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
        },
      );
      return () => ac.abort();
    }, [loadAttempt]);

    useEffect(() => {
      const ac = new AbortController();
      const refresh = () => void refreshHistory(ac.signal);
      refresh();
      window.addEventListener("focus", refresh);
      return () => {
        ac.abort();
        window.removeEventListener("focus", refresh);
      };
    }, []);

    const dirty = Boolean(
      (draft && saved && JSON.stringify(draft) !== JSON.stringify(saved)) ||
      clearTencent ||
      clearOpenai ||
      tencentSecretKeyInput.trim() ||
      openaiApiKeyInput.trim(),
    );

    async function save() {
      if (!draft || saving) return;
      setSaving(true);
      try {
        const next = await sdk.call<TranslationPreferences>(
          "savePreferences",
          {
            revision: draft.revision,
            visionFallback: draft.visionFallback,
            clearTencentSecretKey: clearTencent,
            clearOpenaiApiKey: clearOpenai,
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
            ...(openaiApiKeyInput.trim() ? { openaiApiKey: openaiApiKeyInput.trim() } : {}),
            openaiModel: draft.openaiModel,
            openaiPrompt: draft.openaiPrompt,
            deeplxUrl: draft.deeplxUrl,
            freeChannel: draft.freeChannel,
            ocrEngine: draft.ocrEngine,
            ocrHttpUrl: draft.ocrHttpUrl,
            rapidOcrCliPath: draft.rapidOcrCliPath,
            rapidOcrModelsDir: draft.rapidOcrModelsDir,
            visionModel: draft.visionModel,
          },
          undefined,
          page.current?.signal,
        );
        setClearTencent(false);
        setClearOpenai(false);
        if (!quickOverride.current) setQuickTarget(next.targetLang);
        setSaved(next);
        setDraft(next);
        setTencentSecretKeyInput("");
        setOpenaiApiKeyInput("");
        sdk.host.notify("翻译配置已保存并立即生效。", { tone: "success" });
        return next;
      } catch (error) {
        sdk.host.notify(errorText(error, "翻译配置保存失败。"), {
          tone: "error",
        });
      } finally {
        setSaving(false);
      }
    }

    async function runTranslate() {
      if (testing || saving || !saved || !draft || loadError) return;
      setTestResult(undefined);
      setTestError("");
      const current = dirty ? await save() : saved;
      if (!current) return;
      setTesting(true);
      try {
        const res = await sdk.call<TranslationTestResult>(
          "testTranslate",
          {
            text: quickText,
            revision: current.revision,
            targetLang: quickOverride.current ? quickTarget : current.targetLang,
          },
          undefined,
          page.current?.signal,
        );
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
        await sdk.call("clearHistory", {}, undefined, page.current?.signal);
        historyRequest.current++;
        setHistoryError("");
        setHistoryWarning("");
        setHistory([]);
        sdk.host.notify("已清空翻译历史。", { tone: "success" });
      } catch (error) {
        sdk.host.notify(errorText(error, "清空历史失败。"), { tone: "error" });
      }
    }

    return (
      <div className="mx-auto grid min-w-0 max-w-3xl grid-cols-1 gap-5 wrap-anywhere sm:p-6">
        <header className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-semibold text-foreground">翻译与截图 OCR</h1>
            <Badge variant="secondary">Windows 桌面能力</Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            支持弹窗图钉固定（Pin）、拖拽缩放、深色模式自适应与 PDF/OCR 智能断行合并。快捷键可在
            Moon「设置 → 快捷键」中修改（默认划词{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">Alt+1</code>
            、截图 <code className="rounded bg-muted px-1 py-0.5 text-xs">Alt+2</code>
            ）。
          </p>
        </header>

        <section className="grid grid-cols-1 gap-4 rounded-xl border bg-card p-3 sm:p-5">
          {loadError ? (
            <ReadError
              title="翻译配置读取失败"
              message={loadError}
              retry={() => {
                setLoadError("");
                setLoadAttempt((value) => value + 1);
              }}
            />
          ) : !draft ? (
            <div className="grid gap-3">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : (
            <form
              inert={saving || testing}
              className="grid grid-cols-1 gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-4">
                <div className="grid grid-cols-1 gap-2">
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
                    <SelectTrigger className={triggerClassName} id="translation-provider">
                      <SelectValue>{PROVIDER_LABELS[draft.provider]}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">{PROVIDER_LABELS.auto}</SelectItem>
                      <SelectItem value="tencent">{PROVIDER_LABELS.tencent}</SelectItem>
                      <SelectItem value="openAi">{PROVIDER_LABELS.openAi}</SelectItem>
                      <SelectItem value="deeplx">{PROVIDER_LABELS.deeplx}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="grid grid-cols-1 gap-2">
                  <label htmlFor="target-lang" className="text-sm font-medium text-foreground">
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
                    <SelectTrigger className={triggerClassName} id="target-lang">
                      <SelectValue>{TARGET_LANG_LABELS[draft.targetLang]}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(TARGET_LANG_LABELS) as TargetLang[]).map((lang) => (
                        <SelectItem key={lang} value={lang}>
                          {TARGET_LANG_LABELS[lang]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {draft.provider === "tencent" && (
                <div className="grid grid-cols-1 gap-3 rounded-lg border p-3 sm:p-4">
                  <p className="text-xs text-muted-foreground">
                    在腾讯云控制台开通「机器翻译 TMT」（个人实名后每月 500
                    万字符免费），并在访问管理中创建 SecretId 与
                    SecretKey。密钥保存在插件受保护凭据存储中。
                  </p>
                  <div className="grid gap-1.5">
                    <label htmlFor="tx-secret-id" className="text-sm font-medium">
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
                    <label htmlFor="tx-secret-key" className="text-sm font-medium">
                      SecretKey
                      {!clearTencent && draft.hasTencentSecretKey && (
                        <span className="ml-2 text-xs font-normal text-muted-foreground">
                          已保存（{draft.tencentSecretKeyMasked}）
                        </span>
                      )}
                    </label>
                    <Input
                      id="tx-secret-key"
                      type="password"
                      value={tencentSecretKeyInput}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                        setClearTencent(false);
                        setTencentSecretKeyInput(e.target.value);
                      }}
                      placeholder={
                        !clearTencent && draft.hasTencentSecretKey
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
                <div className="grid grid-cols-1 gap-3 rounded-lg border p-3 sm:p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-muted-foreground">快速填入常用平台：</span>
                    {MODEL_PRESETS.map((preset) => (
                      <Button
                        key={preset.label}
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => updateEndpoint(preset.baseUrl, preset.model)}
                      >
                        {preset.label}
                      </Button>
                    ))}
                  </div>
                  <div className="grid gap-1.5">
                    <label htmlFor="oa-base-url" className="text-sm font-medium">
                      接口地址（Base URL）
                    </label>
                    <Input
                      id="oa-base-url"
                      value={draft.openaiBaseUrl}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        updateEndpoint(e.target.value)
                      }
                      placeholder="https://api.deepseek.com/v1"
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <label htmlFor="oa-api-key" className="text-sm font-medium">
                      API Key
                      {sameOrigin && !clearOpenai && draft.hasOpenaiApiKey && (
                        <span className="ml-2 text-xs font-normal text-muted-foreground">
                          已保存（{draft.openaiApiKeyMasked}）
                        </span>
                      )}
                    </label>
                    <Input
                      id="oa-api-key"
                      type="password"
                      value={openaiApiKeyInput}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                        setClearOpenai(false);
                        setOpenaiApiKeyInput(e.target.value);
                      }}
                      placeholder={
                        sameOrigin && !clearOpenai && draft.hasOpenaiApiKey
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
                <div className="grid grid-cols-1 gap-3 rounded-lg border p-3 sm:p-4">
                  <p className="text-xs text-muted-foreground">
                    填写自建或第三方 DeepLX 服务地址（接收 POST{" "}
                    <code className="rounded bg-muted px-1 py-0.5">
                      {"{ text, source_lang, target_lang }"}
                    </code>
                    ）。
                  </p>
                  <div className="grid gap-1.5">
                    <label htmlFor="deeplx-url" className="text-sm font-medium">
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
                    <label htmlFor="fallback-free" className="text-sm font-medium">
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
                <div className="grid grid-cols-1 gap-2">
                  <label htmlFor="free-channel" className="text-sm font-medium text-foreground">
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
                    <SelectTrigger className={triggerClassName} id="free-channel">
                      <SelectValue>{FREE_CHANNEL_LABELS[draft.freeChannel]}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(FREE_CHANNEL_LABELS) as FreeChannelMode[]).map((mode) => (
                        <SelectItem key={mode} value={mode}>
                          {FREE_CHANNEL_LABELS[mode]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 rounded-lg border p-3 sm:p-4">
                <div className="grid grid-cols-1 gap-2">
                  <label htmlFor="ocr-engine" className="text-sm font-medium text-foreground">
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
                    <SelectTrigger className={triggerClassName} id="ocr-engine">
                      <SelectValue>{OCR_ENGINE_LABELS[draft.ocrEngine]}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(OCR_ENGINE_LABELS) as OcrEngine[]).map((engine) => (
                        <SelectItem key={engine} value={engine}>
                          {OCR_ENGINE_LABELS[engine]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {draft.ocrEngine === "umiOcr" && (
                  <div className="grid gap-1.5">
                    <label htmlFor="ocr-http-url" className="text-sm font-medium">
                      OCR 接口地址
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
                      截图会以 JSON 格式发送到此地址。接口需支持 POST 请求，图片字段为{" "}
                      <code className="rounded bg-muted px-1 py-0.5">base64</code>。
                    </p>
                  </div>
                )}

                {draft.ocrEngine === "rapidOcr" && (
                  <div className="grid gap-3">
                    <div className="grid gap-1.5">
                      <label htmlFor="rapid-cli" className="text-sm font-medium">
                        RapidOCR 可执行文件完整路径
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
                      截图会发送到上方配置的大模型接口进行识别和翻译。
                      {draft.visionFallback
                        ? "如果请求失败且 Windows OCR 已识别出文字，将用当前翻译渠道翻译这些文字。"
                        : "已关闭降级，请求失败时不会改用 Windows OCR 的识别结果。"}
                    </p>
                    <div className="flex items-center justify-between gap-3">
                      <label htmlFor="vision-fallback" className="text-sm">
                        视觉识别失败时使用 Windows OCR
                      </label>
                      <Switch
                        id="vision-fallback"
                        checked={draft.visionFallback}
                        onCheckedChange={(visionFallback: boolean) =>
                          setDraft({ ...draft, visionFallback })
                        }
                      />
                    </div>
                  </div>
                )}
              </div>
              {draft.hasOpenaiApiKey && !sameOrigin && (
                <p className="text-sm text-muted-foreground">
                  服务来源已更改。保存后将移除原 API Key，请为新服务填写密钥。
                </p>
              )}
              {(draft.hasOpenaiApiKey || draft.hasTencentSecretKey) && (
                <div className="flex flex-wrap gap-2">
                  {draft.hasOpenaiApiKey && sameOrigin && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setOpenaiApiKeyInput("");
                        setClearOpenai(!clearOpenai);
                      }}
                    >
                      {clearOpenai ? "撤销清除 API Key" : "清除已保存的 API Key"}
                    </Button>
                  )}
                  {draft.hasTencentSecretKey && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setTencentSecretKeyInput("");
                        setClearTencent(!clearTencent);
                      }}
                    >
                      {clearTencent ? "撤销清除 SecretKey" : "清除已保存的 SecretKey"}
                    </Button>
                  )}
                  {(clearTencent || clearOpenai) && (
                    <p className="text-sm text-muted-foreground">
                      请先切换到不依赖该密钥的渠道和识别引擎，保存后清除。
                    </p>
                  )}
                </div>
              )}
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="save-history" className="text-sm">
                  在本机保存最近 50 条原文和译文，直到手动清空或被新记录替换
                </label>
                <Switch
                  id="save-history"
                  checked={draft.saveHistory}
                  onCheckedChange={(saveHistory: boolean) => setDraft({ ...draft, saveHistory })}
                />
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button type="submit" disabled={saving || !dirty}>
                  {saving ? "保存中..." : "保存配置"}
                </Button>
              </div>
            </form>
          )}
        </section>

        <section className="grid grid-cols-1 gap-3 rounded-xl border bg-card p-3 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-foreground">文本快速翻译 / 渠道测试</h2>
            <div className="w-full max-w-80">
              <Select
                disabled={testing || saving}
                value={quickTarget}
                onValueChange={(value: string) => {
                  if (value in TARGET_LANG_LABELS) {
                    quickOverride.current = true;
                    setQuickTarget(value as TargetLang);
                  }
                }}
              >
                <SelectTrigger className={triggerClassName} aria-label="快速翻译目标语言">
                  <SelectValue>{TARGET_LANG_LABELS[quickTarget]}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(TARGET_LANG_LABELS) as TargetLang[]).map((lang) => (
                    <SelectItem key={lang} value={lang}>
                      {TARGET_LANG_LABELS[lang]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <Textarea
            disabled={testing || saving}
            rows={3}
            aria-label="待翻译文本"
            value={quickText}
            onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setQuickText(e.target.value)}
            placeholder="输入要翻译的单词、句子或段落..."
          />

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={testing || saving || !draft || !saved || !!loadError || !quickText.trim()}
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
              <div className="mt-1.5 whitespace-pre-wrap font-medium">{testResult.translated}</div>
            </div>
          )}
          {testError && <p className="text-sm text-destructive">{testError}</p>}
        </section>

        <section className="grid grid-cols-1 gap-3 rounded-xl border bg-card p-3 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-foreground">
              最近翻译历史{history && !historyError && `（${history.length}）`}
            </h2>
            {history && history.length > 0 && (
              <Button type="button" variant="ghost" size="sm" onClick={() => void clearHistory()}>
                清空历史
              </Button>
            )}
          </div>
          {historyWarning && (
            <p role="status" className="text-sm text-destructive">
              {historyWarning}
            </p>
          )}
          {historyError && (
            <ReadError
              title="翻译历史读取失败"
              message={historyError}
              retry={() => void refreshHistory()}
            />
          )}
          {!history && !historyError && (
            <Skeleton className="h-8 w-full" aria-label="正在读取翻译历史" />
          )}
          {history?.length === 0 && !historyError && (
            <p className="text-xs text-muted-foreground">
              {saved?.saveHistory === false ? "已关闭翻译历史记录。" : "暂无翻译记录。"}
            </p>
          )}
          {history && history.length > 0 && (
            <div className="grid grid-cols-1 gap-2">
              {history.map((item) => (
                <div
                  key={item.id}
                  className="grid min-w-0 gap-1 rounded-lg border bg-muted/20 p-3 text-sm [overflow-wrap:anywhere]"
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
                  <div className="line-clamp-2 text-xs text-muted-foreground">{item.source}</div>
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
