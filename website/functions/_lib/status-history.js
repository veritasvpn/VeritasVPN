// Public 90-day uptime and 30-day per-server response-time history reader for
// /api/status-history (zero-cost features plan, item 9; 12-ideas plan, idea 3).
// Reads UPTIME_STATE KV directly when bound to Pages, or fetches an optional
// server-side UPTIME_HISTORY_URL and strips everything except the public fields.

export const CHECKS = ["website", "readyz", "billing", "egress", "stealth"];
export const HISTORY_DAYS = 90;
export const MAX_RECENT_INCIDENTS = 10;
export const MAX_TIMING_MS = 60_000;
export const LATENCY_BUCKETS_MS = [50, 100, 200, 300, 500, 750, 1000, 1500, 2500, 5000, 10000];
const BIN_COUNT = LATENCY_BUCKETS_MS.length + 1;

// Public server list: location only, never an IP address or hostname.
export const SERVERS = [
  { id: "py-1", location: "Paraguay", checks: ["readyz", "billing", "egress", "stealth"] },
];

function cloneServers() {
  return SERVERS.map((s) => ({ id: s.id, location: s.location, checks: [...s.checks] }));
}

function dayString(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function counts(value) {
  const up = Number(value && value.up) || 0;
  const total = Number(value && value.total) || 0;
  return { up: Math.max(0, Math.min(up, total)), total: Math.max(0, total) };
}

function percent(up, total) {
  if (!total) return null;
  return Math.round((up / total) * 10000) / 100;
}

export function sanitizeMs(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0 || value > MAX_TIMING_MS) return null;
  return Math.round(value);
}

export function extractMedianMs(value) {
  if (!value || typeof value !== "object") return null;
  const direct = sanitizeMs(value.medianMs);
  if (direct !== null) return direct;

  const msCount = Number(value.msCount);
  const msSum = Number(value.msSum);
  const msMin = sanitizeMs(value.msMin);
  const msMax = sanitizeMs(value.msMax);
  const rawBins = Array.isArray(value.msBins) && value.msBins.length === BIN_COUNT ? value.msBins : null;
  if (!Number.isInteger(msCount) || msCount <= 0 || !Number.isFinite(msSum) || msSum < 0 || msMin === null || msMax === null || msMin > msMax || !rawBins) {
    return null;
  }
  const bins = rawBins.map((n) => (Number.isInteger(n) && n >= 0 ? n : 0));
  const total = bins.reduce((a, b) => a + b, 0);
  if (total <= 0) return null;
  const target = Math.ceil(total / 2);
  let acc = 0;
  for (let i = 0; i < bins.length; i++) {
    acc += bins[i];
    if (acc >= target) {
      const low = i === 0 ? 0 : LATENCY_BUCKETS_MS[i - 1];
      const high = i < LATENCY_BUCKETS_MS.length ? LATENCY_BUCKETS_MS[i] : msMax;
      const mid = Math.round((low + Math.max(low, high)) / 2);
      return Math.max(msMin, Math.min(msMax, mid));
    }
  }
  return sanitizeMs(msSum / msCount);
}

export function unavailableHistory(nowMs = Date.now()) {
  return {
    available: false,
    generatedAt: new Date(nowMs).toISOString(),
    days: HISTORY_DAYS,
    recordedDays: 0,
    checks: [...CHECKS],
    servers: cloneServers(),
    history: [],
    summary: {},
    incidents: [],
  };
}

export function buildHistory(bucketsByDay, incidents, nowMs) {
  const history = [];
  const totals = Object.fromEntries(CHECKS.map((c) => [c, { up: 0, total: 0 }]));
  for (let i = HISTORY_DAYS - 1; i >= 0; i--) {
    const date = dayString(nowMs - i * 86_400_000);
    const bucket = bucketsByDay && bucketsByDay[date];
    const checks = {};
    for (const check of CHECKS) {
      const raw = bucket && bucket.checks ? bucket.checks[check] : null;
      const c = raw ? counts(raw) : { up: 0, total: 0 };
      const medianMs = extractMedianMs(raw);
      checks[check] = { ...c, pct: percent(c.up, c.total), medianMs };
      totals[check].up += c.up;
      totals[check].total += c.total;
    }
    history.push({ date, checks });
  }
  const summary = {};
  for (const check of CHECKS) summary[check] = { ...totals[check], pct: percent(totals[check].up, totals[check].total) };
  const cutoff = nowMs - HISTORY_DAYS * 86_400_000;
  const recent = (Array.isArray(incidents) ? incidents : [])
    .filter((i) => i && CHECKS.includes(i.check) && typeof i.start === "string" && !Number.isNaN(Date.parse(i.start)))
    .filter((i) => !i.end || Date.parse(i.end) >= cutoff)
    .slice(-MAX_RECENT_INCIDENTS)
    .reverse()
    .map((i) => ({ check: i.check, start: i.start, end: typeof i.end === "string" ? i.end : null }));
  const recordedDays = history.filter((d) => CHECKS.some((c) => d.checks[c].total > 0)).length;
  return {
    available: recordedDays > 0,
    generatedAt: new Date(nowMs).toISOString(),
    days: HISTORY_DAYS,
    recordedDays,
    checks: [...CHECKS],
    servers: cloneServers(),
    history,
    summary,
    incidents: recent,
  };
}

/** Keep only the public fields of a payload that came from the Worker. */
export function sanitizeHistory(body, nowMs = Date.now()) {
  if (!body || typeof body !== "object" || !Array.isArray(body.history)) return unavailableHistory(nowMs);
  const buckets = {};
  for (const day of body.history) {
    if (day && typeof day.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day.date)) buckets[day.date] = { checks: day.checks };
  }
  return buildHistory(buckets, body.incidents, nowMs);
}

export async function readHistoryFromKv(kv, nowMs) {
  if (!kv || typeof kv.get !== "function") return unavailableHistory(nowMs);
  try {
    const dates = [];
    for (let i = HISTORY_DAYS - 1; i >= 0; i--) dates.push(dayString(nowMs - i * 86_400_000));
    const values = await Promise.all(dates.map((d) => kv.get("daily:" + d, "json").catch(() => null)));
    const buckets = {};
    dates.forEach((d, i) => { if (values[i]) buckets[d] = values[i]; });
    const incidents = await kv.get("incidents", "json").catch(() => null);
    return buildHistory(buckets, incidents, nowMs);
  } catch {
    return unavailableHistory(nowMs);
  }
}

export async function loadHistory(env, nowMs = Date.now(), fetchImpl = fetch) {
  const e = env || {};
  if (e.UPTIME_STATE) return readHistoryFromKv(e.UPTIME_STATE, nowMs);
  if (typeof e.UPTIME_HISTORY_URL === "string" && /^https:\/\//.test(e.UPTIME_HISTORY_URL)) {
    try {
      const res = await fetchImpl(e.UPTIME_HISTORY_URL, { headers: { accept: "application/json" } });
      if (!res.ok) return unavailableHistory(nowMs);
      return sanitizeHistory(await res.json(), nowMs);
    } catch {
      return unavailableHistory(nowMs);
    }
  }
  return unavailableHistory(nowMs);
}
