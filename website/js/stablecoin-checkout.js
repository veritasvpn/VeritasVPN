// Stablecoin checkout choices for the account page (plan B9).
//
// Pure helpers, no DOM: which payment options to show from
// GET /api/v1/billing/methods, which checkout URLs may be opened, and the
// plain sentences for /status last_payment_review. Screens never show server
// text, codes or raw review keys.

/** The only MoonPay Commerce checkout prefix clients may open. */
export const STABLECOIN_CHECKOUT_PREFIX = 'https://moonpay.hel.io/charge/';

/** Existing Bitcoin (BTCPay) checkout prefixes. */
export const BTCPAY_CHECKOUT_PREFIXES = Object.freeze([
  'https://btcpay-mainnet.veritasvpn.cloud/',
  'https://btcpay.veritasvpn.cloud/',
]);

export const PAYMENT_CHOICES = Object.freeze(['bitcoin', 'usdc', 'usdt']);

/**
 * True only for a string that starts with exactly one of the allowed prefixes.
 * Anything else (other hosts, http, javascript:, look-alike hosts, non-strings)
 * is refused and nothing is opened.
 */
export function isAllowedCheckoutUrl(url, prefixes) {
  if (typeof url !== 'string' || url === '') return false;
  // Control characters, spaces or backslashes can disguise the host.
  if (/[\s\\\u0000-\u001f\u007f]/.test(url)) return false;
  return prefixes.some((prefix) => url.startsWith(prefix) && url.length > prefix.length);
}

export function isAllowedStablecoinCheckoutUrl(url) {
  return isAllowedCheckoutUrl(url, [STABLECOIN_CHECKOUT_PREFIX]);
}

export function isAllowedBitcoinCheckoutUrl(url) {
  return isAllowedCheckoutUrl(url, BTCPAY_CHECKOUT_PREFIXES);
}

export function isAllowedAnyCheckoutUrl(url) {
  return isAllowedBitcoinCheckoutUrl(url) || isAllowedStablecoinCheckoutUrl(url);
}

/**
 * Payment options to offer, from /methods:
 *   { bitcoin: "ready" | "syncing" | "off", usdc: "ready" | "off", usdt: "ready" | "off" }
 * Stablecoins are offered only when exactly "ready". Bitcoin keeps today's
 * behaviour (offered unless the server says "off"), and when /methods could
 * not be loaded only Bitcoin is offered, as before this change.
 */
export function paymentChoicesFromMethods(methods) {
  const choices = [];
  const m = methods && typeof methods === 'object' ? methods : null;
  if (!m || m.bitcoin !== 'off') choices.push('bitcoin');
  if (m && m.usdc === 'ready') choices.push('usdc');
  if (m && m.usdt === 'ready') choices.push('usdt');
  return choices;
}

/** True when at least one stablecoin option is offered. */
export function hasStablecoinChoice(choices) {
  return Array.isArray(choices) && (choices.includes('usdc') || choices.includes('usdt'));
}

/** Keep the chosen option if it is still offered, otherwise fall back to the first one. */
export function resolvePaymentChoice(choice, choices) {
  if (Array.isArray(choices) && choices.includes(choice)) return choice;
  return Array.isArray(choices) && choices.length ? choices[0] : 'bitcoin';
}

/** subscribe body fields for a choice. */
export function subscribeFieldsForChoice(choice) {
  if (choice === 'usdc' || choice === 'usdt') return { payment_method: 'moonpay', asset: choice };
  return { payment_method: 'btcpay' };
}

const REVIEW_KEYS = Object.freeze({
  overpaid: 'review_overpaid',
  unmatched: 'review_unmatched',
});

/**
 * Copy key for /status last_payment_review, or '' when there is nothing to
 * show ("none", missing, or an unknown value).
 */
export function paymentReviewCopyKey(review) {
  if (typeof review === 'string' && Object.prototype.hasOwnProperty.call(REVIEW_KEYS, review)) {
    return REVIEW_KEYS[review];
  }
  return '';
}

/**
 * Next /status poll delay in ms from poll_after_seconds, kept between 3 and
 * 30 seconds (10 seconds when the server sends no hint).
 */
export function statusPollDelayMs(pollAfterSeconds) {
  const seconds = Number(pollAfterSeconds) || 10;
  return Math.min(Math.max(seconds, 3), 30) * 1000;
}
