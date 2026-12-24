import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import en from "./account-copy.en.js";
import es from "./account-copy.es.js";
import { LANG_STORAGE_KEY, normalizeLang, pickLang } from "./account-lang.js";

const placeholders = (s) => (s.match(/\{[a-z_]+\}/g) || []).sort().join(",");
// Brand, product or token names that are the same in both languages.
const SAME_IN_BOTH = new Set(["pay_choice_bitcoin", "pay_choice_usdc", "pay_choice_usdt", "plan_premium_name", "account_id_label", "app_version", "security_canary", "router_shield_legend"]);

test("EN and ES account copy export exactly the same keys", () => {
  assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort());
});

test("no empty values and the same placeholders in each pair", () => {
  for (const key of Object.keys(en)) {
    assert.equal(typeof en[key], "string", key);
    assert.notEqual(en[key].trim(), "", key);
    assert.notEqual(es[key].trim(), "", key + " (es)");
    assert.equal(placeholders(es[key]), placeholders(en[key]), key);
  }
});

test("Spanish text differs from English unless it is a brand or token name", () => {
  for (const key of Object.keys(en)) {
    if (SAME_IN_BOTH.has(key)) continue;
    assert.notEqual(es[key], en[key], key + " is still English");
  }
});

test("markup in copy is limited to links that exist in both languages", () => {
  for (const key of Object.keys(en)) {
    for (const value of [en[key], es[key]]) {
      const tags = value.match(/<[^>]+>/g) || [];
      for (const tag of tags) assert.match(tag, /^<\/?a(\s[^>]*)?>$|^<small>$|^<\/small>$/, key + " " + tag);
      assert.doesNotMatch(value, /style=|on[a-z]+=/i, key);
    }
  }
});

test("language choice: saved choice wins, otherwise browser language", () => {
  assert.equal(LANG_STORAGE_KEY, "veritas-lang");
  assert.equal(pickLang("en", ["es-PY"]), "en");
  assert.equal(pickLang("es", ["en-US"]), "es");
  assert.equal(pickLang(null, ["es-419", "en"]), "es");
  assert.equal(pickLang(null, "ES"), "es");
  assert.equal(pickLang("de", ["en-GB"]), "en");
  assert.equal(pickLang(null, []), "en");
  assert.equal(pickLang(null, undefined), "en");
  assert.equal(normalizeLang("fr"), null);
});

test("account page has the EN/ES switch and static copy markers, no inline script", () => {
  const html = readFileSync(new URL("../account/index.html", import.meta.url), "utf8");
  assert.match(html, /data-lang-choice="en"/);
  assert.match(html, /data-lang-choice="es"/);
  assert.match(html, /account-lang-init\.js/);
  for (const m of html.matchAll(/data-copy(?:-html|-aria)?="([^"]+)"/g)) {
    assert.ok(m[1] in en, "unknown copy key " + m[1]);
  }
  assert.doesNotMatch(html, /<script(?![^>]*src=)(?![^>]*application\/ld\+json)/i);
  assert.doesNotMatch(html, /style="/);
});

test("cookies page names the saved language setting", () => {
  const html = readFileSync(new URL("../cookies.html", import.meta.url), "utf8");
  assert.match(html, /veritas-lang/);
});
