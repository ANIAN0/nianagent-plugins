import { createHash, createHmac } from "node:crypto"

const PREFS_FILE = "preferences.json"
const SECRET_GROUP = "default"
const DEFAULT_PROMPT =
  "你是一个专业翻译助手。请将用户输入精准、自然地翻译为目标语言，只输出译文，不要附加解释。"

const DEFAULT_PREFS = Object.freeze({
  provider: "auto",
  fallbackToFree: true,
  tencentSecretId: "",
  tencentRegion: "ap-guangzhou",
  openaiBaseUrl: "https://api.deepseek.com/v1",
  openaiModel: "deepseek-chat",
  openaiPrompt: DEFAULT_PROMPT,
})

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{323af}]/u

function hasChinese(text) {
  return CJK_RE.test(text)
}

function sha256Hex(data) {
  return createHash("sha256").update(data, "utf8").digest("hex")
}

function hmacSha256(key, data) {
  return createHmac("sha256", key).update(data, "utf8").digest()
}

async function fetchWithTimeout(url, init = {}, timeoutMs = 10000) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
}

let edgeTokenCache = { token: "", expiresAt: 0 }

async function getEdgeToken() {
  const now = Date.now()
  if (edgeTokenCache.token && now < edgeTokenCache.expiresAt) {
    return edgeTokenCache.token
  }
  const res = await fetchWithTimeout(
    "https://edge.microsoft.com/translate/auth",
    {
      method: "GET",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0",
      },
    },
    6500
  )
  if (!res.ok) {
    throw new Error(`Edge 翻译鉴权失败（HTTP ${res.status}）`)
  }
  const token = (await res.text()).trim()
  if (!token) {
    throw new Error("Edge 翻译鉴权返回空令牌。")
  }
  edgeTokenCache = { token, expiresAt: now + 8 * 60 * 1000 }
  return token
}

async function translateEdge(text) {
  const to = hasChinese(text) ? "en" : "zh-Hans"
  const token = await getEdgeToken()
  const url = `https://api-edge.cognitive.microsofttranslator.com/translate?from=&to=${encodeURIComponent(to)}&api-version=3.0&includeSentenceLength=true`
  const res = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify([{ Text: text }]),
    },
    8000
  )
  if (res.status === 401 || res.status === 403) {
    edgeTokenCache = { token: "", expiresAt: 0 }
  }
  if (!res.ok) {
    throw new Error(`Edge 翻译返回 HTTP ${res.status}`)
  }
  const data = await res.json()
  const translated = data?.[0]?.translations?.[0]?.text
  if (typeof translated !== "string" || !translated.trim()) {
    throw new Error("Edge 翻译未返回有效译文。")
  }
  return translated.trim()
}

async function translateGoogle(text) {
  const chinese = hasChinese(text)
  const from = chinese ? "zh-CN" : "en"
  const to = chinese ? "en" : "zh-CN"
  const body = new URLSearchParams({ sl: from, tl: to, q: text }).toString()
  const res = await fetchWithTimeout(
    "https://translate.googleapis.com/translate_a/single?client=gtx&dt=t",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
      },
      body,
    },
    6500
  )
  if (!res.ok) {
    throw new Error(`Google 翻译返回 HTTP ${res.status}`)
  }
  const data = await res.json()
  const translated = Array.isArray(data?.[0])
    ? data[0]
        .map((segment) => (typeof segment?.[0] === "string" ? segment[0] : ""))
        .join("")
    : ""
  if (!translated.trim()) {
    throw new Error("Google 未返回译文。")
  }
  return translated.trim()
}

async function translateFree(text) {
  try {
    return { translated: await translateEdge(text), channel: "Edge 免费直连" }
  } catch (edgeErr) {
    try {
      return { translated: await translateGoogle(text), channel: "Google 免费降级" }
    } catch (googleErr) {
      const msg1 = edgeErr instanceof Error ? edgeErr.message : String(edgeErr)
      const msg2 = googleErr instanceof Error ? googleErr.message : String(googleErr)
      throw new Error(`免费翻译不可用（Edge: ${msg1}；Google: ${msg2}）`)
    }
  }
}

