import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const en = readFileSync(new URL("../pay-stablecoin.html", import.meta.url), "utf8");
const es = readFileSync(new URL("../es/pay-stablecoin.html", import.meta.url), "utf8");
const account = readFileSync(new URL("../account/js/account-app-v4.js", import.meta.url), "utf8");
const billing = readFileSync(new URL("./billing.js", import.meta.url), "utf8");

test("stablecoin explainer pages exist in EN and ES with matching structure", () => {
  assert.match(en, /<html lang="en">/);
  assert.match(es, /<html lang="es">/);
  assert.equal((en.match(/<h2>/g) || []).length, (es.match(/<h2>/g) || []).length);
  for (const html of [en, es]) {
    assert.match(html, /href="\/\?signin=1"/);
    assert.match(html, /href="\/account\/#\/subscription"/);
    assert.doesNotMatch(html, /<form|<input|<textarea/i);
    assert.doesNotMatch(html, /style="/);
    assert.doesNotMatch(html, /<script(?![^>]*src=)(?![^>]*application\/ld\+json)/i);
  }
  assert.match(en, /hreflang="es" href="https:\/\/veritasvpn\.cloud\/es\/pay-stablecoin"/);
  assert.match(es, /hreflang="en" href="https:\/\/veritasvpn\.cloud\/pay-stablecoin"/);
});

test("Spanish explainer navigation and footer are in Spanish", () => {
  assert.match(es, />Aprender</);
  assert.match(es, /Todos los derechos reservados/);
  assert.doesNotMatch(es, /All rights reserved/);
});

test("account waitlist uses the billing waitlist API and plain sentences", () => {
  assert.match(billing, /\/api\/v1\/billing\/waitlist/);
  assert.match(billing, /method: 'DELETE'/);
  // B2c: account strings live in the language copy files.
  const accountCopyEn = readFileSync(new URL("./account-copy.en.js", import.meta.url), "utf8");
  assert.match(accountCopyEn, /Tell me when USDC and USDT checkout opens/);
  assert.match(accountCopyEn, /USDC and USDT checkout is now open\./);
});
