import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  BILLING_GENERIC_ERROR,
  BILLING_REASONS,
  BillingError,
  billingErrorSentence,
  billingReasonSentence,
  isBillingSessionExpired,
  paymentStateSentence,
} from "./billing-copy.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("every billing reason maps to a plain sentence", () => {
  assert.equal(BILLING_REASONS.length, 12);
  for (const reason of BILLING_REASONS) {
    const sentence = billingReasonSentence(reason);
    assert.match(sentence, /\.$/, reason);
    assert.doesNotMatch(sentence, /\b\d{3}\b|btcpay|failed to|error:/i, reason);
  }
});

test("unknown, missing or odd reasons get the generic sentence", () => {
  for (const reason of [undefined, null, "", "weird_key", "__proto__", "constructor", 42]) {
    assert.equal(billingReasonSentence(reason), BILLING_GENERIC_ERROR);
  }
  assert.equal(BILLING_GENERIC_ERROR, "Something went wrong. Please try again in a few minutes.");
});

test("BillingError carries the mapped sentence, never server text", () => {
  const err = new BillingError("bitcoin_syncing");
  assert.equal(err.message, billingReasonSentence("bitcoin_syncing"));
  assert.equal(billingErrorSentence(err), err.message);
  const net = new BillingError("", "We could not start the Bitcoin checkout. Please try again in a few minutes.");
  assert.equal(net.message, "We could not start the Bitcoin checkout. Please try again in a few minutes.");
  assert.equal(isBillingSessionExpired(new BillingError("session_expired")), true);
  assert.equal(isBillingSessionExpired(new Error("session expired")), false);
  assert.equal(billingErrorSentence(new Error("Request failed (500)")), BILLING_GENERIC_ERROR);
});

test("payment states get the page's own sentence", () => {
  assert.equal(paymentStateSentence("awaiting_payment"), "Waiting for your Bitcoin payment.");
  assert.match(paymentStateSentence("awaiting_confirmation"), /^Payment received\./);
  assert.equal(paymentStateSentence("checking"), "Checking your Bitcoin payment confirmation…");
  assert.equal(paymentStateSentence(undefined), "Checking your Bitcoin payment confirmation…");
});

test("billing UI never renders server error text, status codes or alert()", () => {
  const billing = read("./billing.js");
  // The account page's auth/device helper (authApiFetch) is not billing and keeps its own handling.
  const account = read("../account/js/account-app-v4.js").replace(/^async function authApiFetch\([\s\S]*?\n}\n/m, "");
  assert.doesNotMatch(account, /authApiFetch\(url/);
  for (const [name, src] of [["billing.js", billing], ["account-app-v4.js", account]]) {
    assert.doesNotMatch(src, /data\.error/, `${name} renders data.error`);
    assert.doesNotMatch(src, /Request failed \(/, `${name} shows a status code`);
    assert.doesNotMatch(src, /payment_message/, `${name} shows the server payment_message`);
    assert.doesNotMatch(src, /(^|[^\w.])alert\(/m, `${name} uses alert()`);
  }
  assert.doesNotMatch(billing, /err\.message/);
  // Account page: checkout, cancel and status failures use the mapped sentence.
  assert.match(account, /accountBillingErrorText\(err, action === 'cancel'/);
  assert.match(account, /purchaseHistoryError = accountBillingErrorText\(err/);
});

test("stablecoin_off says checkout is temporarily unavailable, not that it is not open yet", () => {
  const en = "USDC and USDT checkout is temporarily unavailable. Please try again later or contact contact@veritasvpn.cloud.";
  const es = "El pago con USDC y USDT no está disponible temporalmente. Inténtalo de nuevo más tarde o escríbenos a contact@veritasvpn.cloud.";
  assert.equal(billingReasonSentence("stablecoin_off"), en);
  assert.ok(read("./account-copy.en.js").includes("billing_stablecoin_off: '" + en + "',"));
  assert.ok(read("./account-copy.es.js").includes("billing_stablecoin_off: '" + es + "',"));
  for (const src of [read("./billing-copy.js"), read("./account-copy.en.js"), read("./account-copy.es.js")]) {
    assert.doesNotMatch(src, /checkout is not open yet|aún no está abierto/);
  }
});
