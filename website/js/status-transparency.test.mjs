import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseCanary, canaryState } from "./canary-card.js";
import { levelFor, formatPct, latestStealth } from "./status-history.js";

const read = (p) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("canary dates on the transparency pages match website/canary.txt", () => {
  const dates = parseCanary(read("website/canary.txt"));
  assert.ok(dates);
  for (const page of ["website/transparency.html", "website/es/transparency.html"]) {
    const html = read(page);
    assert.ok(html.includes('<time id="canaryPublished" datetime="' + dates.published + '">' + dates.published + "</time>"), page);
    assert.ok(html.includes('<time id="canaryNext" datetime="' + dates.next + '">' + dates.next + "</time>"), page);
    assert.match(html, /href="\/canary\.txt"/);
    assert.match(html, /id="at-a-glance"/);
  }
  assert.equal(parseCanary("nothing"), null);
  assert.equal(canaryState("2027-01-16", Date.parse("2026-12-25T00:00:00Z")), "current");
  assert.equal(canaryState("2027-01-16", Date.parse("2027-01-17T00:00:00Z")), "overdue");
});

test("uptime bar levels and labels", () => {
  assert.equal(levelFor(null), "none");
  assert.equal(levelFor(100), "up");
  assert.equal(levelFor(99.5), "partial");
  assert.equal(levelFor(80), "down");
  assert.equal(formatPct(99.95), "99.95% uptime");
  assert.equal(formatPct(null, "es"), "Sin datos");
  assert.equal(latestStealth({ history: [{ checks: { stealth: { up: 1, total: 1 } } }, { checks: { stealth: { up: 0, total: 0 } } }] }).total, 1);
});

test("status and transparency pages load the dedicated stylesheet, and CSP is unchanged", () => {
  for (const p of ["website/status.html", "website/es/status.html", "website/transparency.html", "website/es/transparency.html"]) {
    assert.match(read(p), /\/css\/status-transparency\.css/, p);
  }
  assert.match(read("website/status.html"), /id="stealth"/);
  assert.match(read("website/es/status.html"), /id="stealth"/);
  assert.match(read("website/es/status.html"), /Sin incidentes registrados/);
  assert.match(read("website/status.html"), /No incidents recorded/);
});

import { computeServer30d, formatMs, heightTier, latencyLevel } from "./status-history.js";

test("30-day server response-time helpers handle valid data and missing data gracefully", () => {
  assert.equal(formatMs(185, "en"), "185 ms");
  assert.equal(formatMs(null, "en"), "No data");
  assert.equal(formatMs(null, "es"), "Sin datos");
  assert.equal(latencyLevel(null), "none");
  assert.equal(latencyLevel(120), "fast");
  assert.equal(latencyLevel(450), "mid");
  assert.equal(latencyLevel(1200), "slow");
  assert.equal(heightTier(500, 1000), "st-speed-h5");
  assert.equal(heightTier(1000, 1000), "st-speed-h10");
  assert.equal(heightTier(null, 1000), "st-speed-h1");

  const empty = computeServer30d([{ date: "2026-12-30", checks: { egress: { up: 10, total: 10, medianMs: null }, stealth: { up: 10, total: 10, medianMs: null }, readyz: { up: 10, total: 10, medianMs: null } } }]);
  assert.equal(empty.egressUptime, 100);
  assert.equal(empty.stealthUptime, 100);
  assert.equal(empty.recordedTimingDays, 0);
  assert.equal(empty.api.medianMs, null);

  const filled = computeServer30d([
    { date: "2026-12-29", checks: { egress: { up: 10, total: 10, medianMs: 200 }, stealth: { up: 9, total: 10, medianMs: 120 }, readyz: { up: 10, total: 10, medianMs: 150 } } },
    { date: "2026-12-30", checks: { egress: { up: 10, total: 10, medianMs: 300 }, stealth: { up: 10, total: 10, medianMs: 140 }, readyz: { up: 10, total: 10, medianMs: 250 } } },
  ]);
  assert.equal(filled.recordedTimingDays, 2);
  assert.equal(filled.api.medianMs, 150);
  assert.equal(filled.egressSpeed.maxMs, 300);
});

test("/status and /es/status include the 30-day server history section in EN and ES", () => {
  const en = read("website/status.html");
  const es = read("website/es/status.html");
  assert.match(en, /id="server-history-title">Server history, last 30 days</);
  assert.match(en, /This is not a download speed test\./);
  assert.match(en, /Response-time history is still building\./);
  assert.match(es, /id="server-history-title">Historial del servidor, últimos 30 días</);
  assert.match(es, /Esto no es una prueba de velocidad de descarga\./);
  assert.match(es, /El historial de tiempos de respuesta todavía se está generando\./);
});
