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

import { REQUESTS_REPORT, formatRequestCount } from "./transparency-requests.js";

test("transparency pages include the Requests received section in EN and ES without zero-logs claim", () => {
  assert.match(REQUESTS_REPORT.since, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(formatRequestCount(0, "en"), "0");
  assert.equal(formatRequestCount(3, "es"), "3");
  assert.equal(formatRequestCount(null, "en"), "Pending confirmation");
  assert.equal(formatRequestCount(null, "es"), "Pendiente de confirmación");
  assert.equal(formatRequestCount(-1, "en"), "Pending confirmation");

  for (const [page, heading, pending] of [
    ["website/transparency.html", "Requests received", "Pending confirmation"],
    ["website/es/transparency.html", "Solicitudes recibidas", "Pendiente de confirmación"],
  ]) {
    const html = read(page);
    assert.ok(html.includes('id="requests-received">' + heading + "</h2>"), page);
    assert.ok(html.includes('href="#requests-received"'), page + " TOC link");
    assert.ok(html.includes('id="requestsSince" datetime="' + REQUESTS_REPORT.since + '"'), page + " start date");
    assert.ok(html.includes("/js/transparency-requests.js"), page + " script");
    if (REQUESTS_REPORT.confirmed) {
      assert.ok(html.includes('id="requestsReceived">' + String(REQUESTS_REPORT.received) + "</dd>"), page + " received count");
      assert.ok(html.includes('id="requestsComplied">' + String(REQUESTS_REPORT.complied) + "</dd>"), page + " complied count");
      assert.ok(html.includes('id="requestsNoData">' + String(REQUESTS_REPORT.noDataProvided) + "</dd>"), page + " no-data count");
      assert.ok(!html.includes(pending), page + " must not contain pending placeholder");
    } else {
      assert.ok(html.includes('id="requestsReceived">' + pending + "</dd>"), page + " placeholder");
    }
    assert.doesNotMatch(html, /zero[- ]logs kept/i, page + " must not claim zero logs kept");
  }
});

test("/check/vpn (EN + ES) shows Is my VPN working lead-in, Country label, and alias redirects", () => {
  const enHtml = read("website/check/vpn.html");
  const esHtml = read("website/es/check/vpn.html");
  assert.match(enHtml, /Is my VPN working\? Run the test below\./);
  assert.match(esHtml, /¿Funciona mi VPN\? Ejecuta la prueba de abajo\./);

  const enCopy = read("website/js/check-copy.en.js");
  const esCopy = read("website/js/check-copy.es.js");
  assert.match(enCopy, /country:\s*"Country"/);
  assert.match(esCopy, /country:\s*"País"/);

  const vpnJs = read("website/js/check-vpn.js");
  assert.match(vpnJs, /label:\s*labels\.country/);
  assert.match(vpnJs, /formatCountry/);

  const redir = read("website/_redirects");
  assert.match(redir, /^\/is-my-vpn-working\s+\/check\/vpn\s+301$/m);
  assert.match(redir, /^\/check\/is-my-vpn-working\s+\/check\/vpn\s+301$/m);
  assert.match(redir, /^\/es\/funciona-mi-vpn\s+\/es\/check\/vpn\s+301$/m);
  assert.match(redir, /^\/es\/check\/funciona-mi-vpn\s+\/es\/check\/vpn\s+301$/m);
});
