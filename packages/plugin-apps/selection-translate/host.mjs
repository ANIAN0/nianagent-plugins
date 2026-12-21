import { agentTools } from "./agent-tools.mjs"
import { AsyncLocalStorage } from "node:async_hooks"
import { createHash, createHmac, randomUUID } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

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

const requests = new AsyncLocalStorage()
function checkRequest() {
  requests.getStore()?.signal?.throwIfAborted()
}

async function fetchWithTimeout(url, init = {}, timeoutMs = 10000) {
  const signal = requests.getStore()?.signal
  const timeout = AbortSignal.timeout(timeoutMs)
  return fetch(url, {
    ...init,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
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

const cooldowns = new Map()
function failureKind(error) {
  const message = String(error?.message ?? "")
  if (/429/.test(message)) return "请求限流"
  if (/401|403/.test(message)) return "鉴权失败"
  if (/404/.test(message)) return "接口不可用"
  if (error?.name === "TimeoutError") return "请求超时"
  if (error instanceof TypeError) return "网络异常"
  return "服务异常"
}
async function translateFree(text, direction, freeChannel = "googleFirst") {
  const order =
    freeChannel === "edgeFirst"
      ? ["Edge", "Google"]
      : freeChannel === "googleFirst"
        ? ["Google", "Edge"]
        : [freeChannel === "edge" ? "Edge" : "Google"]
  const errors = []
  for (const name of order) {
    checkRequest()
    const until = cooldowns.get(name) ?? 0
    if (!requests.getStore()?.fresh && until > Date.now()) {
      errors.push(
        name +
          " 冷却中，" +
          Math.ceil((until - Date.now()) / 1000) +
          " 秒后重试"
      )
      continue
    }
    try {
      const translated = await (
        name === "Edge" ? translateEdge : translateGoogle
      )(text, direction)
      cooldowns.delete(name)
      return {
        translated,
        channel:
          name +
          " 免费直连" +
          (errors.length ? "（备用，" + errors.join("、") + "）" : ""),
        degraded: errors.length > 0,
      }
    } catch (error) {
      checkRequest()
      const reason = failureKind(error)
      cooldowns.set(
        name,
        Date.now() +
          (reason === "请求限流"
            ? 60000
            : reason === "接口不可用"
              ? 600000
              : 15000)
      )
      errors.push(name + " " + reason + "（" + error.message + "）")
    }
  }
  throw new Error("免费翻译不可用：" + errors.join("、"))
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
    return data.texts
      .map((t) => String(t ?? "").trim())
      .filter(Boolean)
      .join("\n")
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
  return parseOcrResult(data)
}

function parseOcrResult(data) {
  if (data?.code != null && Number(data.code) === 101)
    throw new Error("截图区域未识别到文字。")
  if (
    data?.error ||
    data?.success === false ||
    (data?.code != null && Number(data.code) !== 100)
  ) {
    throw new Error(
      "OCR 识别失败，请检查模型和服务配置（状态 " +
        String(data.code ?? "异常").slice(0, 16) +
        "）。"
    )
  }
  const text = extractOcrTextFromJson(data)
  if (!text) throw new Error("OCR 未返回有效识别文本。")
  return text
}

function parseCliOutput(stdout) {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const response = lines.findLast((line) => line.startsWith("{"))
  if (response || /^\[\s*(?:\{|")/.test(stdout.trim())) {
    let data
    try {
      data = JSON.parse(stdout.trim())
    } catch {
      try {
        data = JSON.parse(response)
      } catch {
        throw new Error("RapidOCR 返回的 JSON 格式错误。")
      }
    }
    return parseOcrResult(data)
  }
  const text = lines
    .filter((line) => !/^\[?(?:INFO|DEBUG|WARN(?:ING)?)\b/i.test(line))
    .join("\n")
  if (
    !text ||
    /^\[?(?:error\b|fatal\b|traceback\b|exception\b|错误|模型加载失败)|(?:failed to load|model load failed)/im.test(
      text
    )
  )
    throw new Error("RapidOCR 无有效文本，请检查模型和输出格式。")
  return text
}

async function ocrViaRapidOcrCli(imageBase64, prefs, processes) {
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
    const { stdout, code } = await processes.exec({
      binary: cliPath,
      signal: requests.getStore()?.signal,
      args,
      cwd: dirname(cliPath),
      label: "RapidOCR",
      timeoutMs: 20000,
      maxStdoutBytes: 4 * 1024 * 1024,
      maxStderrBytes: 4 * 1024 * 1024,
    })
    checkRequest()
    if (code !== 0) throw new Error(`RapidOCR 执行失败（退出码 ${code}）`)
    return parseCliOutput(stdout)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

async function translateVisionOpenAi(imageBase64, prefs, secrets) {
  const baseUrl = prefs.openaiBaseUrl.trim().replace(/\/+$/, "")
  const apiKey =
    secrets.openaiOrigin === serviceOrigin(baseUrl) ? secrets.openaiApiKey : ""
  const model = (prefs.visionModel || prefs.openaiModel || "").trim()
  if (!baseUrl || !apiKey || !model) {
    throw new Error(
      "使用视觉模型识图翻译时，请先配置 OpenAI 兼容接口地址、API Key 和模型名称。"
    )
  }
  const targetLabel =
    prefs.targetLang &&
    prefs.targetLang !== "auto" &&
    LANG_META[prefs.targetLang]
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
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim()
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
    langLabel: sourceText
      ? direction.langLabel
      : `识图 → ${direction.target.label}`,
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
  const apiKey =
    secrets.openaiOrigin === serviceOrigin(baseUrl) ? secrets.openaiApiKey : ""
  const model = prefs.openaiModel.trim()
  if (!baseUrl || !apiKey || !model) {
    throw new Error(
      "请先在划词翻译插件页配置大模型接口地址、API Key 和模型名称。"
    )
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

function serviceOrigin(value) {
  try {
    const url = new URL(value)
    if (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
    )
      return url.origin
  } catch {}
  return ""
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
    visionFallback: src.visionFallback ?? src.fallbackToFree !== false,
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

  let historyWarning = ""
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
      if (!Array.isArray(list)) throw new Error("历史记录格式错误。")
      const items = list
      const filtered = items.filter(
        (item) =>
          !(
            item?.source === entry.source &&
            item?.targetCode === entry.targetCode
          )
      )
      if (requests.getStore()?.signal?.aborted) return
      filtered.unshift(entry)
      await host.storage.writeJson(HISTORY_FILE, filtered.slice(0, MAX_HISTORY))
      historyWarning = ""
    } catch {
      historyWarning = "翻译已完成，但历史记录未能保存。请检查本地存储。"
    }
  }

  // The preferences rename commits the matching credential revision.
  let stateQueue = Promise.resolve()
  function serialize(operation) {
    const task = stateQueue.then(operation)
    stateQueue = task.catch(() => {})
    return task
  }
  async function readState() {
    const saved = await host.storage.readJson(PREFS_FILE, {})
    if (!saved || typeof saved !== "object" || Array.isArray(saved))
      throw new Error("翻译配置格式错误，已保留原文件。")
    const prefs = normalizePrefs(saved)
    let secrets = (await host.secrets.getGroup(SECRET_GROUP)) || {}
    const revision = saved.revision || ""
    if (secrets.pendingRevision) {
      secrets = JSON.parse(
        secrets.pendingRevision === revision
          ? secrets.pending
          : secrets.previous
      )
      await host.secrets.setGroup(SECRET_GROUP, secrets)
    }
    if ((secrets.revision || "") !== revision)
      throw new Error("配置与密钥版本不一致，请检查本地配置。")
    const origin = serviceOrigin(prefs.openaiBaseUrl)
    if (
      secrets.openaiApiKey &&
      !secrets.openaiOrigin &&
      origin &&
      serviceOrigin(saved.openaiBaseUrl) === origin &&
      !revision
    ) {
      secrets = { ...secrets, openaiOrigin: origin }
      await host.secrets.setGroup(SECRET_GROUP, secrets)
    }
    return {
      prefs,
      revision,
      secrets: {
        revision,
        tencentSecretKey: secrets.tencentSecretKey || "",
        openaiApiKey:
          origin && origin === secrets.openaiOrigin
            ? secrets.openaiApiKey || ""
            : "",
        openaiOrigin: origin,
      },
    }
  }
  function loadState() {
    return serialize(readState)
  }

  function formatPublicState(prefs, secrets) {
    return {
      revision: secrets.revision,
      provider: prefs.provider,
      targetLang: prefs.targetLang,
      fallbackToFree: prefs.fallbackToFree,
      visionFallback: prefs.visionFallback,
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

  async function translateWithChannel(
    text,
    overrideTargetLang,
    generation = historyGeneration,
    prefix = ""
  ) {
    const trimmed = String(text ?? "").trim()
    if (!trimmed) throw new Error("待翻译文本为空。")
    const context = requests.getStore()
    const { prefs, secrets, revision } = context?.state ?? (await loadState())
    checkRequest()
    if (context?.revision !== undefined && context.revision !== revision)
      throw new Error("配置已变化，请重新打开插件后再翻译。")
    const direction = resolveDirection(
      trimmed,
      overrideTargetLang || prefs.targetLang
    )
    const cacheKey =
      revision +
      "|" +
      `${prefs.provider}|${direction.targetCode}|${prefs.openaiModel}|${trimmed}`
    const hit = !context?.fresh && getCached(cacheKey)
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
        checkRequest()
        if (prefs.fallbackToFree) {
          const free = await translateFree(
            trimmed,
            direction,
            prefs.freeChannel
          )
          result = {
            translated: free.translated,
            degraded: true,
            channel:
              free.channel +
              "（主渠道" +
              failureKind(primaryError) +
              "，已降级）",
          }
        } else {
          throw primaryError
        }
      }
    }

    checkRequest()
    if (!hit && !result.degraded && generation === historyGeneration)
      setCached(cacheKey, result)
    if (prefix) result = { ...result, channel: prefix + result.channel }
    if (prefs.saveHistory && generation === historyGeneration)
      await queueHistory(() =>
        appendHistory({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          source: trimmed,
          translated: result.translated,
          channel: result.channel,
          langLabel: direction.langLabel,
          targetCode: direction.targetCode,
          createdAt: Date.now(),
        })
      )

    return {
      translated: result.translated,
      channel: result.channel,
      langLabel: direction.langLabel,
    }
  }

  let active
  const stopTranslation = host.onTranslationRequest?.(
    async (req) => {
      const release = host.keepAlive?.()
      try {
        return await handleDesktop(req)
      } finally {
        release?.()
      }
    },
    { capturePlan: true }
  )
  async function handleDesktop(req) {
    if (req.sourceKind === "cancel") {
      if (!active || req.id > active.id) {
        active?.controller.abort()
        active = { id: req.id, controller: new AbortController() }
      }
      if (active.id === req.id) active.controller.abort()
      return
    }
    if (
      active &&
      (req.id < active.id ||
        (req.id === active.id && active.controller.signal.aborted))
    )
      return
    active?.controller.abort()
    const controller = new AbortController()
    const generation =
      active?.id === req.id ? active.generation : historyGeneration
    active = { id: req.id, controller, generation }
    const state = await loadState()
    controller.signal.throwIfAborted()
    if (req.sourceKind === "capturePlan") {
      const { ocrEngine, visionFallback } = state.prefs
      return {
        captureMode:
          ocrEngine === "windows"
            ? "text"
            : ocrEngine === "vision" && visionFallback
              ? "both"
              : "image",
        revision: state.revision,
      }
    }
    if (req.revision !== undefined && req.revision !== state.revision)
      throw new Error("截图期间配置已改变，请重新截图。")
    return requests.run({ signal: controller.signal, state }, () =>
      translateRequest(req, state, generation)
    )
  }
  async function translateRequest(req, { prefs, secrets }, generation) {
    const fallbackText = String(req?.text ?? "").trim()
    const imageBase64 =
      typeof req?.imageBase64 === "string" ? req.imageBase64.trim() : ""
    const isScreenshot = req?.sourceKind === "screenshot"

    if (isScreenshot && imageBase64) {
      if (prefs.ocrEngine === "vision") {
        let visionResult
        try {
          visionResult = await translateVisionOpenAi(
            imageBase64,
            prefs,
            secrets
          )
        } catch (visionErr) {
          checkRequest()
          if (!fallbackText || !prefs.visionFallback) throw visionErr
        }
        if (visionResult) {
          checkRequest()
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
        const res = await translateWithChannel(
          recognized,
          undefined,
          generation
        )
        return { ...res, sourceText: recognized }
      } else if (prefs.ocrEngine === "rapidOcr") {
        const recognized = await ocrViaRapidOcrCli(
          imageBase64,
          prefs,
          host.processes
        )
        const res = await translateWithChannel(
          recognized,
          undefined,
          generation
        )
        return { ...res, sourceText: recognized }
      }
    }

    if (!fallbackText) {
      throw new Error("未在截图区域识别到文字。")
    }
    const res = await translateWithChannel(
      fallbackText,
      undefined,
      generation,
      isScreenshot && prefs.ocrEngine === "vision"
        ? "视觉识别失败，Windows OCR · "
        : ""
    )
    return isScreenshot ? { ...res, sourceText: fallbackText } : res
  }
  if (stopTranslation) host.scope.onDispose(stopTranslation)

  const application = {
    status: () => "划词翻译（Alt+1）与截图翻译（Alt+2）已就绪",
    operations: {
      getPreferences: {
        execute: async () => {
          const { prefs, secrets } = await loadState()
          return formatPublicState(prefs, secrets)
        },
      },
      savePreferences: {
        execute: (input, _context, signal) =>
          serialize(async () => {
            signal?.throwIfAborted()
            const current = await readState()
            if (
              input.revision !== undefined &&
              input.revision !== current.revision
            )
              throw new Error("配置已更新，请重新打开插件后再保存。")
            const nextPrefs = normalizePrefs({
              ...current.prefs,
              ...input,
            })
            const origin = serviceOrigin(nextPrefs.openaiBaseUrl)
            const nextSecrets = {
              ...current.secrets,
              openaiOrigin: origin,
              revision: randomUUID(),
            }
            if (origin !== current.secrets.openaiOrigin)
              nextSecrets.openaiApiKey = ""
            if (input.clearTencentSecretKey) {
              nextSecrets.tencentSecretKey = ""
            } else if (
              typeof input.tencentSecretKey === "string" &&
              input.tencentSecretKey.trim()
            ) {
              nextSecrets.tencentSecretKey = input.tencentSecretKey.trim()
            }
            if (!origin && input.openaiApiKey?.trim())
              throw new Error("请先填写有效的服务地址。")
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
              throw new Error(
                "使用腾讯云翻译时，请填写 SecretId 和 SecretKey。"
              )
            }
            if (
              nextPrefs.provider === "openAi" ||
              nextPrefs.ocrEngine === "vision"
            ) {
              let parsed
              try {
                parsed = new URL(nextPrefs.openaiBaseUrl)
              } catch {
                parsed = null
              }
              if (!parsed || !origin) {
                throw new Error(
                  "请输入有效的 OpenAI 兼容接口地址（如 https://api.deepseek.com/v1）。"
                )
              }
              if (!nextSecrets.openaiApiKey) {
                throw new Error("使用大模型翻译时，请填写 API Key。")
              }
              if (
                !nextPrefs.openaiModel &&
                (nextPrefs.provider === "openAi" || !nextPrefs.visionModel)
              ) {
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
            if (
              nextPrefs.ocrEngine === "rapidOcr" &&
              !nextPrefs.rapidOcrCliPath
            ) {
              throw new Error(
                "使用 RapidOCR 本地命令行时，请填写可执行文件路径。"
              )
            }

            signal?.throwIfAborted()
            await host.secrets.setGroup(
              SECRET_GROUP,
              {
                pendingRevision: nextSecrets.revision,
                pending: JSON.stringify(nextSecrets),
                previous: JSON.stringify(current.secrets),
              },
              { signal }
            )
            try {
              await host.storage.writeJson(
                PREFS_FILE,
                { ...nextPrefs, revision: nextSecrets.revision },
                { signal }
              )
            } finally {
              const committed = await readState()
              if (committed.revision === nextSecrets.revision) {
                historyGeneration++
                cache.clear()
              }
            }
            return formatPublicState(nextPrefs, nextSecrets)
          }),
      },
      testTranslate: {
        execute: async (input, _context, signal) => {
          const sample =
            typeof input?.text === "string" && input.text.trim()
              ? input.text.trim()
              : "Hello, world! Screenshot OCR and translation are working."
          const targetLang =
            typeof input?.targetLang === "string" &&
            VALID_TARGET_LANGS.includes(input.targetLang)
              ? input.targetLang
              : undefined
          return requests.run(
            { signal, fresh: true, revision: input?.revision },
            () => translateWithChannel(sample, targetLang)
          )
        },
      },
      getHistory: {
        execute: async () => {
          await historyQueue
          const list = await host.storage.readJson(HISTORY_FILE, [])
          if (!Array.isArray(list))
            throw new Error("历史记录格式错误，已保留原文件。")
          return { items: list.slice(0, MAX_HISTORY), warning: historyWarning }
        },
      },
      clearHistory: {
        execute: async () => {
          historyGeneration++
          cache.clear()
          await queueHistory(async () => {
            await host.storage.writeJson(HISTORY_FILE, [])
            historyWarning = ""
          })
          return { ok: true }
        },
      },
    },
    async close() {
      stopTranslation?.()
      active?.controller.abort()
      await stateQueue
      cache.clear()
      cooldowns.clear()
      edgeTokenCache = { token: "", expiresAt: 0 }
      historyGeneration++
      await historyQueue
    },
  }
  return agentTools.bind(application, {
    ...application.operations,
    translateImage: {
      async execute(input, _context, signal) {
        const state = await loadState()
        signal?.throwIfAborted()
        if (state.prefs.ocrEngine === "windows" && !input.text?.trim())
          throw new Error("Windows OCR 需要桌面选区，请提供已识别的 text 或使用图片识别渠道。")
        return requests.run({ signal, state }, () =>
          translateRequest({ ...input, sourceKind: "screenshot" }, state, historyGeneration)
        )
      },
    },
  })
}