async function translateTencent(text, prefs, secrets) {
  const secretId = prefs.tencentSecretId.trim()
  const secretKey = (secrets.tencentSecretKey || "").trim()
  const region = prefs.tencentRegion.trim() || "ap-guangzhou"
  if (!secretId || !secretKey) {
    throw new Error("请先在划词翻译插件页配置腾讯云 SecretId 和 SecretKey。")
  }

  const host = "tmt.tencentcloudapi.com"
  const service = "tmt"
  const action = "TextTranslate"
  const version = "2018-03-21"
  const timestamp = Math.floor(Date.now() / 1000)
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10)

  const target = hasChinese(text) ? "en" : "zh"
  const payload = JSON.stringify({
    SourceText: text,
    Source: "auto",
    Target: target,
    ProjectId: 0,
  })

  const canonicalHeaders = `content-type:application/json; charset=utf-8\nhost:${host}\nx-tc-action:${action.toLowerCase()}\n`
  const signedHeaders = "content-type;host;x-tc-action"
  const canonicalRequest = [
    "POST",
    "/",
    "",
    canonicalHeaders,
    signedHeaders,
    sha256Hex(payload),
  ].join("\n")

  const credentialScope = `${date}/${service}/tc3_request`
  const stringToSign = [
    "TC3-HMAC-SHA256",
    String(timestamp),
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n")

  const secretDate = hmacSha256(Buffer.from(`TC3${secretKey}`, "utf8"), date)
  const secretService = hmacSha256(secretDate, service)
  const secretSigning = hmacSha256(secretService, "tc3_request")
  const signature = createHmac("sha256", secretSigning)
    .update(stringToSign, "utf8")
    .digest("hex")

  const authorization = `TC3-HMAC-SHA256 Credential=${secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`

  const res = await fetchWithTimeout(
    `https://${host}/`,
    {
      method: "POST",
      headers: {
        Authorization: authorization,
        "Content-Type": "application/json; charset=utf-8",
        Host: host,
        "X-TC-Action": action,
        "X-TC-Timestamp": String(timestamp),
        "X-TC-Version": version,
        "X-TC-Region": region,
      },
      body: payload,
    },
    10000
  )
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    throw new Error(`腾讯云翻译返回 HTTP ${res.status}`)
  }
  const err = data?.Response?.Error
  if (err) {
    throw new Error(`腾讯云翻译失败：${err.Message || err.Code || "未知错误"}`)
  }
  const translated = data?.Response?.TargetText
  if (typeof translated !== "string" || !translated.trim()) {
    throw new Error("腾讯云翻译未返回译文。")
  }
  return { translated: translated.trim(), channel: "腾讯云机器翻译" }
}

async function translateOpenAi(text, prefs, secrets) {
  const baseUrl = prefs.openaiBaseUrl.trim().replace(/\/+$/, "")
  const apiKey = (secrets.openaiApiKey || "").trim()
  const model = prefs.openaiModel.trim()
  if (!baseUrl || !apiKey || !model) {
    throw new Error("请先在划词翻译插件页配置大模型接口地址、API Key 和模型名称。")
  }
  const targetLang = hasChinese(text) ? "英文" : "简体中文"
  const systemPrompt = `${prefs.openaiPrompt.trim() || DEFAULT_PROMPT}\n目标语言：${targetLang}`
  const res = await fetchWithTimeout(
    `${baseUrl}/chat/completions`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: text },
        ],
      }),
    },
    20000
  )
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    const errMsg = data?.error?.message || `HTTP ${res.status}`
    throw new Error(`大模型翻译失败：${errMsg}`)
  }
  const translated = data?.choices?.[0]?.message?.content
  if (typeof translated !== "string" || !translated.trim()) {
    throw new Error("大模型未返回有效译文。")
  }
  return { translated: translated.trim(), channel: `AI 大模型（${model}）` }
}

function normalizePrefs(raw) {
  const src = raw && typeof raw === "object" ? raw : {}
  const provider = ["auto", "tencent", "openAi"].includes(src.provider)
    ? src.provider
    : "auto"
  return {
    provider,
    fallbackToFree:
      typeof src.fallbackToFree === "boolean" ? src.fallbackToFree : true,
    tencentSecretId: String(src.tencentSecretId ?? "").trim(),
    tencentRegion: String(src.tencentRegion ?? "").trim() || "ap-guangzhou",
    openaiBaseUrl: String(src.openaiBaseUrl ?? DEFAULT_PREFS.openaiBaseUrl)
      .trim()
      .replace(/\/+$/, ""),
    openaiModel:
      String(src.openaiModel ?? DEFAULT_PREFS.openaiModel).trim() ||
      DEFAULT_PREFS.openaiModel,
    openaiPrompt:
      String(src.openaiPrompt ?? DEFAULT_PROMPT).trim() || DEFAULT_PROMPT,
  }
}

