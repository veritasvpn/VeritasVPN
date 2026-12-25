// 90-day daily uptime history and incident list for the public /status page
// (zero-cost features plan, item 9). Pure functions, unit-tested in Node.
//
// Storage: one KV key per UTC day ("daily:YYYY-MM-DD") holding up/total counts per
// check, plus one "incidents" key. Only check names, counts and times are stored.
import { CHECKS } from "./state.mjs";

export const HISTORY_DAYS = 90;
export const DAY_TTL_SECONDS = (HISTORY_DAYS + 2) * 24 * 60 * 60;
export const INCIDENTS_KEY = "incidents";
export const MAX_INCIDENTS = 50;
export const MAX_RECENT_INCIDENTS = 10;

export function dayKey(nowMs) {
  return "daily:" + new Date(nowMs).toISOString().slice(0, 10);
}

export function dayString(nowMs) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function counts(value) {
  const up = Number(value && value.up) || 0;
  const total = Number(value && value.total) || 0;
  return { up: Math.max(0, Math.min(up, total)), total: Math.max(0, total) };
}

/** Add one minute of probe results to a day's bucket. */
export function addSample(bucket, probes) {
  const prev = bucket && typeof bucket === "object" && !Array.isArray(bucket) ? bucket : {};
  const next = { checks: {} };
  for (const check of CHECKS) {
    const c = counts(prev.checks && prev.checks[check]);
    next.checks[check] = { up: c.up + (probes && probes[check] === true ? 1 : 0), total: c.total + 1 };
  }
  return next;
}

/** Update the incident list from the alert transitions computed by advanceChecks. */
export function updateIncidents(list, previous, next, sends, nowMs) {
  const incidents = Array.isArray(list) ? list.map((i) => ({ ...i })) : [];
  const iso = new Date(nowMs).toISOString();
  for (const check of CHECKS) {
    const wasAlerted = Boolean(previous && previous[check] && previous[check].alerted);
    const isAlerted = Boolean(next && next[check] && next[check].alerted);
    const open = incidents.find((i) => i.check === check && !i.end);
    if (!wasAlerted && isAlerted && !open) {
      // The alert fires on the second failed minute, so the incident began a minute earlier.
      incidents.push({ check, start: new Date(nowMs - 60_000).toISOString(), end: null });
    } else if (wasAlerted && !isAlerted && open) {
      open.end = iso;
    }
  }
  incidents.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  return incidents.slice(-MAX_INCIDENTS);
}

export function percent(up, total) {
  if (!total) return null;
  return Math.round((up / total) * 10000) / 100;
}

/** Build the public /history payload from stored day buckets and incidents. */
export function buildHistory(bucketsByDay, incidents, nowMs) {
  const days = [];
  const totals = Object.fromEntries(CHECKS.map((c) => [c, { up: 0, total: 0 }]));
  for (let i = HISTORY_DAYS - 1; i >= 0; i--) {
    const date = dayString(nowMs - i * 86_400_000);
    const bucket = bucketsByDay && bucketsByDay[date];
    const checks = {};
    for (const check of CHECKS) {
      const c = bucket && bucket.checks ? counts(bucket.checks[check]) : { up: 0, total: 0 };
      checks[check] = { up: c.up, total: c.total, pct: percent(c.up, c.total) };
      totals[check].up += c.up;
      totals[check].total += c.total;
    }
    days.push({ date, checks });
  }
  const summary = {};
  for (const check of CHECKS) summary[check] = { ...totals[check], pct: percent(totals[check].up, totals[check].total) };
  const cutoff = nowMs - HISTORY_DAYS * 86_400_000;
  const recent = (Array.isArray(incidents) ? incidents : [])
    .filter((i) => i && CHECKS.includes(i.check) && typeof i.start === "string")
    .filter((i) => !i.end || Date.parse(i.end) >= cutoff)
    .slice(-MAX_RECENT_INCIDENTS)
    .reverse()
    .map((i) => ({ check: i.check, start: i.start, end: i.end || null }));
  const recorded = days.filter((d) => CHECKS.some((c) => d.checks[c].total > 0)).length;
  return {
    available: recorded > 0,
    generatedAt: new Date(nowMs).toISOString(),
    days: HISTORY_DAYS,
    recordedDays: recorded,
    checks: [...CHECKS],
    history: days,
    summary,
    incidents: recent,
  };
}

export function unavailableHistory(nowMs = Date.now()) {
  return { available: false, generatedAt: new Date(nowMs).toISOString(), days: HISTORY_DAYS, recordedDays: 0, checks: [...CHECKS], history: [], summary: {}, incidents: [] };
}

/** True on every fifth minute (UTC minute divisible by 5). */
export function shouldSampleDay(nowMs) {
  return Math.floor(nowMs / 60_000) % 5 === 0;
}

/** Record one minute. Never throws: history failures must not stop alerts. */
export async function recordHistory(kv, probes, previous, next, sends, nowMs) {
  if (!kv) return false;
  try {
    // Sample the daily bucket every 5 minutes (~288 writes/day) to stay under the
    // KV free tier of 1,000 writes/day. Live probes and alerts still run every minute.
    if (shouldSampleDay(nowMs)) {
      const key = dayKey(nowMs);
      const bucket = await kv.get(key, "json");
      await kv.put(key, JSON.stringify(addSample(bucket, probes)), { expirationTtl: DAY_TTL_SECONDS });
    }
    const stored = await kv.get(INCIDENTS_KEY, "json");
    const updated = updateIncidents(stored, previous, next, sends, nowMs);
    if (JSON.stringify(updated) !== JSON.stringify(Array.isArray(stored) ? stored : [])) {
      await kv.put(INCIDENTS_KEY, JSON.stringify(updated));
    }
    return true;
  } catch (error) {
    console.error("veritas-uptime: history was not recorded", error && error.name);
    return false;
  }
}

/** Read the last 90 days. Returns an unavailable payload when KV is missing or fails. */
export async function readHistory(kv, nowMs) {
  if (!kv) return unavailableHistory(nowMs);
  try {
    const dates = [];
    for (let i = HISTORY_DAYS - 1; i >= 0; i--) dates.push(dayString(nowMs - i * 86_400_000));
    const values = await Promise.all(dates.map((d) => kv.get("daily:" + d, "json").catch(() => null)));
    const buckets = {};
    dates.forEach((d, i) => { if (values[i]) buckets[d] = values[i]; });
    const incidents = await kv.get(INCIDENTS_KEY, "json").catch(() => null);
    return buildHistory(buckets, incidents, nowMs);
  } catch {
    return unavailableHistory(nowMs);
  }
}
