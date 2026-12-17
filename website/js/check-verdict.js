import { isEgressStale } from "./egress-probe.js";

const PUBLIC_RESOLVERS = {
  "1.1.1.1": "cloudflare",
  "1.0.0.1": "cloudflare",
  "2606:4700:4700::1111": "cloudflare",
  "2606:4700:4700::1001": "cloudflare",
  "8.8.8.8": "google",
  "8.8.4.4": "google",
  "2001:4860:4860::8888": "google",
  "2001:4860:4860::8844": "google",
  "9.9.9.9": "quad9",
  "149.112.112.112": "quad9",
  "2620:fe::fe": "quad9",
  "208.67.222.222": "opendns",
  "208.67.220.220": "opendns",
  "2620:119:35::35": "opendns",
};

function canonicalV4(ip) {
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) return "";
  const parts = ip.split(".");
  const nums = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return "";
    const n = Number(part);
    if (n > 255) return "";
    nums.push(String(n));
  }
  return nums.join(".");
}

function canonicalV6(ip) {
  const zone = ip.indexOf("%");
  const bare = zone === -1 ? ip : ip.slice(0, zone);
  if (!bare.includes(":")) return "";
  const halves = bare.split("::");
  if (halves.length > 2) return "";
  const parseSide = (side) => {
    if (side === "") return [];
    const bits = side.split(":");
    const out = [];
    for (const bit of bits) {
      if (!/^[0-9a-f]{1,4}$/.test(bit)) return null;
      out.push(parseInt(bit, 16));
    }
    return out;
  };
  let parts;
  if (halves.length === 1) {
    parts = parseSide(halves[0]);
    if (!parts || parts.length !== 8) return "";
  } else {
    const head = parseSide(halves[0]);
    const tail = parseSide(halves[1]);
    if (!head || !tail) return "";
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return "";
    parts = [...head, ...Array(missing).fill(0), ...tail];
  }
  if (parts.length !== 8 || parts.some((n) => n > 0xffff)) return "";
  return parts.map((n) => n.toString(16)).join(":");
}

/** Canonical IP for comparison. IPv4-mapped IPv6 collapses to IPv4. Empty if not an IP. */
export function normalizeIp(value) {
  if (typeof value !== "string") return "";
  let ip = value.trim().toLowerCase();
  if (ip.startsWith("[") && ip.endsWith("]")) ip = ip.slice(1, -1);
  const mapped = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return canonicalV4(mapped[1]);
  if (ip.includes(".")) return canonicalV4(ip);
  if (ip.includes(":")) return canonicalV6(ip);
  return "";
}

