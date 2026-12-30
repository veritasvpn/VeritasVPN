import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import en from "./account-copy.en.js";
import es from "./account-copy.es.js";

const GIFT_KEYS = [
  "gift_title", "gift_sub", "gift_buy_monthly", "gift_buy_annual",
  "gift_starting", "gift_checkout_opened", "gift_reveal", "gift_revealing",
  "gift_copy", "gift_copied", "gift_save_note", "gift_list_title",
  "gift_list_empty", "gift_refresh", "gift_status_pending", "gift_status_paid",
  "gift_status_issued", "gift_status_redeemed", "gift_status_expired",
  "gift_status_refunded", "gift_plan_monthly", "gift_plan_annual",
  "gift_refund_note", "gift_already_claimed", "gift_not_paid",
  "gift_not_claimable", "gift_not_found", "gift_checkout_failed",
  "gift_claim_failed", "gift_list_failed", "gift_copy_failed",
];

test("gift code copy keys exist in both EN and ES with distinct translations", () => {
  for (const key of GIFT_KEYS) {
    assert.equal(typeof en[key], "string", key);
    assert.equal(typeof es[key], "string", key);
    assert.notEqual(en[key].trim(), "", key);
    assert.notEqual(es[key].trim(), "", key);
    assert.notEqual(es[key], en[key], key + " must be translated in ES");
  }
});

test("billing.js exports gift endpoints and checks checkout URL allowlists", () => {
  const src = readFileSync(new URL("./billing.js", import.meta.url), "utf8");
  assert.match(src, /export async function startGiftCheckout/);
  assert.match(src, /export async function fetchGiftOrders/);
  assert.match(src, /export async function claimGiftOrder/);
  assert.match(src, /\/api\/v1\/billing\/gifts/);
  const fnStart = src.indexOf("export async function startGiftCheckout");
  const fnBody = src.slice(fnStart, src.indexOf("export async function fetchGiftOrders"));
  assert.match(fnBody, /isAllowedStablecoinCheckoutUrl/);
  assert.match(fnBody, /isAllowedBitcoinCheckoutUrl/);
});

test("account-app-v4.js renders gift purchase, reveal/copy, and clears gift state on sign-out", () => {
  const src = readFileSync(new URL("../account/js/account-app-v4.js", import.meta.url), "utf8");
  assert.match(src, /function renderGiftCodes\(\)/);
  assert.match(src, /data-action="gift-checkout"/);
  assert.match(src, /data-action="gift-claim"/);
  assert.match(src, /data-action="gift-copy"/);
  assert.match(src, /revealedGift = null;/);
  assert.doesNotMatch(src, /style=["']/);
});
