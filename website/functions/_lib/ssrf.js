/**
 * SSRF protection for /api/check/site (plan v2, A3b).
 *
 * Validates public HTTP(S) URLs, refuses IP literals, local/reserved names and
 * our own domains, resolves DNS via Cloudflare DoH before every hop, blocks
 * private/reserved IPv4 and IPv6 ranges (including embedded IPv4 and CNAME
 * targets), follows at most 3 manual redirects, enforces an 8 s total timeout
 * and caps the streamed response body at 1 MB.
 */

export const MAX_URL_LENGTH = 2048;
export const MAX_REDIRECTS = 3;
export const MAX_BODY_BYTES = 1024 * 1024; // 1 MB
export const DNS_TIMEOUT_MS = 2000;
export const TOTAL_TIMEOUT_MS = 8000;
export const SITE_CHECK_USER_AGENT = "VeritasVPN-SiteCheck/1.0 (+https://veritasvpn.cloud/check/site)";

const OWN_DOMAINS = ["veritasvpn.cloud", "veritasvpn.pages.dev"];
const RESERVED_SUFFIXES = [".localhost", ".local", ".internal", ".arpa", ".home.arpa"];

export class SsrfError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "SsrfError";
    this.status = status;
  }
}

/** Parse a canonical dotted IPv4 string into an unsigned 32-bit int, or null. */
export function parseIpv4(ip) {
  if (typeof ip !== "string") return null;
  const parts = ip.trim().split(".");
  if (parts.length !== 4) return null;
  let out = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith("0")) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    out = ((out << 8) | n) >>> 0;
  }
  return out;
}

/** Check an unsigned 32-bit IPv4 integer against all blocked CIDR ranges. */
export function isBlockedIpv4Int(n) {
  const a = (n >>> 24) & 0xff;
  const b = (n >>> 16) & 0xff;
  const c = (n >>> 8) & 0xff;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (incl. 169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24
  if (a >= 224) return true; // 224.0.0.0/4, 240.0.0.0/4, 255.255.255.255
  return false;
}

export function isBlockedIpv4(ip) {
  const n = parseIpv4(ip);
  if (n === null) return true;
  return isBlockedIpv4Int(n);
}

/** Parse an IPv6 string (including :: and embedded dotted IPv4) into 8 x 16-bit groups, or null. */
export function parseIpv6(ip) {
  if (typeof ip !== "string") return null;
  let s = ip.trim().toLowerCase();
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  if (!s || s.includes("%")) return null;

  // Handle embedded dotted IPv4 tail (e.g. ::ffff:127.0.0.1)
  const lastColon = s.lastIndexOf(":");
  if (lastColon === -1) return null;
  let v4Tail = null;
  if (s.includes(".")) {
    const v4Int = parseIpv4(s.slice(lastColon + 1));
    if (v4Int === null) return null;
    v4Tail = [(v4Int >>> 16) & 0xffff, v4Int & 0xffff];
    s = s.slice(0, lastColon);
    if (s.endsWith(":")) s = s + ":"; // preserve :: if input was ::127.0.0.1
    else if (s === "") return null;
  }

  const halves = s.split("::");
  if (halves.length > 2) return null;

  const parseHalf = (part) => {
    if (!part) return [];
    const tokens = part.split(":");
    const out = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
      out.push(parseInt(tok, 16));
    }
    return out;
  };

  const left = parseHalf(halves[0]);
  const right = halves.length === 2 ? parseHalf(halves[1]) : [];
  if (left === null || right === null) return null;

  const tailLen = v4Tail ? 2 : 0;
  if (halves.length === 1) {
    if (left.length + tailLen !== 8) return null;
    return v4Tail ? [...left, ...v4Tail] : left;
  }
  const missing = 8 - (left.length + right.length + tailLen);
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right, ...(v4Tail || [])];
}

export function isBlockedIpv6(ip) {
  const g = parseIpv6(ip);
  if (!g) return true; // fail closed on unparseable IP
  const allZeroExceptLast = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0;
  if (allZeroExceptLast && (g[7] === 0 || g[7] === 1)) return true; // ::/128, ::1/128
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    // ::ffff:0:0/96 (IPv4-mapped IPv6)
    const v4 = ((g[6] << 16) | g[7]) >>> 0;
    return isBlockedIpv4Int(v4);
  }
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    // 64:ff9b::/96 (NAT64 embedded IPv4)
    const v4 = ((g[6] << 16) | g[7]) >>> 0;
    return isBlockedIpv4Int(v4);
  }
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64
  if (g[0] === 0x2001 && g[1] === 0x0000) return true; // 2001::/32 (Teredo)
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32 (documentation)
  if (g[0] === 0x2002) {
    // 2002::/16 (6to4 embedded IPv4 in bits 16..47)
    const v4 = ((g[1] << 16) | g[2]) >>> 0;
    return isBlockedIpv4Int(v4);
  }
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 (ULA)
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 (link-local)
  if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 (multicast)
  return false;
}