export function isPrivateIP(ip) {
  const norm = normalizeIp(ip);
  if (!norm) return false;
  if (norm.includes(":")) {
    if (norm === "0:0:0:0:0:0:0:1") return true;
    const first = parseInt(norm.slice(0, norm.indexOf(":")), 16);
    if (first >= 0xfc00 && first <= 0xfdff) return true;
    if (first >= 0xfe80 && first <= 0xfebf) return true;
    return false;
  }
  return /^(0\.0\.0\.0|10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(norm);
}

function pushIp(raw, into) {
  if (Array.isArray(raw)) {
    raw.forEach((item) => pushIp(item, into));
    return;
  }
  if (raw && typeof raw === "object") {
    pushIp(raw.ip || raw.expected_ip || raw.address, into);
    return;
  }
  const ip = normalizeIp(typeof raw === "string" ? raw : "");
  if (ip) into.push(ip);
}

/**
 * Exit addresses from the egress document.
 * Today expected_ip is one string. A future list may be expected_ip, expected_ips,
 * or exits: [{ ip }]. Nothing here assumes a single node.
 */
export function expectedExitIps(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return [];
  const found = [];
  pushIp(body.expected_ips, found);
  pushIp(body.expected_ip, found);
  pushIp(body.exits, found);
  return [...new Set(found)];
}

/**
 * Compare the visitor address with the published exits.
 * connected | not_detected | unknown.
 * Stale, failed, or missing exits are unknown ("can't tell"), never a hard fail.
 */
export function connectionVerdict(visitorIp, body, nowMs = Date.now()) {
  const exits = expectedExitIps(body);
  const unusable = isEgressStale(body, nowMs) || !body || body.ok !== true || exits.length === 0;
  if (unusable) return { state: "unknown", exits };
  const visitor = normalizeIp(visitorIp);
  if (!visitor) return { state: "unknown", exits };
  if (exits.includes(visitor)) return { state: "connected", exits };
  return { state: "not_detected", exits };
}

export function connectionLine(state, exitCount, copy) {
  if (state === "connected") return exitCount > 1 ? copy.connectedMany : copy.connectedOne;
  if (state === "not_detected") return copy.notDetected;
  return copy.unknown;
}

const ICE_TYPE_RE = /\styp\s+(host|srflx|prflx|relay)\b/i;

export function parseIceCandidate(candidate) {
  const line = String(candidate || "").trim().replace(/^a=/i, "");
  const typeMatch = line.match(ICE_TYPE_RE);
  const type = typeMatch ? typeMatch[1].toLowerCase() : "";
  const body = line.replace(/^candidate:/i, "");
  const parts = body.split(/\s+/);
  let address = "";
  if (parts.length >= 7 && /^\d+$/.test(parts[5]) && /^typ$/i.test(parts[6])) {
    address = parts[4];
  }
  return { address, type };
}

export function classifyIceCandidate(input) {
  const source = typeof input === "string" ? { candidate: input } : input || {};
  const parsed = parseIceCandidate(source.candidate || "");
  const address = String(source.address || parsed.address || "").trim();
  const type = String(source.type || parsed.type || "").toLowerCase();
  if (/\.local$/i.test(address)) return { kind: "mdns", address, type: type || "host" };
  const norm = normalizeIp(address);
  if (norm === "0.0.0.0" || norm === "0:0:0:0:0:0:0:0") {
    return { kind: "unspecified", address, type };
  }
  if (type === "srflx") return { kind: "srflx", address, type };
  if (type === "prflx") return { kind: "prflx", address, type };
  if (type === "relay") return { kind: "relay", address, type };
  if (address && isPrivateIP(address)) return { kind: "host-private", address, type: type || "host" };
  if (address && norm) return { kind: "host-public", address, type: type || "host" };
  return { kind: "unknown", address, type };
}

export function isPublicWebRtc(info) {
  if (!info) return false;
  if (info.kind !== "srflx" && info.kind !== "prflx" && info.kind !== "host-public") return false;
  if (!info.address || isPrivateIP(info.address)) return false;
  const norm = normalizeIp(info.address);
  if (!norm || norm === "0.0.0.0" || norm === "0:0:0:0:0:0:0:0") return false;
  return true;
}

/**
 * Public addresses this browser is known to show to sites: the HTTPS public IP
 * and, when found, the IPv6 lookup. Canonical forms, no duplicates.
 */
export function knownPublicAddresses(httpsIp, ipv6) {
  const out = [];
  for (const value of [httpsIp, ipv6]) {
    const norm = normalizeIp(typeof value === "string" ? value : "");
    if (norm && !out.includes(norm)) out.push(norm);
  }
  return out;
}

/** True when a public WebRTC candidate is one of the addresses sites already see. */
export function isSameAsPublicWebRtc(info, known) {
  if (!isPublicWebRtc(info)) return false;
  const addr = normalizeIp(info.address || "");
  return Boolean(addr && Array.isArray(known) && known.includes(addr));
}

/**
 * A WebRTC candidate only counts as a possible leak when it is public and
 * differs from every public address sites already see. A server-reflexive
 * address equal to the public IP is what a working VPN exit looks like.
 * With no known public address to compare, a public candidate still counts.
 */
export function isLeakingWebRtc(info, known) {
  if (!isPublicWebRtc(info)) return false;
  if (!Array.isArray(known) || !known.length) return true;
  return !isSameAsPublicWebRtc(info, known);
}

export function formatWebRtc(list, copy) {
  if (!list || !list.length) return copy.webrtcNone;
  return list
    .map((item) => {
      const addr = item.address || "";
      const fill = (template) => String(template).replaceAll("{addr}", addr);
      switch (item.kind) {
        case "mdns":
          return copy.webrtcMdns;
        case "srflx":
          return fill(copy.webrtcSrflx);
        case "prflx":
          return fill(copy.webrtcPrflx);
        case "relay":
          return fill(copy.webrtcRelay);
        case "host-private":
          return fill(copy.webrtcPrivate);
        case "host-public":
          return fill(copy.webrtcPublic);
        case "unspecified":
          return copy.webrtcUnspecified;
        default:
          return copy.webrtcUnknown;
      }
    })
    .join(", ");
}

export function classifyResolver(resolver) {
  const ip = normalizeIp(resolver && resolver.ip);
  const geo = String((resolver && resolver.geo) || "").toLowerCase();
  if (ip && PUBLIC_RESOLVERS[ip]) return PUBLIC_RESOLVERS[ip];
  // Compressed IPv6 in the table may not match the expanded key. Compare canonical forms.
  if (ip) {
    for (const [known, operator] of Object.entries(PUBLIC_RESOLVERS)) {
      if (normalizeIp(known) === ip) return operator;
    }
  }
  if (geo.includes("cloudflare")) return "cloudflare";
  if (geo.includes("google")) return "google";
  if (geo.includes("quad9")) return "quad9";
  if (geo.includes("opendns") || geo.includes("cisco umbrella")) return "opendns";
  if (ip) return "other";
  return "unknown";
}

export function formatResolvers(resolvers, copy) {
  if (!resolvers || !resolvers.length) return copy.dnsNone;
  return resolvers.map((r) => (r.geo ? `${r.ip} (${r.geo})` : r.ip)).join(", ");
}

/** likely_plain | maybe_encrypted | unknown. Never a certainty. */
export function dnsVisibility(resolvers) {
  if (!resolvers || !resolvers.length) return "unknown";
  const ops = resolvers.map(classifyResolver);
  if (ops.some((op) => op === "other" || op === "unknown")) return "likely_plain";
  const publicOps = new Set(["cloudflare", "google", "quad9", "opendns"]);
  if (ops.every((op) => publicOps.has(op))) return "maybe_encrypted";
  return "unknown";
}

export function parseSni(text) {
  const match = String(text || "").match(/(?:^|[\r\n])sni=([^\s\r\n]+)/i);
  if (!match) return "unknown";
  const value = match[1].toLowerCase();
  if (value === "plaintext" || value === "encrypted") return value;
  return "unknown";
}

export function sessionVerdict(input) {
  const connection = (input && input.connection) || "unknown";
  const resolvers = Array.isArray(input && input.resolvers) ? input.resolvers : [];
  const ops = resolvers.map(classifyResolver);
  const httpsIp = normalizeIp((input && input.httpsIp) || "");
  const ipv6 = normalizeIp((input && input.ipv6) || "");
  const known = knownPublicAddresses(httpsIp, ipv6);
  const rtcList = Array.isArray(input && input.webRtc) ? input.webRtc : [];
  const publicWebRtc = rtcList.some((item) => isLeakingWebRtc(item, known));
  const webRtcSameAsPublic = !publicWebRtc && rtcList.some((item) => isSameAsPublicWebRtc(item, known));
  const ipv6Mismatch = Boolean(ipv6 && httpsIp && ipv6 !== httpsIp);
  let dns = "none";
  if (ops.length && ops.every((op) => op === "cloudflare" || op === "google")) dns = "cf_google";
  else if (ops.some((op) => op === "other" || op === "unknown")) dns = "other";
  else if (ops.length) dns = "public";

  let code = "cant_tell";
  if (connection === "connected" && dns === "cf_google" && !publicWebRtc && !ipv6Mismatch) {
    code = "consistent";
  } else if (connection === "connected" && (dns === "other" || publicWebRtc || ipv6Mismatch)) {
    code = "possible_leak";
  } else if (connection === "connected" && dns === "none") {
    code = "connected_dns_unknown";
  } else if (connection === "connected" && dns === "public") {
    code = "connected_other_public";
  } else if (connection === "not_detected" && dns === "other") {
    code = "isp_normal";
  } else if (connection === "not_detected") {
    code = "not_detected";
  }

  return { code, connection, dns, publicWebRtc, webRtcSameAsPublic, ipv6Mismatch };
}

export function verdictText(result, copy) {
  const base = (copy.verdicts && copy.verdicts[result.code]) || copy.verdicts.cant_tell;
  const extra = [];
  if (result.code === "possible_leak") {
    if (result.dns === "other") extra.push(copy.dnsOnVpn);
    if (result.publicWebRtc) extra.push(copy.webrtcOnVpn);
    if (result.ipv6Mismatch) extra.push(copy.ipv6OnVpn);
  } else if (result.code === "isp_normal" && result.publicWebRtc) {
    extra.push(copy.webrtcOffVpn);
  }
  const links = [];
  const dnsLink = result.code === "possible_leak" && result.dns === "other";
  const rtcLink = result.code === "possible_leak" && (result.publicWebRtc || result.ipv6Mismatch);
  if (dnsLink && copy.linkDns) links.push(copy.linkDns);
  if (rtcLink && copy.linkWebrtc) links.push(copy.linkWebrtc);
  if (!dnsLink && !rtcLink && Array.isArray(base.links)) links.push(...base.links);
  return {
    state: base.state,
    status: base.status,
    title: base.title,
    body: [base.body, ...extra].filter(Boolean).join(" "),
    links,
  };
}


/* ---- Full report (website rework step 8): areas, what stands out, before/after ---- */

export const REPORT_AREAS = ["address", "dns", "webrtc", "ipv6", "browser"];

/** Current UTC offset in minutes for an IANA zone, or null when unknown. */
export function zoneOffset(timeZone, date = new Date()) {
  if (!timeZone) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(date);
    const name = (parts.find((p) => p.type === "timeZoneName") || {}).value || "";
    if (name === "GMT") return 0;
    const m = /^GMT([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(name);
    if (!m) return null;
    return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0));
  } catch {
    return null;
  }
}

