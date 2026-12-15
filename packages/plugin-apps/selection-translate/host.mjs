import { execFile } from "node:child_process"
import { createHash, createHmac } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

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
  freeChannel: "googleFirst",
  ocrEngine: "windows",
  ocrHttpUrl: "http://127.0.0.1:1224/api/ocr",
  rapidOcrCliPath: "",
  rapidOcrModelsDir: "",
  visionModel: "",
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
const VALID_FREE_CHANNELS = ["googleFirst", "edgeFirst", "google", "edge"]
const VALID_OCR_ENGINES = ["windows", "umiOcr", "rapidOcr", "vision"]

const KANA_RE = /[\u3040-\u309f\u30a0-\u30ff]/u
const HANGUL_RE = /[\uac00-\ud7af\u1100-\u11ff]/u
const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{323af}]/u
const CYRILLIC_RE = /[\u0400-\u04ff]/u
const LATIN_RE = /[A-Za-z]/
const SINGLE_EN_WORD_RE = /^[A-Za-z][A-Za-z'-]{0,38}$/

function detectSourceLang(text) {
  let kana = 0
  let hangul = 0
  let cjk = 0
  let cyrillic = 0
  let latin = 0
  for (const ch of text) {
    if (KANA_RE.test(ch)) kana++
    else if (HANGUL_RE.test(ch)) hangul++
    else if (CJK_RE.test(ch)) cjk++
    else if (CYRILLIC_RE.test(ch)) cyrillic++
    else if (LATIN_RE.test(ch)) latin++
  }
  if (kana > 0 && kana * 10 >= cjk) return { code: "ja", label: "日语" }
  if (hangul > 0 && hangul * 10 >= cjk) return { code: "ko", label: "韩语" }
  if (
    cjk > 0 &&
    (latin === 0 || (cjk >= 2 && cjk * 3 >= latin) || (latin <= 3 && cjk >= 1))
  ) {
    return { code: "zh-Hans", label: "中文" }
  }
  if (cyrillic > 0 && cyrillic >= latin) return { code: "ru", label: "俄语" }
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

let edgeCooldownUntil = 0

async function translateFree(text, direction, freeChannel = "googleFirst") {
  if (freeChannel === "google") {
    return {
      translated: await translateGoogle(text, direction),
      channel: "Google 免费直连",
    }
  }
  if (freeChannel === "edge") {
    return {
      translated: await translateEdge(text, direction),
      channel: "Edge 免费直连",
    }
  }
  if (freeChannel === "edgeFirst") {
    if (Date.now() < edgeCooldownUntil) {
      return {
        translated: await translateGoogle(text, direction),
        channel: "Google 免费降级",
      }
    }
    try {
      return {
        translated: await translateEdge(text, direction),
        channel: "Edge 免费直连",
      }
    } catch (edgeErr) {
      edgeCooldownUntil = Date.now() + 10 * 60 * 1000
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
  try {
    return {
      translated: await translateGoogle(text, direction),
      channel: "Google 免费直连",
    }
  } catch (googleErr) {
    try {
      return {
        translated: await translateEdge(text, direction),
        channel: "Edge 免费备用",
      }
    } catch (edgeErr) {
      const msg1 =
        googleErr instanceof Error ? googleErr.message : String(googleErr)
      const msg2 = edgeErr instanceof Error ? edgeErr.message : String(edgeErr)
      throw new Error(`免费翻译不可用（Google: ${msg1}；Edge: ${msg2}）`)
    }
  }
}

function extractOcrTextFromJson(data) {
  if (!data || typeof data !== "object") return ""
  if (typeof data.data === "string") return data.data.trim()
  if (Array.isArray(data.data)) {
    return data.data
      .map((item) =>
        typeof item === "string" ? item : String(item?.text ?? "").trim()
      )
      .filter(Boolean)
      .join("\n")
  }
  if (typeof data.text === "string") return data.text.trim()
  if (Array.isArray(data.texts)) {
    return data.texts.map((t) => String(t ?? "").trim()).filter(Boolean).join("\n")
  }
  return ""
}

async function ocrViaHttp(imageBase64, endpointUrl) {
  const url = (endpointUrl || "").trim() || DEFAULT_PREFS.ocrHttpUrl
  const res = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        base64: imageBase64,
        options: { "data.format": "text" },
      }),
    },
    15000
  )
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    throw new Error(`OCR HTTP 服务返回 HTTP ${res.status}`)
  }
  if (data?.code === 101) {
    throw new Error("OCR 服务未在截图区域识别到文字。")
  }
  if (typeof data?.code === "number" && data.code !== 100) {
    throw new Error(`OCR 服务失败（code ${data.code}）：${data?.data || "未知错误"}`)
  }
  const text = extractOcrTextFromJson(data)
  if (!text) {
    throw new Error("OCR HTTP 服务未识别到有效文字。")
  }
  return text
}