export function isBlockedIp(ip) {
  if (typeof ip !== "string" || !ip.trim()) return true;
  const trimmed = ip.trim();
  if (trimmed.includes(":")) return isBlockedIpv6(trimmed);
  return isBlockedIpv4(trimmed);
}

/** Detect IP literals in dotted, short, decimal, hex, octal, or IPv6 form. */
export function isIpLiteral(host) {
  if (!host) return true;
  const h = host.toLowerCase();
  if (h.startsWith("[") || h.endsWith("]") || h.includes(":")) return true;
  const labels = h.split(".");
  if (labels.every((l) => /^(?:\d+|0x[0-9a-f]+|0[0-7]+)$/i.test(l))) return true;
  return false;
}

/** Validate a hostname (already punycoded by URL) for DNS safety and own-domain rules. */
export function validateHostname(rawHost) {
  if (typeof rawHost !== "string") {
    throw new SsrfError("Enter a valid public hostname.", 400);
  }
  const host = rawHost.trim().toLowerCase().replace(/\.$/, "");
  if (!host || host.length > 253) {
    throw new SsrfError("Enter a valid public hostname.", 400);
  }
  if (isIpLiteral(host)) {
    throw new SsrfError("Private, local, and reserved network addresses cannot be checked.", 400);
  }
  if (host === "localhost" || RESERVED_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new SsrfError("Private, local, and reserved network addresses cannot be checked.", 400);
  }
  if (OWN_DOMAINS.some((d) => host === d || host.endsWith("." + d))) {
    throw new SsrfError("VeritasVPN addresses cannot be checked with this tool.", 400);
  }
  const labels = host.split(".");
  if (labels.length < 2) {
    throw new SsrfError("Enter a valid public hostname.", 400);
  }
  for (const label of labels) {
    if (!label || label.length > 63 || !/^[a-z0-9-]+$/.test(label) || label.startsWith("-") || label.endsWith("-")) {
      throw new SsrfError("Enter a valid public hostname.", 400);
    }
  }
  if (/^\d+$/.test(labels[labels.length - 1])) {
    throw new SsrfError("Private, local, and reserved network addresses cannot be checked.", 400);
  }
  return host;
}

/** Extract the raw host substring from an http(s) URL before WHATWG normalization, to catch hex/octal/short IP tricks. */
function rawAuthorityHost(input) {
  const m = /^https?:\/\/([^/?#]+)/i.exec(input);
  if (!m) return "";
  let authority = m[1];
  const at = authority.lastIndexOf("@");
  if (at !== -1) authority = authority.slice(at + 1);
  if (authority.startsWith("[")) return authority;
  const colon = authority.lastIndexOf(":");
  return colon !== -1 ? authority.slice(0, colon) : authority;
}

/** Validate and normalize a user-supplied or redirect URL. */
export function validatePublicUrl(raw) {
  if (typeof raw !== "string") {
    throw new SsrfError("Enter one valid URL.", 400);
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) {
    throw new SsrfError("Enter an HTTP or HTTPS URL under 2,048 characters.", 400);
  }
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new SsrfError("Enter one valid URL.", 400);
  }
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw new SsrfError("Enter a complete URL beginning with http:// or https://.", 400);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SsrfError("Enter a complete URL beginning with http:// or https://.", 400);
  }
  if (url.username || url.password) {
    throw new SsrfError("URLs containing a username or password are not accepted.", 400);
  }
  if (url.port && url.port !== "80" && url.port !== "443") {
    throw new SsrfError("Only the standard web ports (80 and 443) can be checked.", 400);
  }
  const rawHost = rawAuthorityHost(trimmed);
  if (rawHost && isIpLiteral(rawHost)) {
    throw new SsrfError("Private, local, and reserved network addresses cannot be checked.", 400);
  }
  validateHostname(url.hostname);
  return url;
}

function combineSignals(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([a, b]);
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (a.aborted || b.aborted) { controller.abort(); return controller.signal; }
  a.addEventListener("abort", abort, { once: true });
  b.addEventListener("abort", abort, { once: true });
  return controller.signal;
}

async function queryDoh(hostname, type, fetchImpl, outerSignal) {
  const signal = combineSignals(outerSignal, AbortSignal.timeout(DNS_TIMEOUT_MS));
  const url = "https://cloudflare-dns.com/dns-query?name=" + encodeURIComponent(hostname) + "&type=" + type;
  const resp = await fetchImpl(url, {
    headers: { Accept: "application/dns-json" },
    redirect: "manual",
    signal,
  });
  if (!resp || resp.status < 200 || resp.status >= 300) {
    return null;
  }
  const data = await resp.json();
  return data && Array.isArray(data.Answer) ? data.Answer : [];
}

/**
 * Resolve A and AAAA via Cloudflare DoH and refuse if there is no answer
 * or any answer (including along a CNAME chain) is private/reserved/forbidden.
 */
