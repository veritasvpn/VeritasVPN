import test from "node:test";
import assert from "node:assert/strict";
import { fill, formatLocalTime, edgeName, toolLang } from "./check-ui.js";
import { toolCopy } from "./check-tool-copy.js";

function shape(value, path = "") {
  if (Array.isArray(value)) return [path + "[" + value.length + "]"];
  if (value && typeof value === "object") return Object.keys(value).sort().flatMap((k) => shape(value[k], path + "." + k));
  return [path + ":" + typeof value];
}

test("tool-page copy has the same keys in English and Spanish", () => {
  assert.deepEqual(shape(toolCopy.es), shape(toolCopy.en));
});

test("tool-page copy never shows raw status codes or error text", () => {
  const text = JSON.stringify(toolCopy);
  assert.equal(/\b(4\d\d|5\d\d)\b/.test(text), false);
  assert.equal(/Request failed|err\.message|undefined/.test(text), false);
});

test("fill replaces known placeholders and keeps unknown ones", () => {
  assert.equal(fill("{done} of {total}", { done: 3, total: 6 }), "3 of 6");
  assert.equal(fill("seen {n}×", {}), "seen {n}×");
});

test("formatLocalTime shows a readable local time instead of a UTC timestamp", () => {
  assert.equal(formatLocalTime("2026-12-13T09:46:12.379Z", "en", "America/Asuncion"), "13 Dec 2026, 06:46");
  assert.match(formatLocalTime("2026-12-13T09:46:12.379Z", "es", "America/Asuncion"), /^13 dic 2026,? 06:46$/);
  assert.equal(formatLocalTime("not a date", "en"), "");
  assert.equal(formatLocalTime("", "en"), "");
});

test("edgeName shows the city for common edge codes and the code otherwise", () => {
  assert.equal(edgeName("IAD"), "Ashburn (IAD)");
  assert.equal(edgeName("asu"), "Asunción (ASU)");
  assert.equal(edgeName("XYZ"), "XYZ");
  assert.equal(edgeName(""), "");
});

test("toolLang picks Spanish from the page language and falls back to English", () => {
  assert.equal(toolLang({ documentElement: { lang: "es" } }), "es");
  assert.equal(toolLang({ documentElement: { lang: "en" } }), "en");
  assert.equal(toolLang(null), "en");
});
