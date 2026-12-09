/**
 * Pure helpers for the check pages.
 *
 * Exit comparison reuses egressState() from status.js (15-minute staleness).
 * The published file has one expected_ip string. A later list is accepted as
 * expected_ip (array or comma-separated), expected_ips, or exits: [{ip, label}].
 * Nothing here hardcodes an exit address.
 */

import { EGRESS_URL, egressState } from "./status.js";

export { EGRESS_URL };

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const ICE_CANDIDATE = /candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ (host|srflx|prflx|relay)\b/i;

const PUBLIC_RESOLVERS = [
  {
    name: "Cloudflare",
    family: "shield",
    test: /cloudflare/i,
    ips: ["1.1.1.1", "1.0.0.1", "2606:4700:4700::1111", "2606:4700:4700::1001"],
  },
  {
    name: "Google",
    family: "shield",
    test: /google/i,
    ips: ["8.8.8.8", "8.8.4.4", "2001:4860:4860::8888", "2001:4860:4860::8844"],
  },
  {
    name: "Quad9",
    family: "",
    test: /quad9/i,
    ips: ["9.9.9.9", "149.112.112.112"],
  },
  {
    name: "OpenDNS",
    family: "",
    test: /opendns|cisco umbrella/i,
    ips: ["208.67.222.222", "208.67.220.220"],
  },
  {
    name: "AdGuard",
    family: "",
    test: /adguard/i,
    ips: ["94.140.14.14", "94.140.15.15"],
  },
];

function isIpv4(value) {
  if (!IPV4.test(value)) return false;
  return value.split(".").every((part) => Number(part) <= 255);
}

function isIpv6(value) {
  if (!value.includes(":") || value.length > 45) return false;
  if (!/^[0-9a-f:]+$/i.test(value)) return false;
  return (value.match(/::/g) || []).length <= 1;
}

export function isIpAddress(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return isIpv4(trimmed) || isIpv6(trimmed);
}

