// Same-origin status history for /status and /es/status (zero-cost features plan, item 9).
// Reads the uptime Worker's KV data directly when the Pages project has the UPTIME_STATE
// binding, or fetches the Worker's /history from the server side when UPTIME_HISTORY_URL is set.
// The browser only ever calls this same-origin route, so the CSP connect-src does not change.

export const CHECKS = ["website", "readyz", "billing", "egress", "stealth"];
export const HISTORY_DAYS = 90;
const MAX_RECENT_INCIDENTS = 10;

const dayString = (ms) => new Date(ms).toISOString().slice(0, 10);

function counts(value) {
  const total = Math.max(0, Number(value && value.total) || 0);
  const up = Math.max(0, Math.min(Number(value && value.up) || 0, total));
  return { up, total };
}

function percent(up, total) {
  return total ? Math.round((up / total) * 10000) / 100 : null;
}

export function unavailableHistory(nowMs = Date.now()) {
  return { available: false, generatedAt: new Date(nowMs).toISOString(), days: HISTORY_DAYS, recordedDays: 0, checks: [...CHECKS], history: [], summary: {}, incidents: [] };
}

export function buildHistory(bucketsByDay, incidents, nowMs) {
  const history = [];
  const totals = Object.fromEntries(CHECKS.map((c) => [c, { up: 0, total: 0 }]));
  for (let i = HISTORY_DAYS - 1; i >= 0; i--) {
    const date = dayString(nowMs - i * 86_400_000);
    const bucket = bucketsByDay && bucketsByDay[date];
    const checks = {};
    for (const check of CHECKS) {
      const c = bucket && bucket.checks ? counts(bucket.checks[check]) : { up: 0, total: 0 };
      checks[check] = { ...c, pct: percent(c.up, c.total) };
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
  return { available: recordedDays > 0, generatedAt: new Date(nowMs).toISOString(), days: HISTORY_DAYS, recordedDays, checks: [...CHECKS], history, summary, incidents: recent };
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
