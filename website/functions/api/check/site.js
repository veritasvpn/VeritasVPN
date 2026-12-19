import {
  jsonResponse,
  rateLimit,
  clientIP,
  verifyTurnstile,
  rejectForeignOrigin,
  boundedJSON,
} from "../../_lib/security.js";
import { countRun } from "../../_lib/refs.js";
import {
  SsrfError,
  validatePublicUrl,
  safeFetchHtml,
} from "../../_lib/ssrf.js";
import {
  isSameSite,
  matchTracker,
} from "../../_lib/trackers.js";

const CACHE_TTL_SEC = 3600;
const MAX_COOKIES = 50;
const MAX_THIRD_PARTY_HOSTS = 100;

/** Normalize a validated URL for cache keying (drop fragment, lowercase host). */
export function normalizeCacheUrl(url) {
  const copy = new URL(url.href);
  copy.hash = "";
  return copy.href;
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Parse Set-Cookie headers into cookie names and security flags ONLY.
 * Cookie values are never extracted or returned.
 */
export function parseSetCookies(headers) {
  if (!headers) return [];
  let rawList = [];
  if (typeof headers.getSetCookie === "function") {
    rawList = headers.getSetCookie();
  } else {
    const single = headers.get("set-cookie");
    if (single) {
      // Split combined Set-Cookie headers carefully (ignore commas inside Expires=Day, DD ...)
      rawList = single.split(/,(?=\s*[^;=,\s]+=)/);
    }
  }

  const seen = new Set();
  const cookies = [];
  for (const raw of rawList) {
    if (cookies.length >= MAX_COOKIES) break;
    const parts = String(raw || "").split(";").map((p) => p.trim()).filter(Boolean);
    if (!parts.length) continue;
    const eq = parts[0].indexOf("=");
    if (eq <= 0) continue;
    const name = parts[0].slice(0, eq).trim();
    if (!name || name.length > 256 || seen.has(name)) continue;
    seen.add(name);

    let secure = false;
    let httpOnly = false;
    let sameSite = null;
    for (let i = 1; i < parts.length; i++) {
      const attr = parts[i];
      const lower = attr.toLowerCase();
      if (lower === "secure") secure = true;
      else if (lower === "httponly") httpOnly = true;
      else if (lower.startsWith("samesite=")) {
        const val = attr.slice("samesite=".length).trim().toLowerCase();
        if (val === "strict") sameSite = "Strict";
        else if (val === "lax") sameSite = "Lax";
        else if (val === "none") sameSite = "None";
      }
    }
    cookies.push({ name, secure, httpOnly, sameSite });
  }
  return cookies;
}

/**
 * Extract third-party hosts referenced by <script>, <iframe>, and <img> tags
 * in first-load HTML without executing any script.
 */
export function analyzeHtml(html, finalUrl) {
  if (!html || typeof html !== "string") return [];
  const finalHost = finalUrl.hostname.toLowerCase();
  // Strip HTML comments without a regex replacement (keeps linear time and avoids nested-comment leftovers).
  let cleaned = "";
  let pos = 0;
  while (pos < html.length) {
    const start = html.indexOf("<!--", pos);
    if (start === -1) { cleaned += html.slice(pos); break; }
    cleaned += html.slice(pos, start);
    const end = html.indexOf("-->", start + 4);
    if (end === -1) break;
    pos = end + 3;
  }
  const tagRe = /<(script|iframe|img)\b([^>]*)>/gi;
  const srcRe = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+))/i;

  const byHost = new Map();
  let match;
  while ((match = tagRe.exec(cleaned)) !== null) {
    const tag = match[1].toLowerCase();
    const attrs = match[2] || "";
    const srcMatch = srcRe.exec(attrs);
    if (!srcMatch) continue;
    const rawSrc = (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? "").trim();
    if (!rawSrc) continue;
    let resolved;
    try {
      resolved = new URL(rawSrc, finalUrl.href);
    } catch {
      continue;
    }
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
    const host = resolved.hostname.toLowerCase().replace(/\.$/, "");
    if (!host || isSameSite(host, finalHost)) continue;

    let entry = byHost.get(host);
    if (!entry) {
      if (byHost.size >= MAX_THIRD_PARTY_HOSTS) continue;
      const t = matchTracker(host);
      entry = {
        host,
        tags: [],
        tracker: t ? { name: t.name, category: t.category } : null,
      };
      byHost.set(host, entry);
    }
    if (!entry.tags.includes(tag)) entry.tags.push(tag);
  }

  return [...byHost.values()].sort((a, b) => {
    if (Boolean(a.tracker) !== Boolean(b.tracker)) return a.tracker ? -1 : 1;
    return a.host.localeCompare(b.host);
  });
}

