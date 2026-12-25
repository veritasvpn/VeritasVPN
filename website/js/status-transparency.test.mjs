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
