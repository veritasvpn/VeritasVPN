import { fetchJson } from "/js/check-common.js";

async function probeOnce(baseUrl, n) {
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
 * Current DNS leak probe (edns.ip-api.com via the session function).
 * Returns resolver identities. An empty list means the probe was blocked or inconclusive.
 */
export async function probeDnsResolvers(onProgress) {
  const session = await fetchJson("/api/check/dns/session", { method: "POST" });
  const baseUrl = session.probeUrl || "https://edns.ip-api.com/json";
  const count = session.probes || 6;
  const map = new Map();
  for (let i = 0; i < count; i += 1) {
    onProgress?.(i, count);
    const ans = await probeOnce(baseUrl, i);
    const dns = ans && ans.dns;
    const ip = dns && dns.ip;
    if (ip) {
      const geo = typeof dns.geo === "string" ? dns.geo : "";
      if (!map.has(ip)) map.set(ip, { ip, geo, hits: 0 });
      map.get(ip).hits += 1;
    }
    onProgress?.(i + 1, count);
  }
  const resolvers = [...map.values()].sort((a, b) => b.hits - a.hits);
  return {
    resolvers,
    sessionId: session.sessionId || "",
    provider: session.provider || "",
    probes: count,
  };
}
