import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildRecord, isValidRecord, normalizeRecords, appendRecord, scoreResults, toResultState, exportJson,
  openHistoryStore, historyCopy, MAX_RECORDS, LS_KEY,
} from "./check-history.js";

const NOW = Date.parse("2026-12-17T12:00:00Z");

test("record builder keeps only the schema v1 fields", () => {
  const r = buildRecord({ tool: "report", results: { address: "warn", dns: "pass", webrtc: "pass", ipv6: "unknown", browser: "pass" }, vpnMatch: false }, NOW);
  assert.deepEqual(Object.keys(r).sort(), ["results", "score", "tool", "ts", "unknownCount", "v", "vpnMatch"]);
  assert.equal(r.v, 1);
  assert.equal(r.ts, "2026-12-17T12:00:00.000Z");
  assert.equal(r.score, 3);
  assert.equal(r.unknownCount, 1);
  assert.equal(r.vpnMatch, false);
});

test("record builder rejects any key that is not on the allowlist", () => {
  for (const extra of [{ ip: "203.0.113.10" }, { email: "a@example.com" }, { url: "https://example.com" }, { resolver: "192.0.2.53" }]) {
    assert.throws(() => buildRecord({ tool: "ip", results: { address: "warn" }, ...extra }, NOW));
  }
  assert.throws(() => buildRecord({ tool: "ip", results: { address: "warn", "203.0.113.10": "pass" } }, NOW));
  assert.throws(() => buildRecord({ tool: "ip", results: { address: "203.0.113.10" } }, NOW));
  assert.throws(() => buildRecord({ tool: "203.0.113.10", results: { address: "warn" } }, NOW));
  assert.throws(() => buildRecord({ tool: "ip", results: {} }, NOW));
  assert.throws(() => buildRecord(null, NOW));
});

test("score rule: one point per passing check, unknowns counted apart", () => {
  assert.deepEqual(scoreResults({ address: "pass", dns: "warn", webrtc: "unknown" }), { score: 1, unknownCount: 1, total: 3 });
  assert.deepEqual(scoreResults({ breach: "pass" }), { score: 1, unknownCount: 0, total: 1 });
  assert.equal(toResultState("ok"), "pass");
  assert.equal(toResultState("warn"), "warn");
  assert.equal(toResultState("neutral"), "unknown");
  assert.equal(buildRecord({ tool: "vpn", results: { address: "pass" }, vpnMatch: "yes" > "no" ? undefined : null }, NOW).vpnMatch, null);
});

test("stored records are validated, and the history keeps at most 200, dropping the oldest", () => {
  const good = buildRecord({ tool: "ip", results: { address: "pass" }, vpnMatch: true }, NOW);
  assert.equal(isValidRecord(good), true);
  assert.equal(isValidRecord({ ...good, ip: "203.0.113.10" }), false);
  assert.equal(isValidRecord({ ...good, score: 7 }), false);
  assert.equal(isValidRecord({ ...good, v: 2 }), false);
  let list = [];
  for (let i = 0; i < MAX_RECORDS + 5; i += 1) {
    list = appendRecord(list, buildRecord({ tool: "ip", results: { address: "warn" } }, NOW + i * 1000));
  }
  assert.equal(list.length, MAX_RECORDS);
  assert.equal(list[0].ts, new Date(NOW + 5000).toISOString());
  assert.deepEqual(normalizeRecords([{ bad: true }, good]).length, 1);
});

function memoryLocalStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

test("localStorage fallback saves, lists, exports and deletes all history", async () => {
  const win = { localStorage: memoryLocalStorage() };
  const store = await openHistoryStore(win);
  assert.equal(store.kind, "localstorage");
  assert.equal((await store.add(buildRecord({ tool: "dns", results: { dns: "warn" } }, NOW))).ok, true);
  let { records } = await store.list();
  assert.equal(records.length, 1);
  const exported = JSON.parse(exportJson(records));
  assert.equal(exported.records.length, 1);
  assert.equal(/\d+\.\d+\.\d+\.\d+/.test(win.localStorage.getItem(LS_KEY)), false);
  assert.equal((await store.clear()).ok, true);
  ({ records } = await store.list());
  assert.equal(records.length, 0);
});

test("when both IndexedDB and localStorage are blocked, nothing is saved", async () => {
  const win = { indexedDB: { open() { throw new Error("blocked"); } }, get localStorage() { throw new Error("blocked"); } };
  const store = await openHistoryStore(win);
  assert.equal(store.kind, "none");
  assert.equal((await store.add(buildRecord({ tool: "ip", results: { address: "warn" } }, NOW))).ok, false);
});

function shape(value, path = "") {
  if (value && typeof value === "object") return Object.keys(value).sort().flatMap((k) => shape(value[k], path + "." + k));
  return [path];
}

test("history copy has the same keys in English and Spanish and only plain sentences", () => {
  assert.deepEqual(shape(historyCopy.en), shape(historyCopy.es));
  const text = JSON.stringify(historyCopy);
  assert.equal(/\b(4\d\d|5\d\d)\b|unprotected|Request failed|undefined|IndexedDB error/i.test(text), false);
  assert.equal(historyCopy.en.saveFailed, "This browser does not allow saving here. Nothing was saved.");
});

test("history pages exist in English and Spanish and load no third party", () => {
  for (const p of ["../check/history.html", "../es/check/history.html"]) {
    const html = readFileSync(new URL(p, import.meta.url), "utf8");
    assert.match(html, /data-history-page/);
    assert.match(html, /\/js\/check-history\.js/);
    assert.equal(/style="|<style/.test(html), false);
    assert.equal(/unprotected/i.test(html), false);
  }
});

test("buildRecord accepts site tracker check and rejects any URL field", () => {
  const rec = buildRecord({ tool: "site", results: { site: "pass" }, vpnMatch: null }, 1700000000000);
  assert.equal(rec.tool, "site");
  assert.equal(rec.score, 1);
  assert.equal(rec.unknownCount, 0);
  assert.throws(() => buildRecord({ tool: "site", results: { site: "pass" }, vpnMatch: null, url: "https://example.com" }));
});
