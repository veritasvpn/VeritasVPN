/* Shared helpers for /check tools */

import { EGRESS_URL } from "/js/egress-probe.js";
import {
  classifyIceCandidate,
  isPrivateIP,
  parseSni,
} from "/js/check-verdict.js";

export { isPrivateIP };

export function pageLang() {
  if (typeof document === "undefined") return "en";
  const lang = String(document.documentElement.lang || "en").toLowerCase();
  return lang.startsWith("es") ? "es" : "en";
}

// Only the page's own language is downloaded (the other copy file is never needed on that page).
const { copy: PAGE_COPY } = pageLang() === "es"
  ? await import("/js/check-copy.es.js")
  : await import("/js/check-copy.en.js");

export function checkCopy() {
  return PAGE_COPY;
}

// Fixed messages that our own check endpoints send. Each maps to a key in the
// page copy, so the visitor reads it in the page language and never a status code.
const SERVER_ERROR_IDS = {
  "Too many requests. Try again shortly.": "rateLimited",
  "Rate limit unavailable. Try again shortly.": "rateLimitedLater",
  "Cross-origin requests are not allowed": "sameOrigin",
  "Cross-origin requests are not allowed.": "sameOrigin",
  "Verification required": "verifyNeeded",
  "Complete the verification challenge, then try again.": "verifyNeeded",
  "Verification failed": "verifyFailed",
  "Verification failed.": "verifyFailed",
  "Verification unavailable": "verifyDown",
  "Verification is unavailable. Try again later.": "verifyDown",
  "Enter a valid email address.": "invalidEmail",
  "Breach check is temporarily unavailable.": "breachDown",
  "Breach check is temporarily unavailable. Try again later.": "breachDown",
  "Too many checks. Try again in a minute.": "phishRate",
  "Enter one valid URL.": "phishUrlInvalid",
  "Enter an HTTP or HTTPS URL under 2,048 characters.": "phishUrlLength",
  "Enter a complete URL beginning with http:// or https://.": "phishUrlShape",
  "URLs containing a username or password are not accepted.": "phishCreds",
  "Only the standard web ports (80 and 443) can be checked.": "phishPort",
  "Enter a valid public hostname.": "phishHost",
  "Private, local, and reserved network addresses cannot be checked.": "phishPrivateIp",
  "The hostname could not be resolved.": "phishUnresolved",
  "The hostname resolves to a private, local, or reserved address and cannot be checked.": "phishResolvesPrivate",
  "VeritasVPN addresses cannot be checked with this tool.": "siteOwnDomain",
  "The site took too long to respond.": "siteTimeout",
  "Could not reach that site right now.": "siteUnreachable",
  "Could not read that site right now.": "siteUnreachable",
  "Could not follow the site's redirect.": "siteRedirect",
  "The site redirected too many times.": "siteTooManyRedirects",
};

/** An error that carries a copy key, so the page shows its own sentence. */
export function checkError(id) {
  const err = new Error(id);
  err.checkId = id;
  return err;
}

/** Fill {name} placeholders in a copy string. */
export function fillCopy(text, values = {}) {
  return String(text).replace(/\{(\w+)\}/g, (match, key) => (key in values ? String(values[key]) : match));
}

/**
 * Show a descriptive sentence. Never the raw status code from fetchJson.
 */
export function describeCheckError(err, copy = checkCopy()) {
  if (err && typeof err.checkId === "string" && typeof copy[err.checkId] === "string") {
    return copy[err.checkId];
  }
  const msg = err && typeof err.message === "string" ? err.message.trim() : "";
  const id = SERVER_ERROR_IDS[msg];
  if (id && typeof copy[id] === "string") return copy[id];
  return copy.failed;
}

/**
 * @param {HTMLElement | null} el
 * @param {string} state
 * @param {string} text
 * @param {{ progress?: number, total?: number }} [opts]
 */
