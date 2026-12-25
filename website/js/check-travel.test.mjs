// Unit tests for the travel VPN readiness guide (item 14).
import test from "node:test";
import assert from "node:assert/strict";
import { SCENARIOS, DEVICES, stepsFor, stepText, countryNote, COUNTRIES, progressOf } from "./check-travel.js";

test("every scenario and device produces steps with English and Spanish text", () => {
  for (const s of SCENARIOS) for (const d of DEVICES) {
    const ids = stepsFor(s, d);
    assert.ok(ids.length >= 5, s + "/" + d);
    assert.equal(new Set(ids).size, ids.length, "no duplicate steps");
    for (const id of ids) {
      assert.ok(stepText(id, "en"), "en " + id);
      assert.ok(stepText(id, "es"), "es " + id);
    }
  }
});

test("Android gets Always-on and lockdown, blocked networks get Stealth, and Auto only suggests", () => {
  assert.ok(stepsFor("wifi", "android").includes("alwayson"));
  assert.equal(stepsFor("wifi", "windows").includes("alwayson"), false);
  assert.ok(stepsFor("wifi", "linux").includes("killswitch"));
  assert.ok(stepsFor("blocked", "android").includes("stealth"));
  assert.match(stepText("stealth", "en").detail, /does not switch by itself/);
  assert.match(stepText("stealth", "es").detail, /No cambia por sí solo/);
  assert.ok(stepsFor("wifi", "iphone").includes("iphone"));
});

test("Spanish step links point to Spanish pages", () => {
  for (const s of SCENARIOS) for (const id of stepsFor(s, "android")) {
    const link = stepText(id, "es").link;
    if (link) assert.match(link[0], /^\/es\//, id);
  }
});

test("country notes exist in both languages and progress is clamped", () => {
  assert.equal(COUNTRIES.en.length, COUNTRIES.es.length);
  assert.match(countryNote("py", "en"), /Paraguay/);
  assert.equal(countryNote("unknown", "es"), COUNTRIES.es[COUNTRIES.es.length - 1][2]);
  assert.equal(progressOf(0, 0), 0);
  assert.equal(progressOf(3, 6), 0.5);
  assert.equal(progressOf(9, 6), 1);
});
