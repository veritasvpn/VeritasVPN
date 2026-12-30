import assert from "node:assert/strict";
import test from "node:test";
import {
  addSample,
  shouldSampleDay,
  buildHistory,
  dayKey,
  readHistory,
  recordHistory,
  unavailableHistory,
  updateIncidents,
} from "./history.mjs";

const NOW = Date.parse("2026-12-25T12:00:00Z");
const ok = { website: true, readyz: true, billing: true, egress: true, stealth: true };

function memoryKv(initial = {}) {
  const store = new Map(Object.entries(initial));
  const puts = [];
  return {
    store,
    puts,
    async get(key, type) {
      if (!store.has(key)) return null;
      const v = store.get(key);
      return type === "json" ? JSON.parse(v) : v;
    },
    async put(key, value, opts) {
      puts.push({ key, opts });
      store.set(key, value);
    },
  };
}

test("day keys are UTC dates", () => {
  assert.equal(dayKey(Date.parse("2026-12-25T23:30:00-05:00")), "daily:2026-12-26");
});

test("addSample counts up and total per check and ignores bad stored data", () => {
  let b = addSample(null, ok);
  b = addSample(b, { ...ok, stealth: false });
  b = addSample(b, { ...ok, website: false });
  assert.deepEqual(b.checks.website, { up: 2, total: 3 });
  assert.deepEqual(b.checks.stealth, { up: 2, total: 3 });
  assert.deepEqual(b.checks.egress, { up: 3, total: 3 });
  const fixed = addSample({ checks: { website: { up: 99, total: 2 } } }, ok);
  assert.deepEqual(fixed.checks.website, { up: 3, total: 3 });
});

test("incidents open on the alert transition and close on recovery", () => {
  const calm = { stealth: { alerted: false } };
  const alerted = { stealth: { alerted: true } };
  let list = updateIncidents([], calm, calm, [], NOW);
  assert.deepEqual(list, []);
  list = updateIncidents(list, calm, alerted, ["stealth"], NOW);
  assert.equal(list.length, 1);
  assert.equal(list[0].check, "stealth");
  assert.equal(list[0].start, new Date(NOW - 60_000).toISOString());
  assert.equal(list[0].end, null);
  // Still alerted: no duplicate.
  list = updateIncidents(list, alerted, alerted, [], NOW + 60_000);
  assert.equal(list.length, 1);
  list = updateIncidents(list, alerted, calm, [], NOW + 120_000);
  assert.equal(list[0].end, new Date(NOW + 120_000).toISOString());
});

test("incidents are capped at 50", () => {
  let list = [];
  for (let i = 0; i < 60; i++) {
    const t = NOW + i * 600_000;
    list = updateIncidents(list, { egress: { alerted: false } }, { egress: { alerted: true } }, [], t);
    list = updateIncidents(list, { egress: { alerted: true } }, { egress: { alerted: false } }, [], t + 60_000);
  }
  assert.equal(list.length, 50);
});

test("buildHistory returns 90 days, percentages, and newest incidents first", () => {
  const buckets = {
    "2026-12-25": { checks: { website: { up: 1439, total: 1440 }, stealth: { up: 720, total: 1440 } } },
    "2026-12-24": { checks: { website: { up: 1440, total: 1440 } } },
  };
  const incidents = [
    { check: "egress", start: "2026-12-20T01:00:00.000Z", end: "2026-12-20T01:05:00.000Z" },
    { check: "stealth", start: "2026-12-25T10:00:00.000Z", end: null },
    { check: "website", start: "2026-06-01T00:00:00.000Z", end: "2026-06-01T01:00:00.000Z" },
    { check: "bogus", start: "2026-12-25T10:00:00.000Z", end: null },
  ];
  const h = buildHistory(buckets, incidents, NOW);
  assert.equal(h.available, true);
  assert.equal(h.history.length, 90);
  assert.equal(h.history[0].date, "2026-09-27");
  assert.equal(h.history[89].date, "2026-12-25");
  assert.equal(h.history[89].checks.website.pct, 99.93);
  assert.equal(h.history[89].checks.stealth.pct, 50);
  assert.equal(h.history[0].checks.website.pct, null);
  assert.equal(h.recordedDays, 2);
  assert.equal(h.summary.website.pct, 99.97);
  assert.deepEqual(h.incidents.map((i) => i.check), ["stealth", "egress"]);
  assert.equal(h.incidents[0].end, null);
});

test("buildHistory with no data is unavailable but still lists 90 empty days", () => {
  const h = buildHistory({}, [], NOW);
  assert.equal(h.available, false);
  assert.equal(h.recordedDays, 0);
  assert.equal(h.history.length, 90);
  assert.deepEqual(unavailableHistory(NOW).history, []);
});

test("recordHistory writes the day bucket with a TTL and incidents only when they change", async () => {
  const kv = memoryKv();
  const calm = { stealth: { alerted: false } };
  assert.equal(await recordHistory(kv, ok, calm, calm, [], NOW), true);
  assert.equal(await recordHistory(kv, { ...ok, stealth: false }, calm, calm, [], NOW + 60_000), true);
  const dayPuts = kv.puts.filter((p) => p.key === "daily:2026-12-25");
  // NOW is 12:00 (a 5-minute tick); 12:01 is not, so only one daily write.
  assert.equal(dayPuts.length, 1);
  assert.equal(dayPuts[0].opts.expirationTtl, 92 * 24 * 60 * 60);
  assert.equal(kv.puts.filter((p) => p.key === "incidents").length, 0);
  await recordHistory(kv, { ...ok, stealth: false }, calm, { stealth: { alerted: true } }, ["stealth"], NOW + 120_000);
  assert.equal(kv.puts.filter((p) => p.key === "incidents").length, 1);
  const h = await readHistory(kv, NOW + 120_000);
  assert.equal(h.history[89].checks.stealth.total, 1);
  assert.equal(h.history[89].checks.stealth.up, 1);
  assert.equal(h.incidents.length, 1);
});