export function setStatus(el, state, text, opts = {}) {
  if (!el) return;
  el.dataset.state = state || "";
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");

  if (state === "running") {
    el.replaceChildren();
    const wrap = document.createElement("div");
    wrap.className = "check-loading";

    const spinner = document.createElement("span");
    spinner.className = "check-spinner";
    spinner.setAttribute("aria-hidden", "true");

    const copy = document.createElement("div");
    copy.className = "check-loading-copy";

    const msg = document.createElement("span");
    msg.className = "check-loading-text";
    msg.textContent = text || "Working…";
    copy.append(msg);

    const total = Number(opts.total);
    const progress = Number(opts.progress);
    if (Number.isFinite(total) && total > 0 && Number.isFinite(progress)) {
      const clamped = Math.max(0, Math.min(progress, total));
      const meta = document.createElement("span");
      meta.className = "check-loading-meta";
      const ofWord = String(document.documentElement.lang || "").toLowerCase().startsWith("es") ? "de" : "of";
      meta.textContent = `${clamped} ${ofWord} ${total}`;
      copy.append(meta);

      const bar = document.createElement("div");
      bar.className = "check-progress";
      bar.setAttribute("role", "progressbar");
      bar.setAttribute("aria-valuemin", "0");
      bar.setAttribute("aria-valuemax", String(total));
      bar.setAttribute("aria-valuenow", String(clamped));
      bar.setAttribute("aria-label", text || "Progress");
      const fill = document.createElement("div");
      fill.className = "check-progress-fill";
      fill.style.width = `${(clamped / total) * 100}%`;
      bar.append(fill);
      wrap.append(spinner, copy, bar);
    } else {
      wrap.append(spinner, copy);
    }

    el.append(wrap);
    return;
  }

  el.textContent = text || "";
}

/**
 * Toggle primary check button busy state with inline spinner.
 * @param {HTMLButtonElement | null} btn
 * @param {boolean} busy
 * @param {string} [busyLabel]
 */
export function setCheckBusy(btn, busy, busyLabel = "Working…") {
  if (!btn) return;
  if (!btn.dataset.idleLabel) {
    btn.dataset.idleLabel = btn.textContent.trim() || "Run check";
  }
  btn.disabled = Boolean(busy);
  btn.setAttribute("aria-busy", busy ? "true" : "false");
  btn.classList.toggle("is-busy", Boolean(busy));

  if (busy) {
    btn.replaceChildren();
    const spinner = document.createElement("span");
    spinner.className = "check-spinner check-spinner--btn";
    spinner.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.textContent = busyLabel;
    btn.append(spinner, label);
  } else {
    btn.textContent = btn.dataset.idleLabel;
  }
}

/**
 * Placeholder result rows while a check is in flight.
 * @param {HTMLElement | null} listEl
 * @param {number} [count]
 */
export function showResultSkeletons(listEl, count = 4) {
  if (!listEl) return;
  listEl.classList.add("is-loading");
  listEl.replaceChildren();
  for (let i = 0; i < count; i += 1) {
    const li = document.createElement("li");
    li.className = "check-skeleton";
    li.setAttribute("aria-hidden", "true");
    const lineSm = document.createElement("span");
    lineSm.className = "check-skeleton-line check-skeleton-line--sm";
    const line = document.createElement("span");
    line.className = "check-skeleton-line";
    li.append(lineSm, line);
    listEl.append(li);
  }
}

export function clearResults(listEl) {
  if (!listEl) return;
  listEl.classList.remove("is-loading");
  listEl.replaceChildren();
}

/**
 * Plain-language “what this means” block after a check finishes.
 * @param {HTMLElement | null} el
 * @param {{ title: string, body: string, state?: string } | null} outcome
 */
export function setOutcome(el, outcome) {
  if (!el) return;
  if (!outcome) {
    el.hidden = true;
    el.dataset.state = "";
    el.replaceChildren();
    return;
  }
  el.hidden = false;
  el.dataset.state = outcome.state || "";
  el.replaceChildren();
  const title = document.createElement("h3");
  title.textContent = outcome.title;
  const body = document.createElement("p");
  body.textContent = outcome.body;
  el.append(title, body);
  if (Array.isArray(outcome.links) && outcome.links.length) {
    const links = document.createElement("p");
    outcome.links.forEach((link) => {
      if (!link || !link.href) return;
      if (links.childNodes.length) links.append(document.createTextNode(" · "));
      const a = document.createElement("a");
      a.href = link.href;
      a.textContent = link.label || link.href;
      links.append(a);
    });
    if (links.childNodes.length) el.append(links);
  }
}

export function addResult(listEl, label, value) {
  if (!listEl) return;
  listEl.classList.remove("is-loading");
  const li = document.createElement("li");
  const lab = document.createElement("span");
  lab.className = "label";
  lab.textContent = label;
  const val = document.createElement("span");
  val.className = "value";
  val.textContent = value == null || value === "" ? "—" : String(value);
  li.append(lab, val);
  listEl.appendChild(li);
}

export async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    cache: "no-store",
    ...options,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export async function getPublicIp() {
  return fetchJson("/api/check/ip");
}

