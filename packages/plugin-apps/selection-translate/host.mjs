import { createHash, createHmac } from "node:crypto"

const PREFS_FILE = "preferences.json"
const HISTORY_FILE = "history.json"
const SECRET_GROUP = "default"
const MAX_CACHE = 100
const MAX_HISTORY = 50
const DEFAULT_PROMPT =
  "你是一个专业翻译助手。请将用户输入精准、自然地翻译为目标语言，只输出译文，不要附加解释。"

const DEFAULT_PREFS = Object.freeze({
  provider: "auto",
  targetLang: "auto",
  fallbackToFree: true,
  saveHistory: true,
  tencentSecretId: "",
  tencentRegion: "ap-guangzhou",
  openaiBaseUrl: "https://api.deepseek.com/v1",
  openaiModel: "deepseek-chat",
  openaiPrompt: DEFAULT_PROMPT,
  deeplxUrl: "",
})

const LANG_META = {
  "zh-Hans": {
    label: "简体中文",
    edge: "zh-Hans",
    google: "zh-CN",
    tencent: "zh",
    deepl: "ZH",
    prompt: "简体中文",
  },
  en: {
    label: "English",
    edge: "en",
    google: "en",
    tencent: "en",
    deepl: "EN",
    prompt: "English",
  },
  ja: {
    label: "日本語",
    edge: "ja",
    google: "ja",
    tencent: "ja",
    deepl: "JA",
    prompt: "日语",
  },
  ko: {
    label: "한국어",
    edge: "ko",
    google: "ko",
    tencent: "ko",
    deepl: "KO",
    prompt: "韩语",
  },
  fr: {
    label: "Français",
    edge: "fr",
    google: "fr",
    tencent: "fr",
    deepl: "FR",
    prompt: "法语",
  },
  de: {
    label: "Deutsch",
    edge: "de",
    google: "de",
    tencent: "de",
    deepl: "DE",
    prompt: "德语",
  },
  es: {
    label: "Español",
    edge: "es",
    google: "es",
    tencent: "es",
    deepl: "ES",
    prompt: "西班牙语",
  },
  ru: {
    label: "Русский",
    edge: "ru",
    google: "ru",
    tencent: "ru",
    deepl: "RU",
    prompt: "俄语",
  },
}

const VALID_TARGET_LANGS = ["auto", ...Object.keys(LANG_META)]
const VALID_PROVIDERS = ["auto", "tencent", "openAi", "deeplx"]