export async function handleSiteCheck(context, deps = {}) {
  const { request, env } = context;
  const foreign = rejectForeignOrigin(request);
  if (foreign) return foreign;

  const doRateLimit = deps.rateLimit || rateLimit;
  const limited = await doRateLimit(request, env, { bucket: "check-site" });
  if (limited) return limited;

  let body;
  try {
    body = await boundedJSON(request, 4096);
  } catch {
    return jsonResponse({ error: "Enter one valid URL." }, 400);
  }

  const ip = clientIP(request);
  const doTurnstile = deps.verifyTurnstile || verifyTurnstile;
  const turnstile = await doTurnstile(env, body && body.turnstile_token, ip).catch(() => ({
    ok: false,
    error: "Verification unavailable",
  }));
  if (!turnstile.ok) {
    return jsonResponse({ error: turnstile.error || "Verification failed" }, 403);
  }

  let validatedUrl;
  try {
    validatedUrl = validatePublicUrl(body && body.url);
  } catch (err) {
    const status = err instanceof SsrfError ? err.status : 400;
    return jsonResponse({ error: err.message || "Enter one valid URL." }, status);
  }

  const cache = deps.cache !== undefined ? deps.cache : (typeof caches !== "undefined" ? caches.default : null);
  const normalized = normalizeCacheUrl(validatedUrl);
  const cacheKeyUrl = "https://site-check-cache.internal/v1/" + (await sha256Hex(normalized));
  const cacheReq = new Request(cacheKeyUrl, { method: "GET" });

  if (cache) {
    try {
      const hit = await cache.match(cacheReq);
      if (hit) {
        const cachedPayload = await hit.json();
        countRun(context, "site");
        return jsonResponse({ ...cachedPayload, cached: true });
      }
    } catch {
      /* cache miss or unavailable */
    }
  }

  let fetched;
  try {
    fetched = await safeFetchHtml(validatedUrl.href, {
      fetchImpl: deps.fetchImpl || fetch,
    });
  } catch (err) {
    if (err instanceof SsrfError) {
      return jsonResponse({ error: err.message }, err.status);
    }
    return jsonResponse({ error: "Could not reach that site right now." }, 502);
  }

  const headers = fetched.headers;
  const cookies = parseSetCookies(headers);
  const thirdPartyHosts = fetched.isHtml ? analyzeHtml(fetched.html, fetched.finalUrl) : [];
  const trackerCount = thirdPartyHosts.filter((h) => h.tracker).length;

  const payload = {
    finalHost: fetched.finalUrl.hostname.toLowerCase(),
    https: fetched.finalUrl.protocol === "https:",
    hsts: Boolean(headers.get("strict-transport-security")),
    headers: {
      csp: Boolean(headers.get("content-security-policy")),
      referrerPolicy: Boolean(headers.get("referrer-policy")),
      permissionsPolicy: Boolean(headers.get("permissions-policy")),
    },
    cookies,
    cookieCount: cookies.length,
    thirdPartyHosts,
    thirdPartyCount: thirdPartyHosts.length,
    trackerCount,
    isHtml: fetched.isHtml,
    truncated: fetched.truncated,
    cached: false,
    checkedAt: new Date().toISOString(),
  };

  if (cache) {
    const toStore = new Response(JSON.stringify(payload), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=" + CACHE_TTL_SEC,
      },
    });
    const putPromise = cache.put(cacheReq, toStore).catch(() => {});
    if (typeof context.waitUntil === "function") context.waitUntil(putPromise);
    else await putPromise;
  }

  countRun(context, "site");
  return jsonResponse(payload);
}

export async function onRequestPost(context) {
  return handleSiteCheck(context);
}

export function onRequest(context) {
  if (context.request.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }
  return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "POST" });
}
