// Stablecoin checkout helpers for the Linux app (plan B9).
//
// Which payment options to show from GET /api/v1/billing/methods, which
// checkout URLs may be opened, and the copy key for /status
// last_payment_review. Screens show fixed sentences only, never server text.

/** The only MoonPay Commerce checkout prefix the app may open. */
export const ALLOWED_STABLECOIN_CHECKOUT_PREFIXES = ["https://moonpay.hel.io/charge/"] as const;

export type PaymentChoice = "bitcoin" | "usdc" | "usdt";

export interface PaymentMethods {
  bitcoin?: "ready" | "syncing" | "off" | string;
  usdc?: "ready" | "off" | string;
  usdt?: "ready" | "off" | string;
}

/**
 * True only when the URL starts with exactly the allowed MoonPay prefix and
 * has something after it. Other hosts, http, look-alike hosts, whitespace,
 * backslashes or control characters are refused.
 */
export function isAllowedStablecoinCheckoutUrl(url: unknown): boolean {
  if (typeof url !== "string" || url === "") return false;
  if (/[\s\\\u0000-\u001f\u007f]/.test(url)) return false;
  return ALLOWED_STABLECOIN_CHECKOUT_PREFIXES.some((prefix) => url.startsWith(prefix) && url.length > prefix.length);
}

/**
 * Payment options to offer. Stablecoins only when exactly "ready". Bitcoin
 * stays offered unless the server says "off"; if /methods could not be
 * loaded, only Bitcoin is offered, as before.
 */
export function paymentChoicesFromMethods(methods: PaymentMethods | null | undefined): PaymentChoice[] {
  const choices: PaymentChoice[] = [];
  const m = methods && typeof methods === "object" ? methods : null;
  if (!m || m.bitcoin !== "off") choices.push("bitcoin");
  if (m && m.usdc === "ready") choices.push("usdc");
  if (m && m.usdt === "ready") choices.push("usdt");
  return choices;
}

export function hasStablecoinChoice(choices: readonly PaymentChoice[]): boolean {
  return choices.includes("usdc") || choices.includes("usdt");
}

export function resolvePaymentChoice(choice: PaymentChoice, choices: readonly PaymentChoice[]): PaymentChoice {
  if (choices.includes(choice)) return choice;
  return choices.length ? choices[0] : "bitcoin";
}

export function subscribeFieldsForChoice(choice: PaymentChoice): { payment_method: "btcpay" } | { payment_method: "moonpay"; asset: "usdc" | "usdt" } {
  if (choice === "usdc" || choice === "usdt") return { payment_method: "moonpay", asset: choice };
  return { payment_method: "btcpay" };
}

/** Copy key for last_payment_review, or null when there is nothing to show. */
export function paymentReviewCopyKey(review: unknown): "review_overpaid" | "review_unmatched" | null {
  if (review === "overpaid") return "review_overpaid";
  if (review === "unmatched") return "review_unmatched";
  return null;
}

/** Next poll delay in ms from poll_after_seconds, between 3 and 30 s (default 3 s, as before). */
export function statusPollDelayMs(pollAfterSeconds: unknown): number {
  const n = typeof pollAfterSeconds === "number" && Number.isFinite(pollAfterSeconds) && pollAfterSeconds > 0 ? pollAfterSeconds : 3;
  return Math.min(Math.max(n, 3), 30) * 1000;
}
