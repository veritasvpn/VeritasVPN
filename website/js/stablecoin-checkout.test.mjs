import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  STABLECOIN_CHECKOUT_PREFIX,
  isAllowedCheckoutUrl,
  isAllowedStablecoinCheckoutUrl,
  isAllowedBitcoinCheckoutUrl,
  isAllowedAnyCheckoutUrl,
  paymentChoicesFromMethods,
  hasStablecoinChoice,
  resolvePaymentChoice,
  subscribeFieldsForChoice,
  paymentReviewCopyKey,
  statusPollDelayMs,
} from "./stablecoin-checkout.js";
import en from "./account-copy.en.js";
import es from "./account-copy.es.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("stablecoin allowlist accepts only the exact https://moonpay.hel.io/charge/ prefix", () => {
  assert.equal(STABLECOIN_CHECKOUT_PREFIX, "https://moonpay.hel.io/charge/");
  assert.equal(isAllowedStablecoinCheckoutUrl("https://moonpay.hel.io/charge/abc123"), true);
  for (const bad of [
    "https://moonpay.hel.io/charge/",
    "http://moonpay.hel.io/charge/abc",
    "https://moonpay.hel.io.evil.example/charge/abc",
    "https://evil.example/?u=https://moonpay.hel.io/charge/abc",
    "https://hel.io/charge/abc",
    "https://app.hel.io/charge/abc",
    "https://moonpay.hel.io/charges/abc",
    "https://MOONPAY.HEL.IO/charge/abc",
    "https://moonpay.hel.io:443/charge/abc",
    " https://moonpay.hel.io/charge/abc",
    "https://moonpay.hel.io/charge/abc def",
    "javascript:alert(1)",
    "https://btcpay-mainnet.veritasvpn.cloud/i/abc",
    "",
    undefined,
    null,
    42,
  ]) {
    assert.equal(isAllowedStablecoinCheckoutUrl(bad), false, String(bad));
  }
});

test("Bitcoin allowlist keeps the two existing BTCPay prefixes and refuses MoonPay", () => {
  assert.equal(isAllowedBitcoinCheckoutUrl("https://btcpay-mainnet.veritasvpn.cloud/i/abc"), true);
  assert.equal(isAllowedBitcoinCheckoutUrl("https://btcpay.veritasvpn.cloud/i/abc"), true);
  assert.equal(isAllowedBitcoinCheckoutUrl("https://moonpay.hel.io/charge/abc"), false);
  assert.equal(isAllowedBitcoinCheckoutUrl("http://btcpay.veritasvpn.cloud/i/abc"), false);
  assert.equal(isAllowedAnyCheckoutUrl("https://moonpay.hel.io/charge/abc"), true);
  assert.equal(isAllowedAnyCheckoutUrl("https://example.com/"), false);
  assert.equal(isAllowedCheckoutUrl("https://x/", []), false);
});

test("billing.js opens checkout only after the allowlist and uses a new tab, no frame", () => {
  const src = read("./billing.js");
  assert.match(src, /isAllowedStablecoinCheckoutUrl\(checkoutUrl\)/);
  assert.match(src, /isAllowedBitcoinCheckoutUrl\(checkoutUrl\)/);
  assert.match(src, /link\.target = '_blank'/);
  assert.match(src, /link\.rel = 'noopener noreferrer'/);
  assert.doesNotMatch(src, /iframe|hel\.io.*script/i);
  const account = read("../account/js/account-app-v4.js");
  assert.doesNotMatch(account, /<iframe/i);
  const headers = read("../_headers");
  assert.doesNotMatch(headers, /hel\.io|moonpay/i);
});