export async function activate(host) {
  async function loadState() {
    const savedPrefs = await host.storage.readJson(PREFS_FILE, DEFAULT_PREFS)
    const prefs = normalizePrefs(savedPrefs)
    const secrets = (await host.secrets.getGroup(SECRET_GROUP)) || {}
    return {
      prefs,
      secrets: {
        tencentSecretKey: String(secrets.tencentSecretKey ?? ""),
        openaiApiKey: String(secrets.openaiApiKey ?? ""),
      },
    }
  }

  function formatPublicState(prefs, secrets) {
    return {
      provider: prefs.provider,
      fallbackToFree: prefs.fallbackToFree,
      tencentSecretId: prefs.tencentSecretId,
      tencentSecretKeyMasked: secrets.tencentSecretKey
        ? host.secrets.mask(secrets.tencentSecretKey)
        : "",
      hasTencentSecretKey: Boolean(secrets.tencentSecretKey),
      tencentRegion: prefs.tencentRegion,
      openaiBaseUrl: prefs.openaiBaseUrl,
      openaiApiKeyMasked: secrets.openaiApiKey
        ? host.secrets.mask(secrets.openaiApiKey)
        : "",
      hasOpenaiApiKey: Boolean(secrets.openaiApiKey),
      openaiModel: prefs.openaiModel,
      openaiPrompt: prefs.openaiPrompt,
    }
  }

  async function translateWithChannel(text) {
    const trimmed = String(text ?? "").trim()
    if (!trimmed) throw new Error("待翻译文本为空。")
    const { prefs, secrets } = await loadState()
    if (prefs.provider === "auto") {
      return await translateFree(trimmed)
    }
    try {
      if (prefs.provider === "tencent") {
        return await translateTencent(trimmed, prefs, secrets)
      }
      if (prefs.provider === "openAi") {
        return await translateOpenAi(trimmed, prefs, secrets)
      }
      return await translateFree(trimmed)
    } catch (primaryError) {
      if (prefs.fallbackToFree) {
        const free = await translateFree(trimmed)
        return {
          translated: free.translated,
          channel: `${free.channel}（主渠道降级）`,
        }
      }
      throw primaryError
    }
  }

  const stopTranslation = host.onTranslationRequest?.(async ({ text }) => {
    const { translated } = await translateWithChannel(text)
    return translated
  })
  if (stopTranslation) host.scope.onDispose(stopTranslation)

  return {
    status: () => "划词翻译（Alt+1）与截图翻译（Alt+2）已就绪",
    operations: {
      getPreferences: {
        execute: async () => {
          const { prefs, secrets } = await loadState()
          return formatPublicState(prefs, secrets)
        },
      },
      savePreferences: {
        execute: async (input, _context, signal) => {
          const current = await loadState()
          const nextPrefs = normalizePrefs({
            ...current.prefs,
            ...input,
          })
          const nextSecrets = { ...current.secrets }
          if (input.clearTencentSecretKey) {
            nextSecrets.tencentSecretKey = ""
          } else if (
            typeof input.tencentSecretKey === "string" &&
            input.tencentSecretKey.trim()
          ) {
            nextSecrets.tencentSecretKey = input.tencentSecretKey.trim()
          }
          if (input.clearOpenaiApiKey) {
            nextSecrets.openaiApiKey = ""
          } else if (
            typeof input.openaiApiKey === "string" &&
            input.openaiApiKey.trim()
          ) {
            nextSecrets.openaiApiKey = input.openaiApiKey.trim()
          }

          if (
            nextPrefs.provider === "tencent" &&
            (!nextPrefs.tencentSecretId || !nextSecrets.tencentSecretKey)
          ) {
            throw new Error("使用腾讯云翻译时，请填写 SecretId 和 SecretKey。")
          }
          if (nextPrefs.provider === "openAi") {
            let parsed
            try {
              parsed = new URL(nextPrefs.openaiBaseUrl)
            } catch {
              parsed = null
            }
            if (!parsed || !["http:", "https:"].includes(parsed.protocol)) {
              throw new Error(
                "请输入有效的 OpenAI 兼容接口地址（如 https://api.deepseek.com/v1）。"
              )
            }
            if (!nextSecrets.openaiApiKey) {
              throw new Error("使用大模型翻译时，请填写 API Key。")
            }
            if (!nextPrefs.openaiModel) {
              throw new Error("使用大模型翻译时，请填写模型名称。")
            }
          }

          await host.storage.writeJson(PREFS_FILE, nextPrefs)
          await host.secrets.setGroup(SECRET_GROUP, nextSecrets, { signal })
          return formatPublicState(nextPrefs, nextSecrets)
        },
      },
      testTranslate: {
        execute: async (input) => {
          const sample =
            typeof input?.text === "string" && input.text.trim()
              ? input.text.trim()
              : "Hello, world! Screenshot OCR and translation are working."
          return await translateWithChannel(sample)
        },
      },
    },
    async close() {
      stopTranslation?.()
    },
  }
}