/**
 * The five report areas from the existing verdict logic. States: ok, warn, neutral.
 * No invented score: the ring only counts areas that look private.
 */
export function reportAreas(input = {}, date = new Date()) {
  const v = input.verdict || {};
  const connection = input.connection || v.connection || "unknown";
  const netOff = zoneOffset(input.networkTz, date);
  const browserOff = zoneOffset(input.browserTz, date);
  const states = {
    address: connection === "connected" ? "ok" : connection === "not_detected" ? "warn" : "neutral",
    dns: v.dns === "cf_google" ? "ok" : v.dns === "other" ? "warn" : "neutral",
    webrtc: v.publicWebRtc ? "warn" : "ok",
    ipv6: v.ipv6Mismatch ? "warn" : "ok",
    browser: netOff == null || browserOff == null ? "neutral" : netOff === browserOff ? "ok" : "warn",
  };
  return REPORT_AREAS.map((key) => {
    const area = { key, state: states[key] };
    if (key === "webrtc" && area.state === "ok" && v.webRtcSameAsPublic) area.sameAsPublic = true;
    return area;
  });
}

/** How many areas look private, out of how many. */
export function reportCount(areas) {
  return { ok: areas.filter((a) => a.state === "ok").length, total: areas.length };
}

/** "What stands out": things worth a look first (in order of importance), then unknowns, then the good news. */
export function reportStandOut(areas) {
  const rank = { warn: 0, neutral: 1, ok: 2 };
  return areas
    .map((a) => ({ ...a, order: REPORT_AREAS.indexOf(a.key) }))
    .sort((x, y) => rank[x.state] - rank[y.state] || x.order - y.order)
    .map(({ order, ...a }) => a);
}

/** Compact, IP-free record of a run, for the optional before/after compare in this tab. */
export function reportSnapshot(areas, at = Date.now()) {
  const out = { at, areas: {} };
  for (const a of areas) out.areas[a.key] = a.state;
  return out;
}

/** Before/after per area. Returns null when the earlier record is missing or malformed. */
export function reportCompare(previous, areas) {
  if (!previous || typeof previous !== "object" || !previous.areas || typeof previous.areas !== "object") return null;
  const valid = new Set(["ok", "warn", "neutral"]);
  const rows = areas.map((a) => {
    const from = valid.has(previous.areas[a.key]) ? previous.areas[a.key] : null;
    return { key: a.key, from, to: a.state, changed: from !== null && from !== a.state };
  });
  return rows.some((r) => r.from !== null) ? rows : null;
}

