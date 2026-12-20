// @ts-check
// 预览会话运行时（T13，E4 spike 转正）：
// - 随机会话子域 `<sid>.localhost` 与管理端不同 origin；sid 仅小写（DNS 大小写不敏感）
// - Host 校验先于会话校验；未知会话/IP Host 拒绝
// - 完整 CSP（default-src 'none' 全套指令）；预览页可被工作台同源外壳内嵌
// - 桥以同源外部脚本注入（head 内、产物脚本之前），参数走 data 属性；无 head/body 结构明确拒绝
import { randomBytes } from "node:crypto"

const SESSION_PATTERN = /^[a-f0-9]{32}$/

/** @param {unknown} sid */
export const isPreviewSid = (sid) =>
  typeof sid === "string" && SESSION_PATTERN.test(sid)
export const MAX_SESSIONS = 32
// AC09：闲置过期——open 时清扫超时未用会话，反复打开/关闭与比较切换不耗尽上限
const SESSION_TTL_MS = 30 * 60000

export const previewCsp = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "media-src 'self'",
  "connect-src 'self'",
  "frame-src 'none'",
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self' http://127.0.0.1:httpPort http://localhost:httpPort",
]

/** @param {number} httpPort */
export const previewHeaders = (httpPort) => ({
  "content-security-policy": previewCsp
    .join("; ")
    .replaceAll("httpPort", String(httpPort)),
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
})

/** 会话表：sid → {versionId, createdAt, lastUsed}。
 * AC09 生命周期：每次 open 生成独立 sid（Reader 一个实例持有一个会话能力）；
 * 显式 release（归属校验：versionId 不匹配不释放）与闲置过期双通道回收；
 * 上限仅在泄漏场景兜底，超限明确拒绝（不自动挤掉在用会话）。 */
export class PreviewSessions {
  constructor() {
    /** @type {Map<string, {versionId: string, revision:string, createdAt: number, lastUsed: number}>} */
    this.map = new Map()
  }

  /** @param {string} versionId @param {string} revision */
  open(versionId, revision) {
    const now = Date.now()
    for (const [sid, session] of this.map)
      if (now - session.lastUsed > SESSION_TTL_MS) this.map.delete(sid)
    if (this.map.size >= MAX_SESSIONS) {
      throw Object.assign(
        new Error("预览会话已达上限，请关闭闲置预览后重试。"),
        { code: "limit_exceeded" }
      )
    }
    for (let attempt = 0; attempt < 8; attempt++) {
      const sid = randomBytes(16).toString("hex")
      if (this.map.has(sid)) continue
      this.map.set(sid, { versionId, revision, createdAt: now, lastUsed: now })
      return sid
    }
    throw Object.assign(new Error("无法分配独立预览会话，请重试。"), {
      code: "internal_error",
    })
  }

  /** @param {string} sid */
  resolve(sid) {
    if (!isPreviewSid(sid)) return null
    const session = this.map.get(sid)
    if (!session) return null
    const now = Date.now()
    if (now - session.lastUsed > SESSION_TTL_MS) {
      this.map.delete(sid)
      return null
    }
    session.lastUsed = now
    return session
  }

  /** AC09：归属校验的释放——sid 存在且（提供 versionId 时）版本匹配才释放；未知 sid 幂等。 */
  /** @param {string} sid @param {string} [versionId] */
  release(sid, versionId) {
    if (!isPreviewSid(sid)) return false
    const session = this.map.get(sid)
    if (!session) return false
    if (versionId !== undefined && session.versionId !== versionId) return false
    return this.map.delete(sid)
  }

  /** @param {string} sid */
  close(sid) {
    return this.map.delete(sid)
  }
}

