import { useEffect, useState } from "react";
import type { PluginWebModule, PluginWebSDK } from "@moon/plugin-sdk";
import "./scope.css";

type TranslationProvider = "auto" | "tencent" | "openAi";

type TranslationPreferences = {
  provider: TranslationProvider;
  fallbackToFree: boolean;
  tencentSecretId: string;
  tencentSecretKeyMasked: string;
  hasTencentSecretKey: boolean;
  tencentRegion: string;
  openaiBaseUrl: string;
  openaiApiKeyMasked: string;
  hasOpenaiApiKey: boolean;
  openaiModel: string;
  openaiPrompt: string;
};

type TranslationTestResult = {
  translated: string;
  channel: string;
};

const PROVIDER_LABELS: Record<TranslationProvider, string> = {
  auto: "免 API 自动（Edge 免费直连 + Google 降级）",
  tencent: "腾讯云机器翻译（每月 500 万字符免费，最稳定）",
  openAi: "AI 大模型翻译（OpenAI 兼容：DeepSeek / 智谱 / 硅基流动等）",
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
    const [testing, setTesting] = useState(false);
    const [testResult, setTestResult] = useState<TranslationTestResult>();
    const [testError, setTestError] = useState("");

    useEffect(() => {
      const ac = new AbortController();
      void sdk
        .call<TranslationPreferences>("getPreferences", {}, undefined, ac.signal)
        .then(
          (prefs) => {
            if (ac.signal.aborted) return;
            setSaved(prefs);
            setDraft(prefs);
            setLoadError("");
          },
          (error: unknown) => {
            if (!ac.signal.aborted) {
              setLoadError(errorText(error, "无法读取翻译配置。"));
            }
          }
        );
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
          fallbackToFree: draft.fallbackToFree,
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

    async function runTest() {
      if (testing) return;
      if (dirty && draft) {
        await save();
      }
      setTesting(true);
      setTestError("");
      setTestResult(undefined);
      try {
        const res = await sdk.call<TranslationTestResult>("testTranslate", {
          text: "Hello, world! Screenshot OCR and translation are working.",
        });
        setTestResult(res);
      } catch (error) {
        setTestError(errorText(error, "翻译测试失败。"));
      } finally {
        setTesting(false);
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
            默认支持免 API 的 Edge 免费直连 + Google 降级；截图翻译使用 Windows
            原生离线 OCR。快捷键可在 Moon「设置 → 快捷键」中修改（默认划词{" "}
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
                      value === "openAi"
                    ) {
                      setDraft({ ...draft, provider: value });
                    }
                  }}
                >
                  <SelectTrigger id="translation-provider">
                    <SelectValue>{PROVIDER_LABELS[draft.provider]}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">{PROVIDER_LABELS.auto}</SelectItem>
                    <SelectItem value="tencent">
                      {PROVIDER_LABELS.tencent}
                    </SelectItem>
                    <SelectItem value="openAi">
                      {PROVIDER_LABELS.openAi}
                    </SelectItem>
                  </SelectContent>
                </Select>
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

              {draft.provider === "openAi" && (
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
                      系统提示词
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
                      当官方 API 超时或额度不足时，自动回退到 Edge / Google
                      免费翻译。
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

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button type="submit" disabled={saving || !dirty}>
                  {saving ? "保存中..." : "保存配置"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={testing || saving}
                  onClick={() => void runTest()}
                >
                  {testing ? "测试中..." : "测试翻译"}
                </Button>
              </div>

              {testResult && (
                <div className="rounded-md border bg-muted/40 p-3 text-sm">
                  <div className="text-xs text-muted-foreground">
                    命中渠道：{testResult.channel}
                  </div>
                  <div className="mt-1 font-medium">
                    {testResult.translated}
                  </div>
                </div>
              )}
              {testError && (
                <p className="text-sm text-destructive">{testError}</p>
              )}
            </form>
          )}
        </section>
      </div>
    );
  }

  return {
    pages: {
      settings: SettingsPage,
    },
  };
}
