import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const privacy = readFileSync("website/privacy.html", "utf8");
const terms = readFileSync("website/terms.html", "utf8");
const contact = readFileSync("website/contact.html", "utf8");
const transparency = readFileSync("website/transparency.html", "utf8");
const account = readFileSync("website/account/index.html", "utf8");
const accountJs = readFileSync("website/account/js/account-app-v4.js", "utf8");

test("public pages do not publish the operator legal name, RUC, or a street address", () => {
  for (const page of [privacy, terms, contact, transparency]) {
    assert.equal(page.includes("García"), false);
    assert.equal(page.includes("Vacchetta"), false);
    assert.equal(page.includes("5111281"), false);
    assert.equal(page.includes("RUC"), false);
    assert.match(page, /Asunción, Paraguay/);
    assert.match(page, /contact@veritasvpn\.cloud/);
  }
});

test("transparency page is linked from the privacy policy and does not overclaim", () => {
  const flat = transparency.replace(/\s+/g, " ");
  assert.match(privacy, /href="\/transparency"/);
  assert.match(flat, /Veritas Ark/);
  assert.match(flat, /Last updated: November 5, 2026/);
  assert.match(flat, /No independent audit/);
  assert.match(flat, /not a claim that we keep zero logs/i);
  assert.match(flat, /not a claim that the service is RAM-only/);
  assert.match(flat, /No backup contains a real user IP/);
  assert.match(flat, /On October 24, 2026 an operator deleted/);
  assert.match(flat, /error log to \/dev\/null/);
  assert.equal(flat.includes("previous backup script"), false);
  assert.equal(/audited/i.test(flat), false);
  assert.equal(flat.includes("zero logs ever"), false);
});

test("terms and privacy name the operator and are not drafts", () => {
  for (const page of [privacy, terms]) {
    assert.match(page, /Veritas Ark/);
    assert.equal(/starting point|legal counsel|legal advice|open item|early.stage/i.test(page), false);
  }
  assert.match(terms, /Last updated: December 20, 2026/);
  assert.match(privacy, /Last updated: December 20, 2026/);
  assert.match(terms, /Republic of Paraguay/);
  assert.match(terms, /courts of Asunción/);
  assert.match(terms, /Google Play/);
  assert.match(terms, /Bitcoin/);
  assert.match(privacy, /cloudflare-dns\.com/);
  assert.match(privacy, /does not cancel a Google Play subscription/);
});

test("privacy policy lists Android and Linux IP-check hosts and the install id", () => {
  assert.match(privacy, /id="delete-account"/);
  assert.match(privacy, /api\.ipify\.org/);
  assert.match(privacy, /ifconfig\.me/);
  assert.match(privacy, /icanhazip\.com/);
  assert.match(privacy, /random per-install device ID/);
  assert.match(privacy, /does not cancel a Google Play subscription/);
  assert.match(privacy, /about 3 months/);
  assert.match(privacy, /real connection IP/);
  assert.match(privacy, /not written to the account database, the connect log, or backups/);
  assert.match(privacy, /No backup contains a real user IP/);
  assert.match(privacy, /On October 24, 2026 an operator deleted/);
  assert.match(privacy, /14 days on the server/);
  assert.match(privacy, /60 days off site/);
  assert.match(privacy, /10-minute in-memory deduplication entry/);
  assert.match(privacy, /90-second in-memory app notice/);
  assert.match(privacy, /2-minute Redis key/);
  assert.match(privacy, /not written to a log/);
  assert.match(privacy, /Google Play purchase token/);
  assert.match(privacy, /provider transaction id/);
  assert.match(privacy, /publishes those same hashes to NATS/);
  assert.match(privacy, /no persistent stream is configured for those subjects/);
  assert.match(privacy, /stun\.l\.google\.com/);
  assert.match(privacy, /api64\.ipify\.org/);
  assert.match(privacy, /holds the visitor IP in memory for one minute/);
  assert.match(privacy, /internal peer id/);
  assert.match(privacy, /sends it to \/dev\/null/);
  assert.equal(privacy.includes("previous script"), false);
  assert.equal(privacy.includes("status snapshot"), false);
});

test("account page shows deletion steps before sign-in", () => {
  assert.match(account, /id="delete-account"/);
  assert.match(account, /Account, then Delete account/);
  assert.match(account, /contact@veritasvpn\.cloud/);
  assert.match(account, /about 3 months/);
  assert.match(account, /BTCPay invoices/);
  assert.match(account, /play\.google\.com\/store\/account\/subscriptions\?package=cloud\.veritasvpn/);
  assert.equal(accountJs.includes("window.location.replace(`/?signin=1"), false);
  // B2c: account strings live in the language copy files.
  const accountCopyEn = readFileSync(new URL("../website/js/account-copy.en.js", import.meta.url), "utf8");
  assert.match(accountCopyEn, /does not cancel your Google Play subscription/);
});

test("B10 privacy policy describes USDC and USDT payments, MoonPay Commerce, counts, and the waitlist", () => {
  const flat = privacy.replace(/\s+/g, " ");
  for (const text of [
    "USDC or USDT on Solana: processed by MoonPay Commerce",
    "We store the amount, token, network, plan, a random order reference, MoonPay's charge and payment ids, and times",
    "We do not store your wallet address or transaction signature.",
    "MoonPay and the Solana network see the payment. The Solana network is a public blockchain.",
    "<strong>MoonPay Commerce (Tenlab Technologies, Inc.)</strong> — stablecoin checkout",
    "We count visits to short links and tool runs per day, with no IP address or other detail.",
    "If you joined the stablecoin waitlist before USDC and USDT checkout opened, we stored your Account ID and the time you joined",
    "for everyone 30 days after USDC and USDT checkout opened",
  ]) {
    assert.ok(flat.includes(text), `privacy missing: ${text}`);
  }
  // Contact details stay city and contact email only.
  assert.ok(privacy.includes("Asunción, Paraguay"));
  assert.equal(/\+\d[\d\s-]{6,}/.test(flat), false);
});