async function ocrViaRapidOcrCli(imageBase64, prefs) {
  const cliPath = (prefs.rapidOcrCliPath || "").trim()
  if (!cliPath) {
    throw new Error("请先在划词翻译插件页配置 RapidOCR 可执行文件路径。")
  }
  const dir = await mkdtemp(join(tmpdir(), "moon-ocr-"))
  const pngPath = join(dir, "capture.png")
  try {
    await writeFile(pngPath, Buffer.from(imageBase64, "base64"))
    const args = [`--image_path=${pngPath}`]
    if (prefs.rapidOcrModelsDir?.trim()) {
      args.push(`--models=${prefs.rapidOcrModelsDir.trim()}`)
    }
    const { stdout } = await execFileAsync(cliPath, args, {
      cwd: dirname(cliPath),
      timeout: 20000,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    })
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].startsWith("{")) {
        try {
          const parsed = JSON.parse(lines[i])
          const extracted = extractOcrTextFromJson(parsed)
          if (extracted) return extracted
          if (parsed?.code === 101) {
            throw new Error("RapidOCR 未在截图区域识别到文字。")
          }
        } catch (err) {
          if (err instanceof Error && err.message.includes("未在截图区域")) {
            throw err
          }
        }
      }
    }
    const plain = lines.join("\n").trim()
    if (!plain) {
      throw new Error("RapidOCR 未返回识别文本。")
    }
    return plain
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