test("recordHistory and readHistory degrade gracefully without KV or when KV fails", async () => {
  assert.equal(await recordHistory(undefined, ok, {}, {}, [], NOW), false);
  const broken = { async get() { throw new Error("kv down"); }, async put() { throw new Error("kv down"); } };
  assert.equal(await recordHistory(broken, ok, {}, {}, [], NOW), false);
  assert.equal((await readHistory(broken, NOW)).available, false);
  assert.equal((await readHistory(undefined, NOW)).available, false);
});

test("daily bucket is written only on 5-minute ticks, incidents still record immediately", async () => {
  assert.equal(shouldSampleDay(NOW), true);
  assert.equal(shouldSampleDay(NOW + 60_000), false);
  assert.equal(shouldSampleDay(NOW + 4 * 60_000), false);
  assert.equal(shouldSampleDay(NOW + 5 * 60_000), true);

  const kv = memoryKv();
  const calm = { stealth: { alerted: false } };
  const alerted = { stealth: { alerted: true } };
  // Minutes 12:01 through 12:04 are not 5-minute ticks.
  for (let m = 1; m <= 4; m++) {
    await recordHistory(kv, ok, calm, calm, [], NOW + m * 60_000);
  }
  assert.equal(kv.puts.filter((p) => p.key.startsWith("daily:")).length, 0);

  // An incident that opens on a non-5-minute tick is still written immediately.
  await recordHistory(kv, { ...ok, stealth: false }, calm, alerted, ["stealth"], NOW + 2 * 60_000);
  assert.equal(kv.puts.filter((p) => p.key === "incidents").length, 1);
  assert.equal(kv.puts.filter((p) => p.key.startsWith("daily:")).length, 0);

  // Recovery on a non-5-minute tick closes the incident immediately.
  await recordHistory(kv, ok, alerted, calm, [], NOW + 3 * 60_000);
  assert.equal(kv.puts.filter((p) => p.key === "incidents").length, 2);
  assert.equal(kv.puts.filter((p) => p.key.startsWith("daily:")).length, 0);

  // 12:05 is a 5-minute tick and writes the daily bucket.
  await recordHistory(kv, ok, calm, calm, [], NOW + 5 * 60_000);
  const dayPuts = kv.puts.filter((p) => p.key === "daily:2026-12-25");
  assert.equal(dayPuts.length, 1);
  assert.equal(dayPuts[0].opts.expirationTtl, 92 * 24 * 60 * 60);
});

import { medianFromTiming, sanitizeMs, LATENCY_BUCKETS_MS } from "./history.mjs";

test("addSample records response-time summaries without extra KV keys and ignores invalid or failed timings", () => {
  assert.equal(sanitizeMs(-5), null);
  assert.equal(sanitizeMs(NaN), null);
  assert.equal(sanitizeMs(999999), null);
  assert.equal(sanitizeMs(142.6), 143);

  let b = addSample(null, { website: true, readyz: true, billing: false, egress: true, stealth: true }, {
    website: 80,
    readyz: 180,
    billing: 9000, // probe failed, must be ignored
    egress: 220,
    stealth: -10, // negative, must be ignored
  });
  b = addSample(b, { website: true, readyz: true, billing: true, egress: true, stealth: true }, {
    website: 90,
    readyz: 240,
    billing: 310,
    egress: 260,
    stealth: 120,
  });
  b = addSample(b, { website: true, readyz: true, billing: true, egress: true, stealth: true }, {
    website: 600,
    readyz: 190,
    billing: 320,
    egress: 240,
    stealth: 140,
  });

  assert.equal(b.checks.website.msCount, 3);
  assert.equal(b.checks.website.msMin, 80);
  assert.equal(b.checks.website.msMax, 600);
  assert.equal(b.checks.website.msBins.length, LATENCY_BUCKETS_MS.length + 1);
  // Median of [80, 90, 600] lies in the 50..100 bin (midpoint 75, clamped to min 80).
  assert.equal(medianFromTiming(b.checks.website), 80);
  assert.equal(b.checks.billing.msCount, 2);
  assert.equal(b.checks.stealth.msCount, 2);
});

test("buildHistory stays backward compatible with old buckets lacking timing data", () => {
  const now = Date.parse("2026-12-30T12:00:00Z");
  const oldBucket = {
    checks: {
      website: { up: 288, total: 288 },
      readyz: { up: 288, total: 288 },
      billing: { up: 288, total: 288 },
      egress: { up: 280, total: 288 },
      stealth: { up: 288, total: 288 },
    },
  };
  const out = buildHistory({ "2026-12-29": oldBucket }, [], now);
  const d = out.history.find((x) => x.date === "2026-12-29");
  assert.equal(d.checks.egress.up, 280);
  assert.equal(d.checks.egress.total, 288);
  assert.equal(d.checks.egress.medianMs, null);
});
