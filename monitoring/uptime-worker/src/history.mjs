// 90-day daily uptime history, response-time summaries, and incident list for the
// public /status page (zero-cost features plan, item 9; 12-ideas plan, idea 3).
// Pure functions, unit-tested in Node.
//
// Storage: one KV key per UTC day ("daily:YYYY-MM-DD") holding up/total counts and
// fixed-bucket response-time summaries per check, plus one "incidents" key.
// Only check names, counts, aggregate timings, and times are stored (never IPs).
import { CHECKS } from "./state.mjs";

export const HISTORY_DAYS = 90;
export const DAY_TTL_SECONDS = (HISTORY_DAYS + 2) * 24 * 60 * 60;
export const INCIDENTS_KEY = "incidents";
export const MAX_INCIDENTS = 50;
export const MAX_RECENT_INCIDENTS = 10;
export const MAX_TIMING_MS = 60_000;
// Fixed upper bounds (ms) for 11 bins plus 1 overflow bin (>10000 ms) = 12 integers.
export const LATENCY_BUCKETS_MS = [50, 100, 200, 300, 500, 750, 1000, 1500, 2500, 5000, 10000];
const BIN_COUNT = LATENCY_BUCKETS_MS.length + 1;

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

export function sanitizeMs(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0 || value > MAX_TIMING_MS) return null;
  return Math.round(value);
}

export function bucketIndexForMs(ms) {
  for (let i = 0; i < LATENCY_BUCKETS_MS.length; i++) {
    if (ms <= LATENCY_BUCKETS_MS[i]) return i;
  }
  return LATENCY_BUCKETS_MS.length;
}

function readTiming(value) {
  if (!value || typeof value !== "object") return null;
  const msCount = Number(value.msCount);
  if (!Number.isInteger(msCount) || msCount <= 0) return null;
  const msSum = Number(value.msSum);
  const msMin = Number(value.msMin);
  const msMax = Number(value.msMax);
  const rawBins = Array.isArray(value.msBins) && value.msBins.length === BIN_COUNT ? value.msBins : null;
  if (!Number.isFinite(msSum) || msSum < 0 || !Number.isFinite(msMin) || !Number.isFinite(msMax) || !rawBins) {
    return null;
  }
  const msBins = rawBins.map((n) => (Number.isInteger(n) && n >= 0 ? n : 0));
  return { msCount, msSum, msMin, msMax, msBins };
}

export function medianFromTiming(value) {
  const t = readTiming(value);
  if (!t) return null;
  const total = t.msBins.reduce((a, b) => a + b, 0);
  if (total <= 0) return null;
  const target = Math.ceil(total / 2);
  let acc = 0;
  for (let i = 0; i < t.msBins.length; i++) {
    acc += t.msBins[i];
    if (acc >= target) {
      const low = i === 0 ? 0 : LATENCY_BUCKETS_MS[i - 1];
      const high = i < LATENCY_BUCKETS_MS.length ? LATENCY_BUCKETS_MS[i] : t.msMax;
      const mid = Math.round((low + Math.max(low, high)) / 2);
      return Math.max(t.msMin, Math.min(t.msMax, mid));
    }
  }
  return Math.round(t.msSum / t.msCount);
}

/** Add one sample of probe results (and optional per-check response times in ms) to a day's bucket. */
export function addSample(bucket, probes, timings) {
  const prev = bucket && typeof bucket === "object" && !Array.isArray(bucket) ? bucket : {};
  const next = { checks: {} };
  for (const check of CHECKS) {
    const prevCheck = prev.checks && prev.checks[check];
    const c = counts(prevCheck);
    const isUp = Boolean(probes && probes[check] === true);
    const entry = { up: c.up + (isUp ? 1 : 0), total: c.total + 1 };
    const existingTiming = readTiming(prevCheck);
    const ms = isUp && timings ? sanitizeMs(timings[check]) : null;
    if (existingTiming || ms !== null) {
      const bins = existingTiming ? [...existingTiming.msBins] : new Array(BIN_COUNT).fill(0);
      let msCount = existingTiming ? existingTiming.msCount : 0;
      let msSum = existingTiming ? existingTiming.msSum : 0;
      let msMin = existingTiming ? existingTiming.msMin : ms;
      let msMax = existingTiming ? existingTiming.msMax : ms;
      if (ms !== null) {
        bins[bucketIndexForMs(ms)] += 1;
        msCount += 1;
        msSum += ms;
        msMin = msMin === null ? ms : Math.min(msMin, ms);
        msMax = msMax === null ? ms : Math.max(msMax, ms);
      }
      entry.msCount = msCount;
      entry.msSum = msSum;
      entry.msMin = msMin;
      entry.msMax = msMax;
      entry.msBins = bins;
    }
    next.checks[check] = entry;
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
      const raw = bucket && bucket.checks ? bucket.checks[check] : null;
      const c = raw ? counts(raw) : { up: 0, total: 0 };
      const medianMs = medianFromTiming(raw);
      checks[check] = { up: c.up, total: c.total, pct: percent(c.up, c.total), medianMs };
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
    .reverse();
  const recordedDays = days.filter((d) => CHECKS.some((c) => d.checks[c].total > 0)).length;
  return {
    available: recordedDays > 0,
    generatedAt: new Date(nowMs).toISOString(),
    days: HISTORY_DAYS,
    recordedDays,
    checks: [...CHECKS],
    history: days,
    summary,
    incidents: recent,
  };
}

export function unavailableHistory(nowMs) {
  return {
    available: false,
    generatedAt: new Date(nowMs).toISOString(),
    days: HISTORY_DAYS,
    recordedDays: 0,
    checks: [...CHECKS],
    history: [],
    summary: {},
    incidents: [],
  };
}

export function shouldSampleDay(nowMs) {
  return Math.floor(nowMs / 60_000) % 5 === 0;
}

/** Record one minute of probe results (and optional timings) into KV. Never throws: alerting must not fail on history. */
export async function recordHistory(kv, probes, previous, next, sends, nowMs, timings) {
  if (!kv) return false;
  try {
    // Sample the daily bucket every 5 minutes (~288 writes/day) to stay under the
    // KV free tier of 1,000 writes/day. Live probes and alerts still run every minute.
    // Timing summaries live inside the same daily key, so zero extra KV writes are added.
    if (shouldSampleDay(nowMs)) {
      const key = dayKey(nowMs);
      const bucket = await kv.get(key, "json");
      await kv.put(key, JSON.stringify(addSample(bucket, probes, timings)), { expirationTtl: DAY_TTL_SECONDS });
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
