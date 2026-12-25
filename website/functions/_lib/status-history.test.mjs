import assert from "node:assert/strict";
import test from "node:test";
import { loadHistory, sanitizeHistory } from "./status-history.js";
import { onRequestGet } from "../api/status-history.js";

const NOW = Date.parse("2026-12-25T12:00:00Z");

function kv(data) {
  return { async get(key, type) { return key in data ? data[key] : null; } };
}

test("no binding and no URL gives an unavailable payload", async () => {
  const h = await loadHistory({}, NOW);
  assert.equal(h.available, false);
  assert.deepEqual(h.history, []);
  assert.equal(h.days, 90);
});

test("KV binding is read directly", async () => {
  const h = await loadHistory({ UPTIME_STATE: kv({
    "daily:2026-12-25": { checks: { stealth: { up: 10, total: 10 }, website: { up: 9, total: 10 } } },
    incidents: [{ check: "website", start: "2026-12-25T11:00:00.000Z", end: null }],
  }) }, NOW);
  assert.equal(h.available, true);
  assert.equal(h.history.length, 90);
  assert.equal(h.history[89].checks.stealth.pct, 100);
  assert.equal(h.history[89].checks.website.pct, 90);
  assert.equal(h.incidents[0].check, "website");
});

test("worker URL is fetched server-side and unexpected fields are stripped", async () => {
  let called = "";
  const fetchImpl = async (url) => {
    called = url;
    return { ok: true, async json() { return {
      history: [{ date: "2026-12-25", checks: { egress: { up: 5, total: 5 } }, secret: "x" }],
      incidents: [{ check: "egress", start: "2026-12-24T00:00:00.000Z", end: "2026-12-24T00:10:00.000Z", address: "1.2.3.4" }],
      internal: "hidden",
    }; } };
  };
  const h = await loadHistory({ UPTIME_HISTORY_URL: "https://uptime.example/history" }, NOW, fetchImpl);
  assert.equal(called, "https://uptime.example/history");
  assert.equal(h.available, true);
  assert.equal(JSON.stringify(h).includes("hidden"), false);
  assert.equal(JSON.stringify(h).includes("1.2.3.4"), false);
  assert.equal(JSON.stringify(h).includes("secret"), false);
  const insecure = await loadHistory({ UPTIME_HISTORY_URL: "http://uptime.example/history" }, NOW, fetchImpl);
  assert.equal(insecure.available, false);
});

test("worker failures fall back to unavailable", async () => {
  const h = await loadHistory({ UPTIME_HISTORY_URL: "https://uptime.example/history" }, NOW, async () => { throw new Error("down"); });
  assert.equal(h.available, false);
  assert.equal(sanitizeHistory(null, NOW).available, false);
});

test("the route always answers 200 JSON", async () => {
  const res = await onRequestGet({ env: {} });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /application\/json/);
  assert.equal((await res.json()).available, false);
});