export function collectBrowserFacts() {
  const nav = navigator;
  const screenObj = window.screen || {};
  const conn = nav.connection || nav.mozConnection || nav.webkitConnection;
  return {
    userAgent: nav.userAgent || "",
    language: nav.language || "",
    languages: Array.isArray(nav.languages) ? nav.languages.join(", ") : "",
    platform: nav.platform || "",
    hardwareConcurrency: nav.hardwareConcurrency || "",
    deviceMemory: nav.deviceMemory || "",
    cookieEnabled: nav.cookieEnabled,
    doNotTrack: nav.doNotTrack || nav.msDoNotTrack || window.doNotTrack || "",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
    timezoneOffsetMin: new Date().getTimezoneOffset(),
    screen: `${screenObj.width || "?"}×${screenObj.height || "?"} @${screenObj.colorDepth || "?"}bit`,
    viewport: `${window.innerWidth}×${window.innerHeight}`,
    touchPoints: nav.maxTouchPoints || 0,
    connection: conn
      ? `${conn.effectiveType || "unknown"}${conn.downlink != null ? ` · ${conn.downlink}Mbps` : ""}`
      : "",
  };
}

export function detectWebRtcCandidates() {
  return new Promise((resolve) => {
    const found = new Map();
    let pc;
    const done = () => {
      try {
        pc.close();
      } catch {
        /* ignore */
      }
      resolve([...found.values()]);
    };
    try {
      pc = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      });
    } catch {
      resolve([]);
      return;
    }
    const timer = window.setTimeout(done, 2500);
    try {
      pc.createDataChannel("veritas-check");
      pc.onicecandidate = (event) => {
        const c = event.candidate;
        if (!c) return;
        const info = classifyIceCandidate({
          candidate: c.candidate || "",
          address: c.address || "",
          type: c.type || "",
        });
        if (!info.address && info.kind === "unknown") return;
        const key = `${info.kind}|${info.address}`;
        if (!found.has(key)) found.set(key, info);
      };
      pc.createOffer()
        .then((offer) => pc.setLocalDescription(offer))
        .catch(() => {
          window.clearTimeout(timer);
          done();
        });
    } catch {
      window.clearTimeout(timer);
      done();
    }
  });
}

export async function detectWebRtcIPs() {
  const found = await detectWebRtcCandidates();
  return found.map((item) => item.address).filter(Boolean);
}

async function probeDnsOnce(baseUrl, n) {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 8000);
  try {
    const url = `${baseUrl}${baseUrl.includes("?") ? "&" : "?"}_=${Date.now()}-${n}`;
    const res = await fetch(url, {
      signal: ctrl.signal,
      cache: "no-store",
      mode: "cors",
      redirect: "follow",
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Current DNS probe (edns.ip-api.com via the session function).
 * Does not throw. failed means the session call did not succeed.
 */
export async function probeDnsResolvers(onProgress) {
  const empty = { resolvers: [], notice: "", provider: "", failed: true };
  let session;
  try {
    session = await fetchJson("/api/check/dns/session", { method: "POST" });
  } catch {
    return empty;
  }
  const baseUrl = session.probeUrl || "https://edns.ip-api.com/json";
  const count = session.probes || 6;
  const resolverMap = new Map();
  for (let i = 0; i < count; i += 1) {
    onProgress?.(i, count);
    const ans = await probeDnsOnce(baseUrl, i);
    onProgress?.(i + 1, count);
    const dns = ans && ans.dns;
    const ip = dns && dns.ip;
    if (!ip) continue;
    const geo = dns.geo || "";
    if (!resolverMap.has(ip)) resolverMap.set(ip, { ip, geo, hits: 0 });
    resolverMap.get(ip).hits += 1;
  }
  const resolvers = [...resolverMap.values()].sort((a, b) => b.hits - a.hits);
  return {
    resolvers,
    notice: session.notice || "",
    provider: session.provider || "",
    sessionId: session.sessionId || "",
    failed: false,
  };
}

export async function fetchEgress() {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(EGRESS_URL, {
      method: "GET",
      cache: "no-store",
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function readSni() {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch("/cdn-cgi/trace", { cache: "no-store", signal: ctrl.signal });
    if (!res.ok) return "unknown";
    return parseSni(await res.text());
  } catch {
    return "unknown";
  } finally {
    window.clearTimeout(timer);
  }
}

export async function detectIPv6() {
  try {
    const ctrl = new AbortController();
    const t = window.setTimeout(() => ctrl.abort(), 3500);
    const res = await fetch("https://api64.ipify.org?format=json", {
      signal: ctrl.signal,
      cache: "no-store",
    });
    window.clearTimeout(t);
    if (!res.ok) return null;
    const data = await res.json();
    const ip = data && data.ip;
    return ip && ip.includes(":") ? ip : null;
  } catch {
    return null;
  }
}