/** @param {string | null} hostHeader @param {number} httpPort */
export const isPreviewHost = (hostHeader, httpPort) => {
  if (typeof hostHeader !== "string") return null
  const match = hostHeader.match(/^([a-z0-9.]+):(\d+)$/)
  if (!match) return null
  const [, hostname, port] = match
  if (Number(port) !== Number(httpPort)) return null
  if (hostname === "127.0.0.1" || hostname === "localhost") return null // 管理端
  if (hostname.endsWith(".localhost")) {
    const sid = hostname.slice(0, -".localhost".length)
    if (isPreviewSid(sid)) return sid
  }
  return null
}

/** 桥脚本：体验/评论模式分离；评论模式支持悬停预览、语义归约、已有评论角标与滚动跟随高亮。 */
/** @param {string[]} parentOrigins */
export const bridgeScript = (parentOrigins) => `(() => {
  const parentOrigins = ${JSON.stringify(parentOrigins)};
  let mode = "experience";
  let overlay;
  let overlayTarget = null;
  let hoverOverlay;
  let hoverLabel;
  let badgeNodes = [];
  let currentThreads = [];
  const normText = (value) => (value || "").replace(/\\s+/g, " ").trim();
  const clearOverlay = () => {
    if (overlay) { overlay.remove(); overlay = undefined; }
    overlayTarget = null;
  };
  const clearHover = () => {
    if (hoverOverlay) { hoverOverlay.remove(); hoverOverlay = undefined; }
    if (hoverLabel) { hoverLabel.remove(); hoverLabel = undefined; }
  };
  const clearBadges = () => {
    for (const node of badgeNodes) node.remove();
    badgeNodes = [];
  };
  const isBridgeNode = (el) =>
    !el || el === overlay || el === hoverOverlay || el === hoverLabel || badgeNodes.includes(el);
  const pickTargetElement = (raw) => {
    let el = raw && raw.nodeType === 3 ? raw.parentElement : raw;
    if (!el || el.nodeType !== 1 || isBridgeNode(el)) return null;
    const interactive = el.closest("button,a,input,select,textarea,[role='button'],[role='link'],[role='menuitem'],[role='tab']");
    if (interactive) return interactive;
    const tag = el.tagName ? el.tagName.toLowerCase() : "";
    if (/^(svg|path|circle|rect|line|polygon|polyline|g|use|span|i|em|strong|b|small)$/.test(tag)) {
      const identified = el.closest("[id],h1,h2,h3,h4,p,li,td,th,label,section,article,header,footer,nav,main");
      if (identified && identified !== document.documentElement && identified !== document.body) return identified;
    }
    return el;
  };
  const describe = (element) => {
    const rect = element.getBoundingClientRect();
    return {
      kind: "ui",
      page: location.pathname,
      tag: element.tagName.toLowerCase(),
      id: element.id || "",
      classes: typeof element.className === "string" ? element.className.slice(0, 120) : "",
      text: normText(element.textContent).slice(0, 200),
      attributes: Object.fromEntries(
        Array.from(element.attributes)
          .filter((attribute) => attribute.name !== "style")
          .slice(0, 8)
          .map((attribute) => [attribute.name, attribute.value.slice(0, 80)])
      ),
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
      viewport: { width: innerWidth, height: innerHeight },
    };
  };
  const collect = () => ({
    page: location.pathname,
    elements: Array.from(
      document.querySelectorAll("button,a,input,select,textarea,h1,h2,h3,h4,[role='button']")
    )
      .slice(0, 200)
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          tag: element.tagName.toLowerCase(),
          id: element.id || "",
          text: normText(element.textContent).slice(0, 120),
          rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
        };
      }),
  });
  let parentOrigin = parentOrigins[0];
  let domReady = document.readyState !== "loading";
  let pendingFocus = null;
  let completedRequest = null;
  const reply = (message) => parent.postMessage(message, parentOrigin);
  const failFocus = (message, reason) => {
    completedRequest = { type: "moon-preview-focus-miss", requestId: message.requestId, reason };
    reply(completedRequest);
  };
  const positionBox = (box, rect) => {
    box.style.left = (rect.left + window.scrollX) + "px";
    box.style.top = (rect.top + window.scrollY) + "px";
    box.style.width = Math.max(rect.width, 4) + "px";
    box.style.height = Math.max(rect.height, 4) + "px";
  };
  const paint = (element) => {
    const rect = element.getBoundingClientRect();
    clearOverlay();
    overlayTarget = element;
    overlay = document.createElement("div");
    overlay.style.cssText = "position:absolute;pointer-events:none;z-index:2147483647;border:2px solid #f59e0b;border-radius:4px;background:rgba(245,158,11,.15);box-shadow:0 0 0 3px rgba(245,158,11,.2);";
    positionBox(overlay, rect);
    document.documentElement.appendChild(overlay);
  };
  const paintHover = (element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) { clearHover(); return; }
    if (!hoverOverlay) {
      hoverOverlay = document.createElement("div");
      hoverOverlay.style.cssText = "position:absolute;pointer-events:none;z-index:2147483646;border:2px dashed #0ea5e9;border-radius:4px;background:rgba(14,165,233,.08);";
      document.documentElement.appendChild(hoverOverlay);
    }
    positionBox(hoverOverlay, rect);
    if (!hoverLabel) {
      hoverLabel = document.createElement("div");
      hoverLabel.style.cssText = "position:absolute;pointer-events:none;z-index:2147483647;background:#0f172a;color:#f8fafc;font:600 11px/1.2 ui-monospace,monospace;padding:2px 6px;border-radius:4px;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,.2);";
      document.documentElement.appendChild(hoverLabel);
    }
    const idPart = element.id ? "#" + element.id : "";
    hoverLabel.textContent = "<" + element.tagName.toLowerCase() + idPart + ">";
    const labelTop = Math.max(4, rect.top + window.scrollY - 22);
    hoverLabel.style.left = Math.max(4, rect.left + window.scrollX) + "px";
    hoverLabel.style.top = labelTop + "px";
  };
  const locateElement = (target) => {
    if (!target || typeof target !== "object") return null;
    if (typeof target.id === "string" && target.id) {
      return document.getElementById(target.id);
    }
    if (typeof target.tag !== "string" || !/^[a-z][a-z0-9-]*$/i.test(target.tag)) return null;
    const all = Array.from(document.getElementsByTagName(target.tag));
    if (all.length === 0) return null;
    const wantText = normText(target.text).slice(0, 120);
    const textMatches = wantText
      ? all.filter((el) => normText(el.textContent).slice(0, 120) === wantText)
      : all;
    if (wantText && textMatches.length === 1) return textMatches[0];
    const pool = textMatches.length > 0 ? textMatches : (wantText ? [] : all);
    if (pool.length === 0) return null;
    const wantClasses = typeof target.classes === "string" ? target.classes.split(/\\s+/).filter(Boolean) : [];
    const wantAttrs = target.attributes && typeof target.attributes === "object" ? target.attributes : {};
    const wantRect = target.rect && typeof target.rect === "object" ? target.rect : null;
    let best = null;
    let bestScore = -Infinity;
    for (const el of pool) {
      let score = 0;
      for (const attr of ["name", "aria-label", "placeholder", "type", "href"]) {
        if (typeof wantAttrs[attr] === "string" && wantAttrs[attr] && el.getAttribute(attr) === wantAttrs[attr]) {
          score += 100;
        }
      }
      if (wantClasses.length > 0 && typeof el.className === "string") {
        const clsSet = new Set(el.className.split(/\\s+/));
        for (const token of wantClasses) if (clsSet.has(token)) score += 10;
      }
      if (wantRect && typeof wantRect.x === "number" && typeof wantRect.y === "number") {
        const r = el.getBoundingClientRect();
        const dist = Math.abs(r.x - wantRect.x) + Math.abs(r.y - wantRect.y);
        score -= dist * 0.01;
      }
      if (score > bestScore) { bestScore = score; best = el; }
    }
    return best;
  };
  const renderBadges = () => {
    clearBadges();
    if (!domReady || !Array.isArray(currentThreads) || currentThreads.length === 0) return;
    const grouped = new Map();
    for (const item of currentThreads) {
      if (!item || item.page !== location.pathname) continue;
      const el = locateElement(item);
      if (!el) continue;
      const entry = grouped.get(el) || { open: 0, total: 0 };
      entry.total += 1;
      if (item.open) entry.open += 1;
      grouped.set(el, entry);
    }
    for (const [el, counts] of grouped.entries()) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const badge = document.createElement("div");
      badge.style.cssText = "position:absolute;pointer-events:none;z-index:2147483645;font:600 10px/1 sans-serif;padding:2px 6px;border-radius:9999px;box-shadow:0 1px 4px rgba(0,0,0,.22);color:#fff;" +
        (counts.open > 0 ? "background:#f59e0b;" : "background:#64748b;");
      badge.textContent = String(counts.open > 0 ? counts.open : counts.total);
      badge.style.left = Math.max(2, rect.right + window.scrollX - 18) + "px";
      badge.style.top = Math.max(2, rect.top + window.scrollY - 8) + "px";
      document.documentElement.appendChild(badge);
      badgeNodes.push(badge);
    }
  };
  const applyFocus = (message) => {
    if (typeof message.requestId !== "string" || !message.requestId) return;
    if (!domReady) { pendingFocus = message; return; }
    if (completedRequest?.requestId === message.requestId) { reply(completedRequest); return; }
    const target = message.target;
    if (!target || typeof target.page !== "string") { failFocus(message, "page"); return; }
    let destination;
    try { destination = new URL(target.page, location.href); }
    catch { failFocus(message, "page"); return; }
    if (!target.page.startsWith("/") || target.page.startsWith("//") || destination.origin !== location.origin || destination.search || destination.hash) {
      failFocus(message, "page"); return;
    }
    if (destination.pathname !== location.pathname) {
      try {
        sessionStorage.setItem("moon-preview-pending-focus", JSON.stringify({ ...message, parentOrigin }));
        location.assign(destination.pathname);
      } catch { failFocus(message, "page"); }
      return;
    }
    const element = locateElement(target);
    if (!element) { failFocus(message, "element"); return; }
    element.scrollIntoView({ block: "center" });
    paint(element);
    completedRequest = { type: "moon-preview-focus-ok", requestId: message.requestId };
    reply(completedRequest);
  };
  window.addEventListener("message", (event) => {
    if (event.source !== parent || !parentOrigins.includes(event.origin)) return;
    parentOrigin = event.origin;
    const message = event.data;
    if (!message || typeof message !== "object") return;
    if (message.type === "moon-preview-connect") {
      if (domReady) reply({ type: "moon-preview-ready", page: location.pathname });
    } else if (message.type === "moon-preview-mode") {
      if (message.mode !== "comment" && message.mode !== "experience") return;
      const changed = mode !== message.mode;
      mode = message.mode;
      document.documentElement.style.cursor = mode === "comment" ? "crosshair" : "";
      if (changed && mode === "experience") { clearOverlay(); clearHover(); }
    } else if (message.type === "moon-preview-collect") {
      if (domReady) reply({ type: "moon-preview-inventory", ...collect() });
    } else if (message.type === "moon-preview-threads") {
      currentThreads = Array.isArray(message.threads) ? message.threads : [];
      renderBadges();
    } else if (message.type === "moon-preview-focus") applyFocus(message);
  });
  document.addEventListener(
    "mousemove",
    (event) => {
      if (mode !== "comment") return;
      const target = pickTargetElement(event.target);
      if (!target || target === document.documentElement || target === document.body) {
        clearHover();
        return;
      }
      paintHover(target);
    },
    true
  );
  document.addEventListener(
    "mouseleave",
    () => { if (mode === "comment") clearHover(); },
    true
  );
  document.addEventListener(
    "click",
    (event) => {
      if (mode !== "comment") return;
      event.preventDefault();
      event.stopPropagation();
      const chosen = pickTargetElement(event.target);
      if (!chosen) return;
      const target = describe(chosen);
      clearHover();
      paint(chosen);
      reply({ type: "moon-preview-target", target });
    },
    true
  );
  const postInventory = () => {
    reply({ type: "moon-preview-inventory", ...collect() });
    renderBadges();
    if (overlayTarget && overlay) positionBox(overlay, overlayTarget.getBoundingClientRect());
  };
  let inventoryTimer;
  const observer = new MutationObserver((mutations) => {
    if (mutations.every((m) => isBridgeNode(m.target))) return;
    clearTimeout(inventoryTimer);
    inventoryTimer = setTimeout(postInventory, 800);
  });
  window.addEventListener("resize", () => {
    renderBadges();
    if (overlayTarget && overlay) positionBox(overlay, overlayTarget.getBoundingClientRect());
  });
  const notifyRouteChange = () => {
    clearOverlay();
    clearHover();
    reply({ type: "moon-preview-route", page: location.pathname });
    if (domReady) postInventory();
  };
  const wrapHistory = (fnName) => {
    const orig = history[fnName];
    if (typeof orig !== "function") return;
    history[fnName] = function (...args) {
      const prevPath = location.pathname;
      const ret = orig.apply(this, args);
      if (location.pathname !== prevPath) notifyRouteChange();
      return ret;
    };
  };
  wrapHistory("pushState");
  wrapHistory("replaceState");
  window.addEventListener("popstate", notifyRouteChange);
  window.addEventListener("hashchange", notifyRouteChange);
  const ready = () => {
    domReady = true;
    let restored;
    try {
      const saved = sessionStorage.getItem("moon-preview-pending-focus");
      sessionStorage.removeItem("moon-preview-pending-focus");
      if (saved) restored = JSON.parse(saved);
    } catch {
      reply({ type: "moon-preview-notice", message: "跨页定位记录读取失败，请重新点击意见。" });
    }
    if (restored && parentOrigins.includes(restored.parentOrigin)) parentOrigin = restored.parentOrigin;
    // 新的父层请求优先于导航前的记录；不依赖固定延时猜测DOM是否可用。
    const request = pendingFocus || restored;
    pendingFocus = null;
    if (request) applyFocus(request);
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
    renderBadges();
    reply({ type: "moon-preview-ready", page: location.pathname });
  };
  if (domReady) ready();
  else document.addEventListener("DOMContentLoaded", ready, { once: true });

})();`

/** @param {number} httpPort */
const ORIGINS_JSON = (httpPort) =>
  JSON.stringify([
    `http://127.0.0.1:${httpPort}`,
    `http://localhost:${httpPort}`,
  ])

/** 在合法 HTML 的 head 内、产物脚本之前注入桥引用；结构不合法明确拒绝。 */
/** @param {string} html @param {string} bridgePath @param {number} httpPort */
export const injectBridge = (html, bridgePath, httpPort) => {
  const tag = `<script src="${bridgePath}" data-moon-bridge="1" data-parent-origin='${ORIGINS_JSON(httpPort)}'></script>`
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (match) => `${match}\n  ${tag}`)
  }
  if (/<html[^>]*>/i.test(html)) {
    return html.replace(
      /<html[^>]*>/i,
      (match) => `${match}\n<head>${tag}</head>`
    )
  }
  throw Object.assign(new Error("预览入口缺少 head/html 结构，桥注入失败。"), {
    code: "unsupported_artifact",
  })
}

/** @type {Record<string, string>} */
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
}

/** @param {string} path */
export const assetContentType = (path) => {
  const dot = path.lastIndexOf(".")
  return TYPES[path.slice(dot).toLowerCase()] ?? "application/octet-stream"
}