export async function resolveAndValidateHost(hostname, { fetchImpl = fetch, signal } = {}) {
  const cleanHost = validateHostname(hostname);
  const [aRes, aaaaRes] = await Promise.allSettled([
    queryDoh(cleanHost, "A", fetchImpl, signal),
    queryDoh(cleanHost, "AAAA", fetchImpl, signal),
  ]);
  const answers = [];
  if (aRes.status === "fulfilled" && Array.isArray(aRes.value)) answers.push(...aRes.value);
  if (aaaaRes.status === "fulfilled" && Array.isArray(aaaaRes.value)) answers.push(...aaaaRes.value);

  const ips = [];
  for (const ans of answers) {
    if (!ans || typeof ans.data !== "string") continue;
    if (ans.type === 5) {
      try {
        validateHostname(ans.data);
      } catch {
        throw new SsrfError("The hostname resolves to a private, local, or reserved address and cannot be checked.", 400);
      }
    } else if (ans.type === 1 || ans.type === 28) {
      const ip = ans.data.trim();
      if (isBlockedIp(ip)) {
        throw new SsrfError("The hostname resolves to a private, local, or reserved address and cannot be checked.", 400);
      }
      if (!ips.includes(ip)) ips.push(ip);
    }
  }
  if (ips.length === 0) {
    throw new SsrfError("The hostname could not be resolved.", 400);
  }
  return ips;
}

/** Read a Response body as UTF-8 text, cutting cleanly at maxBytes. */
export async function readBoundedText(response, maxBytes = MAX_BODY_BYTES) {
  if (!response.body) return { text: "", truncated: false, bytes: 0 };
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let bytes = 0;
  let truncated = false;
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (bytes + value.byteLength > maxBytes) {
        const remaining = maxBytes - bytes;
        if (remaining > 0) {
          text += decoder.decode(value.subarray(0, remaining), { stream: false });
          bytes += remaining;
        }
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      bytes += value.byteLength;
      text += decoder.decode(value, { stream: true });
    }
    if (!truncated) text += decoder.decode();
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
  return { text, truncated, bytes };
}

/**
 * Safely fetch an HTML page with SSRF validation on every hop, at most 3 manual
 * redirects, an 8 s whole-job timeout, and a 1 MB streamed body cap.
 */
export async function safeFetchHtml(
  rawUrl,
  {
    fetchImpl = fetch,
    maxRedirects = MAX_REDIRECTS,
    maxBytes = MAX_BODY_BYTES,
    totalTimeoutMs = TOTAL_TIMEOUT_MS,
  } = {}
) {
  let current = validatePublicUrl(rawUrl);
  const jobSignal = AbortSignal.timeout(totalTimeoutMs);

  for (let hop = 0; hop <= maxRedirects; hop++) {
    await resolveAndValidateHost(current.hostname, { fetchImpl, signal: jobSignal });

    let resp;
    try {
      resp = await fetchImpl(current.href, {
        method: "GET",
        redirect: "manual",
        headers: {
          "User-Agent": SITE_CHECK_USER_AGENT,
          Accept: "text/html",
        },
        signal: jobSignal,
      });
    } catch (err) {
      if (jobSignal.aborted || err?.name === "TimeoutError" || err?.name === "AbortError") {
        throw new SsrfError("The site took too long to respond.", 504);
      }
      throw new SsrfError("Could not reach that site right now.", 502);
    }

    if (resp.status >= 300 && resp.status < 400) {
      await resp.body?.cancel?.().catch(() => {});
      const location = resp.headers.get("location");
      if (!location) {
        throw new SsrfError("Could not follow the site's redirect.", 502);
      }
      if (hop >= maxRedirects) {
        throw new SsrfError("The site redirected too many times.", 502);
      }
      let nextUrl;
      try {
        nextUrl = new URL(location, current.href).href;
      } catch {
        throw new SsrfError("Could not follow the site's redirect.", 502);
      }
      current = validatePublicUrl(nextUrl);
      continue;
    }

    const contentType = (resp.headers.get("content-type") || "").toLowerCase();
    const isHtml = /^text\/html(\s*;|$)/.test(contentType);
    let html = "";
    let truncated = false;
    if (isHtml) {
      try {
        const read = await readBoundedText(resp, maxBytes);
        html = read.text;
        truncated = read.truncated;
      } catch (err) {
        if (jobSignal.aborted || err?.name === "TimeoutError" || err?.name === "AbortError") {
          throw new SsrfError("The site took too long to respond.", 504);
        }
        throw new SsrfError("Could not read that site right now.", 502);
      }
    } else {
      await resp.body?.cancel?.().catch(() => {});
    }

    return {
      finalUrl: current,
      status: resp.status,
      headers: resp.headers,
      isHtml,
      html,
      truncated,
    };
  }
  throw new SsrfError("The site redirected too many times.", 502);
}