const KANA_RE = /[\u3040-\u309f\u30a0-\u30ff]/u
const HANGUL_RE = /[\uac00-\ud7af\u1100-\u11ff]/u
const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{323af}]/u
const CYRILLIC_RE = /[\u0400-\u04ff]/u
const SINGLE_EN_WORD_RE = /^[A-Za-z][A-Za-z'-]{0,38}$/

function detectSourceLang(text) {
  if (KANA_RE.test(text)) return { code: "ja", label: "日语" }
  if (HANGUL_RE.test(text)) return { code: "ko", label: "韩语" }
  if (CJK_RE.test(text)) return { code: "zh-Hans", label: "中文" }
  if (CYRILLIC_RE.test(text)) return { code: "ru", label: "俄语" }
  return { code: "en", label: "外文" }
}

function resolveDirection(text, targetPref) {
  const source = detectSourceLang(text)
  let targetCode = targetPref && LANG_META[targetPref] ? targetPref : "auto"
  if (targetCode === "auto") {
    targetCode = source.code === "zh-Hans" ? "en" : "zh-Hans"
  } else if (targetCode === source.code) {
    targetCode = source.code === "zh-Hans" ? "en" : "zh-Hans"
  }
  const target = LANG_META[targetCode] || LANG_META["zh-Hans"]
  return {
    source,
    targetCode,
    target,
    langLabel: `${source.label} → ${target.label}`,
  }
}

function isWordLookup(text) {
  return SINGLE_EN_WORD_RE.test(text.trim())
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

async function translateEdge(text, direction) {
  const token = await getEdgeToken()
  const url = `https://api-edge.cognitive.microsofttranslator.com/translate?from=&to=${encodeURIComponent(direction.target.edge)}&api-version=3.0&includeSentenceLength=true`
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

async function translateGoogle(text, direction) {
  const body = new URLSearchParams({
    sl: "auto",
    tl: direction.target.google,
    q: text,
  }).toString()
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

async function translateFree(text, direction) {
  try {
    return {
      translated: await translateEdge(text, direction),
      channel: "Edge 免费直连",
    }
  } catch (edgeErr) {
    try {
      return {
        translated: await translateGoogle(text, direction),
        channel: "Google 免费降级",
      }
    } catch (googleErr) {
      const msg1 = edgeErr instanceof Error ? edgeErr.message : String(edgeErr)
      const msg2 =
        googleErr instanceof Error ? googleErr.message : String(googleErr)
      throw new Error(`免费翻译不可用（Edge: ${msg1}；Google: ${msg2}）`)
    }
  }
}

async function translateTencent(text, prefs, secrets, direction) {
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

  const payload = JSON.stringify({
    SourceText: text,
    Source: "auto",
    Target: direction.target.tencent,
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

async function translateDeeplx(text, prefs, direction) {
  const endpoint = prefs.deeplxUrl.trim()
  if (!endpoint) {
    throw new Error("请先在划词翻译插件页配置 DeepLX 接口地址。")
  }
  const res = await fetchWithTimeout(
    endpoint,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        source_lang: "AUTO",
        target_lang: direction.target.deepl,
      }),
    },
    10000
  )
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    throw new Error(`DeepLX 返回 HTTP ${res.status}`)
  }
  const translated = data?.data || data?.translated_text || data?.text
  if (typeof translated !== "string" || !translated.trim()) {
    throw new Error("DeepLX 未返回有效译文。")
  }
  return { translated: translated.trim(), channel: "DeepLX" }
}

async function translateOpenAi(text, prefs, secrets, direction) {
  const baseUrl = prefs.openaiBaseUrl.trim().replace(/\/+$/, "")
  const apiKey = (secrets.openaiApiKey || "").trim()
  const model = prefs.openaiModel.trim()
  if (!baseUrl || !apiKey || !model) {
    throw new Error("请先在划词翻译插件页配置大模型接口地址、API Key 和模型名称。")
  }
  const basePrompt = prefs.openaiPrompt.trim() || DEFAULT_PROMPT
  const wordMode =
    direction.targetCode === "zh-Hans" && isWordLookup(text)
      ? "\n当输入是单个英文单词时，请按简洁词典格式输出：音标（若有）、词性与常见中文释义，并附 1 条简短双语例句。"
      : ""
  const systemPrompt = `${basePrompt}${wordMode}\n目标语言：${direction.target.prompt}`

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
    22000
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
  return { translated: translated.trim(), channel: `AI · ${model}` }
}

function normalizePrefs(raw) {
  const src = raw && typeof raw === "object" ? raw : {}
  const provider = VALID_PROVIDERS.includes(src.provider)
    ? src.provider
    : "auto"
  const targetLang = VALID_TARGET_LANGS.includes(src.targetLang)
    ? src.targetLang
    : "auto"
  return {
    provider,
    targetLang,
    saveHistory: src.saveHistory !== false,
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
    deeplxUrl: String(src.deeplxUrl ?? "").trim(),
  }
}

export async function activate(host) {
  const cache = new Map()

  function getCached(key) {
    if (!cache.has(key)) return null
    const val = cache.get(key)
    cache.delete(key)
    cache.set(key, val)
    return val
  }

  function setCached(key, value) {
    if (cache.has(key)) cache.delete(key)
    cache.set(key, value)
    if (cache.size > MAX_CACHE) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
  }

  let historyGeneration = 0
  let historyQueue = Promise.resolve()
  function queueHistory(operation) {
    const task = historyQueue.then(operation)
    historyQueue = task.catch(() => {})
    return task
  }
  async function appendHistory(entry) {
    try {
      const list = await host.storage.readJson(HISTORY_FILE, [])
      const items = Array.isArray(list) ? list : []
      const filtered = items.filter(
        (item) =>
          !(
            item?.source === entry.source &&
            item?.targetCode === entry.targetCode
          )
      )
      filtered.unshift(entry)
      await host.storage.writeJson(
        HISTORY_FILE,
        filtered.slice(0, MAX_HISTORY)
      )
    } catch {
      // ignore history write failures
    }
  }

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
      targetLang: prefs.targetLang,
      fallbackToFree: prefs.fallbackToFree,
      saveHistory: prefs.saveHistory,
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
      deeplxUrl: prefs.deeplxUrl,
    }
  }

  async function translateWithChannel(text, overrideTargetLang) {
    const generation = historyGeneration
    const trimmed = String(text ?? "").trim()
    if (!trimmed) throw new Error("待翻译文本为空。")
    const { prefs, secrets } = await loadState()
    const direction = resolveDirection(
      trimmed,
      overrideTargetLang || prefs.targetLang
    )
    const cacheKey = `${prefs.provider}|${direction.targetCode}|${prefs.openaiModel}|${trimmed}`
    const hit = getCached(cacheKey)
    let result
    if (hit) {
      result = { translated: hit.translated, channel: `${hit.channel}（缓存）` }
    } else if (prefs.provider === "auto") {
      result = await translateFree(trimmed, direction)
    } else {
      try {
        if (prefs.provider === "tencent") {
          result = await translateTencent(trimmed, prefs, secrets, direction)
        } else if (prefs.provider === "openAi") {
          result = await translateOpenAi(trimmed, prefs, secrets, direction)
        } else if (prefs.provider === "deeplx") {
          result = await translateDeeplx(trimmed, prefs, direction)
        } else {
          result = await translateFree(trimmed, direction)
        }
      } catch (primaryError) {
        if (prefs.fallbackToFree) {
          const free = await translateFree(trimmed, direction)
          result = {
            translated: free.translated,
            channel: `${free.channel}（降级）`,
          }
        } else {
          throw primaryError
        }
      }
    }

    if (!hit && generation === historyGeneration) setCached(cacheKey, result)
    if (prefs.saveHistory && generation === historyGeneration) await queueHistory(() => appendHistory({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      source: trimmed,
      translated: result.translated,
      channel: result.channel,
      langLabel: direction.langLabel,
      targetCode: direction.targetCode,
      createdAt: Date.now(),
    }))

    return {
      translated: result.translated,
      channel: result.channel,
      langLabel: direction.langLabel,
    }
  }

  const stopTranslation = host.onTranslationRequest?.(async ({ text }) => {
    return await translateWithChannel(text)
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
          if (nextPrefs.provider === "deeplx") {
            let parsed
            try {
              parsed = new URL(nextPrefs.deeplxUrl)
            } catch {
              parsed = null
            }
            if (!parsed || !["http:", "https:"].includes(parsed.protocol)) {
              throw new Error("请输入有效的 DeepLX 接口地址（http/https）。")
            }
          }

          historyGeneration++
          cache.clear()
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
          const targetLang =
            typeof input?.targetLang === "string" &&
            VALID_TARGET_LANGS.includes(input.targetLang)
              ? input.targetLang
              : undefined
          return await translateWithChannel(sample, targetLang)
        },
      },
      getHistory: {
        execute: async () => {
          await historyQueue
          const list = await host.storage.readJson(HISTORY_FILE, [])
          return { items: Array.isArray(list) ? list : [] }
        },
      },
      clearHistory: {
        execute: async () => {
          historyGeneration++
          cache.clear()
          await queueHistory(() => host.storage.writeJson(HISTORY_FILE, []))
          return { ok: true }
        },
      },
    },
    async close() {
      stopTranslation?.()
      historyGeneration++
      await historyQueue
    },
  }
}