async function translateVisionOpenAi(imageBase64, prefs, secrets) {
  const baseUrl = prefs.openaiBaseUrl.trim().replace(/\/+$/, "")
  const apiKey = (secrets.openaiApiKey || "").trim()
  const model = (prefs.visionModel || prefs.openaiModel || "").trim()
  if (!baseUrl || !apiKey || !model) {
    throw new Error("使用视觉模型识图翻译时，请先配置 OpenAI 兼容接口地址、API Key 和模型名称。")
  }
  const targetLabel =
    prefs.targetLang && prefs.targetLang !== "auto" && LANG_META[prefs.targetLang]
      ? LANG_META[prefs.targetLang].prompt
      : "简体中文（若原文主要为中文则翻译为 English）"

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
        temperature: 0.1,
        messages: [
          {
            role: "system",
            content:
              `你是专业 OCR 与翻译助手。请准确识别图片中的文字，并翻译为${targetLabel}。` +
              `请严格按以下 JSON 格式输出，不要包含 markdown 代码块：\n{"source":"识别出的原文","translated":"译文"}`,
          },
          {
            role: "user",
            content: [
              { type: "text", text: "请识别并翻译这张截图中的文字。" },
              {
                type: "image_url",
                image_url: { url: `data:image/png;base64,${imageBase64}` },
              },
            ],
          },
        ],
      }),
    },
    30000
  )
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    const errMsg = data?.error?.message || `HTTP ${res.status}`
    throw new Error(`视觉模型识图失败：${errMsg}`)
  }
  const raw = String(data?.choices?.[0]?.message?.content ?? "").trim()
  if (!raw) throw new Error("视觉模型未返回有效结果。")
  let sourceText = ""
  let translated = raw
  const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim()
  try {
    const parsed = JSON.parse(cleaned)
    if (typeof parsed?.translated === "string" && parsed.translated.trim()) {
      translated = parsed.translated.trim()
      if (typeof parsed?.source === "string") {
        sourceText = parsed.source.trim()
      }
    }
  } catch {
    // keep raw text as translated output
  }
  const direction = resolveDirection(sourceText || translated, prefs.targetLang)
  return {
    translated,
    sourceText,
    channel: `VLM · ${model}`,
    langLabel: sourceText ? direction.langLabel : `识图 → ${direction.target.label}`,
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
    freeChannel: VALID_FREE_CHANNELS.includes(src.freeChannel)
      ? src.freeChannel
      : "googleFirst",
    ocrEngine: VALID_OCR_ENGINES.includes(src.ocrEngine)
      ? src.ocrEngine
      : "windows",
    ocrHttpUrl:
      String(src.ocrHttpUrl ?? DEFAULT_PREFS.ocrHttpUrl).trim() ||
      DEFAULT_PREFS.ocrHttpUrl,
    rapidOcrCliPath: String(src.rapidOcrCliPath ?? "").trim(),
    rapidOcrModelsDir: String(src.rapidOcrModelsDir ?? "").trim(),
    visionModel: String(src.visionModel ?? "").trim(),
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
      freeChannel: prefs.freeChannel,
      ocrEngine: prefs.ocrEngine,
      ocrHttpUrl: prefs.ocrHttpUrl,
      rapidOcrCliPath: prefs.rapidOcrCliPath,
      rapidOcrModelsDir: prefs.rapidOcrModelsDir,
      visionModel: prefs.visionModel,
    }
  }

  async function translateWithChannel(text, overrideTargetLang, generation = historyGeneration) {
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
      result = await translateFree(trimmed, direction, prefs.freeChannel)
    } else {
      try {
        if (prefs.provider === "tencent") {
          result = await translateTencent(trimmed, prefs, secrets, direction)
        } else if (prefs.provider === "openAi") {
          result = await translateOpenAi(trimmed, prefs, secrets, direction)
        } else if (prefs.provider === "deeplx") {
          result = await translateDeeplx(trimmed, prefs, direction)
        } else {
          result = await translateFree(trimmed, direction, prefs.freeChannel)
        }
      } catch (primaryError) {
        if (prefs.fallbackToFree) {
          const free = await translateFree(trimmed, direction, prefs.freeChannel)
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

  const stopTranslation = host.onTranslationRequest?.(async (req) => {
    const generation = historyGeneration
    const fallbackText = String(req?.text ?? "").trim()
    const imageBase64 =
      typeof req?.imageBase64 === "string" ? req.imageBase64.trim() : ""
    const isScreenshot = req?.sourceKind === "screenshot"

    if (isScreenshot && imageBase64) {
      const { prefs, secrets } = await loadState()
      if (prefs.ocrEngine === "vision") {
        let visionResult
        try {
          visionResult = await translateVisionOpenAi(imageBase64, prefs, secrets)
        } catch (visionErr) {
          if (!fallbackText || !prefs.fallbackToFree) throw visionErr
        }
        if (visionResult) {
          if (prefs.saveHistory && generation === historyGeneration) {
            await queueHistory(() =>
              appendHistory({
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                source: visionResult.sourceText || "[截图识图]",
                translated: visionResult.translated,
                channel: visionResult.channel,
                langLabel: visionResult.langLabel,
                targetCode: prefs.targetLang,
                createdAt: Date.now(),
              })
            )
          }
          return visionResult
        }
      } else if (prefs.ocrEngine === "umiOcr") {
        const recognized = await ocrViaHttp(imageBase64, prefs.ocrHttpUrl)
        const res = await translateWithChannel(recognized, undefined, generation)
        return { ...res, sourceText: recognized }
      } else if (prefs.ocrEngine === "rapidOcr") {
        const recognized = await ocrViaRapidOcrCli(imageBase64, prefs)
        const res = await translateWithChannel(recognized, undefined, generation)
        return { ...res, sourceText: recognized }
      }
    }

    if (!fallbackText) {
      throw new Error("未在截图区域识别到文字。")
    }
    const res = await translateWithChannel(fallbackText, undefined, generation)
    return isScreenshot ? { ...res, sourceText: fallbackText } : res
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
          if (nextPrefs.provider === "openAi" || nextPrefs.ocrEngine === "vision") {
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
            if (!nextPrefs.openaiModel && (nextPrefs.provider === "openAi" || !nextPrefs.visionModel)) {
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
          if (nextPrefs.ocrEngine === "umiOcr") {
            let parsed
            try {
              parsed = new URL(nextPrefs.ocrHttpUrl)
            } catch {
              parsed = null
            }
            if (!parsed || !["http:", "https:"].includes(parsed.protocol)) {
              throw new Error(
                "请输入有效的 Umi-OCR / RapidOCR HTTP 接口地址（http/https）。"
              )
            }
          }
          if (nextPrefs.ocrEngine === "rapidOcr" && !nextPrefs.rapidOcrCliPath) {
            throw new Error("使用 RapidOCR 本地命令行时，请填写可执行文件路径。")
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