test("payment choices follow /methods for each state", () => {
  // Switch off: stablecoins off.
  assert.deepEqual(paymentChoicesFromMethods({ bitcoin: "ready", usdc: "off", usdt: "off" }), ["bitcoin"]);
  // Both stablecoins ready.
  assert.deepEqual(paymentChoicesFromMethods({ bitcoin: "ready", usdc: "ready", usdt: "ready" }), ["bitcoin", "usdc", "usdt"]);
  // Only one stablecoin ready.
  assert.deepEqual(paymentChoicesFromMethods({ bitcoin: "ready", usdc: "ready", usdt: "off" }), ["bitcoin", "usdc"]);
  assert.deepEqual(paymentChoicesFromMethods({ bitcoin: "ready", usdc: "off", usdt: "ready" }), ["bitcoin", "usdt"]);
  // Bitcoin syncing is still offered (checkout answers with its own sentence).
  assert.deepEqual(paymentChoicesFromMethods({ bitcoin: "syncing", usdc: "ready", usdt: "ready" }), ["bitcoin", "usdc", "usdt"]);
  // Bitcoin off.
  assert.deepEqual(paymentChoicesFromMethods({ bitcoin: "off", usdc: "ready", usdt: "ready" }), ["usdc", "usdt"]);
  // Unknown values are not "ready".
  assert.deepEqual(paymentChoicesFromMethods({ bitcoin: "ready", usdc: "READY", usdt: true }), ["bitcoin"]);
  // /methods unavailable: Bitcoin only, as before.
  assert.deepEqual(paymentChoicesFromMethods(null), ["bitcoin"]);
  assert.deepEqual(paymentChoicesFromMethods(undefined), ["bitcoin"]);
  assert.deepEqual(paymentChoicesFromMethods("bad"), ["bitcoin"]);

  assert.equal(hasStablecoinChoice(["bitcoin"]), false);
  assert.equal(hasStablecoinChoice(["bitcoin", "usdt"]), true);
  assert.equal(resolvePaymentChoice("usdc", ["bitcoin"]), "bitcoin");
  assert.equal(resolvePaymentChoice("usdt", ["bitcoin", "usdt"]), "usdt");
  assert.equal(resolvePaymentChoice("usdc", ["usdt"]), "usdt");

  assert.deepEqual(subscribeFieldsForChoice("bitcoin"), { payment_method: "btcpay" });
  assert.deepEqual(subscribeFieldsForChoice("usdc"), { payment_method: "moonpay", asset: "usdc" });
  assert.deepEqual(subscribeFieldsForChoice("usdt"), { payment_method: "moonpay", asset: "usdt" });
});

test("account page renders the choice only when a stablecoin is offered", () => {
  const account = read("../account/js/account-app-v4.js");
  assert.match(account, /if \(!hasStablecoinChoice\(choices\)\) return '';/);
  assert.match(account, /pay_choice_stablecoin_note/);
  assert.match(account, /fetchBillingMethods\(\)/);
});

test("overpayment and review sentences match plan B7 in EN and ES", () => {
  assert.equal(en.review_overpaid, "We received more than the price. Your Premium time was added once. Overpayments are not refunded automatically. If you have a question, contact us at contact@veritasvpn.cloud.");
  assert.equal(es.review_overpaid, "Recibimos más del precio. Tu tiempo Premium se añadió una sola vez. Los pagos en exceso no se reembolsan automáticamente. Si tienes alguna pregunta, escríbenos a contact@veritasvpn.cloud.");
  assert.equal(en.review_unmatched, "We received a payment we could not match to your order. Please contact us at contact@veritasvpn.cloud.");
  assert.equal(es.review_unmatched, "Recibimos un pago que no pudimos asociar a tu pedido. Escríbenos a contact@veritasvpn.cloud.");
  assert.equal(en.pay_choice_stablecoin_note, "Pay from a Solana wallet. No email needed.");
  assert.equal(es.pay_choice_stablecoin_note, "Paga desde una billetera de Solana. No necesitas correo electrónico.");

  assert.equal(paymentReviewCopyKey("overpaid"), "review_overpaid");
  assert.equal(paymentReviewCopyKey("unmatched"), "review_unmatched");
  for (const none of ["none", "", undefined, null, "OVERPAID", "__proto__", "constructor", 1]) {
    assert.equal(paymentReviewCopyKey(none), "", String(none));
  }
  const account = read("../account/js/account-app-v4.js");
  assert.match(account, /paymentReviewCopyKey\(status\?\.last_payment_review\)/);
  assert.doesNotMatch(account, /last_payment_review\s*\}/);
});

test("status polling uses poll_after_seconds within 3 to 30 seconds", () => {
  assert.equal(statusPollDelayMs(15), 15000);
  assert.equal(statusPollDelayMs(3), 3000);
  assert.equal(statusPollDelayMs(1), 3000);
  assert.equal(statusPollDelayMs(120), 30000);
  assert.equal(statusPollDelayMs(undefined), 10000);
  assert.equal(statusPollDelayMs(0), 10000);
  const account = read("../account/js/account-app-v4.js");
  assert.match(account, /statusPollDelayMs\(billingStatus\?\.poll_after_seconds\)/);
});