function sameIp(a, b) {
  if (a.includes(":") || b.includes(":")) return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

function cleanLabel(label) {
  if (typeof label !== "string") return "";
  const trimmed = label.trim().replace(/\s+/g, " ");
  if (!trimmed || trimmed.length > 40) return "";
  if (!/^[\p{L}\p{M}\s.'-]+$/u.test(trimmed)) return "";
  return trimmed;
}

function pushExit(out, ip, label) {
  if (typeof ip !== "string") return;
  const parts = ip.split(",");
  for (const part of parts) {
    const trimmed = part.trim();
    if (!isIpAddress(trimmed)) continue;
    if (out.some((item) => sameIp(item.ip, trimmed))) continue;
    out.push({ ip: trimmed, label: cleanLabel(label) });
  }
}

function takeExits(out, value, label) {
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string") pushExit(out, item, label);
      else if (item && typeof item === "object") {
        pushExit(out, item.ip || item.expected_ip || item.address, item.label || item.name || item.location || label);
      }
    }
    return;
  }
  if (typeof value === "string") pushExit(out, value, label);
}

/** Published exits from an egress status body. Order is kept, duplicates dropped. */
export function expectedExits(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return [];
  const out = [];
  const fallback = cleanLabel(body.exit_label || body.location || "");
  takeExits(out, body.exits, "");
  takeExits(out, body.expected_ips, fallback);
  takeExits(out, body.expected_ip, fallback);
  return out;
}

/**
 * @returns {{ status: 'connected' | 'not-detected' | 'unknown', exits: {ip: string, label: string}[], matched: {ip: string, label: string} | null }}
 */
export function veritasConnection(visitorIp, body, nowMs = Date.now()) {
  const exits = expectedExits(body);
  const state = egressState(body, nowMs);
  if (!body || state.className !== "is-up" || exits.length === 0) {
    return { status: "unknown", exits, matched: null };
  }
  const ip = typeof visitorIp === "string" ? visitorIp.trim() : "";
  if (!isIpAddress(ip)) return { status: "unknown", exits, matched: null };
  const matched = exits.find((item) => sameIp(item.ip, ip)) || null;
  if (matched) return { status: "connected", exits, matched };
  return { status: "not-detected", exits, matched: null };
}

export function connectionPresentation(result, pack) {
  if (result.status === "connected") {
    return {
      label: pack.labelConnected,
      body: connectedSentence(result.matched, result.exits, pack),
      state: "ok",
    };
  }
  if (result.status === "not-detected") {
    return { label: pack.labelNotDetected, body: pack.notDetectedBody, state: "warn" };
  }
  return { label: pack.labelUnknown, body: pack.unknownBody, state: "warn" };
}

/** Sentence for a connected result. A single unlabeled exit uses the Paraguay line. */
export function connectedSentence(matched, exits, pack) {
  const label = (matched && matched.label) || "";
  const unlabeledSingle = exits.length === 1 && !exits[0].label && !label;
  if (unlabeledSingle || /paraguay/i.test(label)) return pack.connectedParaguay;
  if (label) return pack.connectedLabeled.replaceAll("{label}", label);
  return pack.connectedGeneric;
}

export function classifyIceCandidate(line) {
  if (typeof line !== "string") return null;
  const match = line.match(ICE_CANDIDATE);
  if (!match) return null;
  const address = match[1];
  const type = match[2].toLowerCase();
  const mdns = /\.local\.?$/i.test(address);
  let kind = "unknown";
  if (mdns) kind = "mdns";
  else if (type === "srflx" || type === "prflx") kind = "server-reflexive";
  else if (type === "relay") kind = "relay";
  else if (isPrivateAddress(address)) kind = "private";
  else if (isIpAddress(address)) kind = "public";
  else kind = "name";
  return { address, type, mdns, kind };
}

function isPrivateAddress(ip) {
  if (!ip) return false;
  if (ip.includes(":")) {
    const lower = ip.toLowerCase();
    return lower === "::1" || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80:");
  }
  return /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(ip);
}

export function isLeakCandidate(candidate) {
  return Boolean(candidate) && (candidate.kind === "server-reflexive" || candidate.kind === "public");
}

export function formatCandidate(candidate, kindPack) {
  const note = (kindPack && kindPack[candidate.kind]) || (kindPack && kindPack.unknown) || candidate.kind;
  return `${candidate.address} · ${note}`;
}

export function classifyResolver(ip, geo) {
  const text = typeof geo === "string" ? geo : "";
  const address = typeof ip === "string" ? ip.trim() : "";
  for (const entry of PUBLIC_RESOLVERS) {
    const ipHit = address && entry.ips.some((item) => sameIp(item, address));
    if (ipHit || entry.test.test(text)) {
      return { scope: "public", family: entry.family, name: entry.name };
    }
  }
  return { scope: "other", family: "", name: "" };
}

/** @returns {{ kind: 'unknown' | 'shield' | 'public' | 'mixed' | 'isp', names: string[] }} */
export function summarizeResolvers(resolvers) {
  if (!Array.isArray(resolvers) || resolvers.length === 0) return { kind: "unknown", names: [] };
  const classes = resolvers.map((item) => classifyResolver(item && item.ip, item && item.geo));
  const names = [...new Set(classes.map((item) => item.name).filter(Boolean))];
  if (classes.every((item) => item.family === "shield")) return { kind: "shield", names };
  if (classes.every((item) => item.scope === "public")) return { kind: "public", names };
  if (classes.some((item) => item.scope === "public")) return { kind: "mixed", names };
  return { kind: "isp", names };
}

/**
 * Combined reading for the report and Wi-Fi pages.
 * dns kind 'skip' means this page did not probe DNS.
 */
export function sessionVerdict({ connection, dns = "skip", webLeak = false, ipv6Mismatch = false }) {
  const onVpn = connection === "connected";
  const notOnVpn = connection === "not-detected";
  const leak = Boolean(webLeak) || Boolean(ipv6Mismatch);
  if (connection === "unknown" && (dns === "unknown" || dns === "skip") && !leak) return "cant-tell";
  if (onVpn && (dns === "isp" || dns === "mixed" || leak)) return "possible-leak";
  if (onVpn && dns === "shield" && !leak) return "consistent";
  if (onVpn && !leak) return "connected-quiet";
  if (notOnVpn && (dns === "isp" || dns === "mixed")) return "isp-normal";
  if (notOnVpn) return "not-detected";
  if (dns === "unknown") return "cant-tell";
  return "review";
}

export function parseCdnTrace(text) {
  const fields = {};
  if (typeof text !== "string") return fields;
  for (const line of text.split("\n")) {
    const index = line.indexOf("=");
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    if (!key) continue;
    fields[key] = line.slice(index + 1).trim();
  }
  return fields;
}

/** @returns {'visible' | 'hidden' | 'unknown'} */
export function sniVisibility(value) {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (text === "plaintext" || text === "plain") return "visible";
  if (text === "encrypted" || text === "ech") return "hidden";
  return "unknown";
}

export function verdictPresentation(key, pack) {
  const table = {
    consistent: ["ok", pack.verdict.consistentBody, false],
    "connected-quiet": ["ok", pack.verdict.connectedQuietBody, false],
    "possible-leak": ["warn", pack.verdict.possibleLeakBody, true],
    "isp-normal": ["warn", pack.verdict.ispNormalBody, false],
    "not-detected": ["warn", pack.verdict.notDetectedBody, false],
    "cant-tell": ["warn", pack.verdict.cantTellBody, false],
    review: ["warn", pack.verdict.reviewBody, false],
  };
  const [state, body, linkLeak] = table[key] || table.review;
  const links = [];
  if (linkLeak) {
    links.push({ href: "/learn/what-is-dns-leak", label: pack.verdict.dnsLeakLink });
    links.push({ href: "/learn/what-is-webrtc-leak", label: pack.verdict.webrtcLeakLink });
  }
  return { state, title: pack.common.whatThisMeans, body, links };
}

export function dnsBlurb(kind, connection, pack) {
  if (kind === "unknown") return pack.dnsUnknown;
  if (kind === "shield" && connection === "connected") return pack.dnsShieldConnected;
  if (kind === "shield") return pack.dnsShieldAlone;
  if (kind === "public") return pack.dnsPublic;
  if (kind === "mixed") return pack.dnsMixed;
  return pack.dnsIsp;
}
