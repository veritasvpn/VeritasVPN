// Plain-language billing errors (plan B2).
//
// billing-svc answers errors with { error, reason }. Screens show the sentence
// for the reason key and never the server text, err.message or a status code.

export const BILLING_GENERIC_ERROR = 'Something went wrong. Please try again in a few minutes.';
export const BILLING_SESSION_EXPIRED = 'Your session expired. Please sign in again.';

const REASON_SENTENCES = Object.freeze({
  bitcoin_syncing: 'Bitcoin payments are paused for a few minutes while the Bitcoin network syncs. Please try again shortly.',
  wallet_not_ready: 'Bitcoin payments are not available right now. Please try again in a few minutes.',
  stablecoin_off: 'USDC and USDT checkout is temporarily unavailable. Please try again later or contact contact@veritasvpn.cloud.',
  play_auto_renewing: 'Your Google Play subscription renews automatically. Cancel it in Google Play before paying another way.',
  play_on_hold: 'Your Google Play subscription is on hold. Fix the payment in Google Play first.',
  renew_too_far: 'You already have as much Premium time as you can hold ahead. You can add more closer to your end date.',
  payment_confirming: 'Your last payment is still being confirmed. Please wait for it to finish.',
  invalid_request: 'That request could not be processed. Please refresh the page and try again.',
  session_expired: BILLING_SESSION_EXPIRED,
  checkout_failed: 'We could not start the Bitcoin checkout. Please try again in a few minutes.',
  status_failed: 'We could not load your subscription. Please try again in a few minutes.',
  cancel_failed: 'We could not cancel your subscription. Please try again in a few minutes.',
});

export const BILLING_REASONS = Object.freeze(Object.keys(REASON_SENTENCES));

/** Sentence for a billing reason key; unknown or missing keys get the generic sentence. */
export function billingReasonSentence(reason, fallback = BILLING_GENERIC_ERROR) {
  if (typeof reason === 'string' && Object.prototype.hasOwnProperty.call(REASON_SENTENCES, reason)) {
    return REASON_SENTENCES[reason];
  }
  return fallback;
}

/**
 * Error thrown by billing calls. `message` is always a plain sentence chosen
 * on this side; the server's own text is not kept.
 */
export class BillingError extends Error {
  constructor(reason, fallback) {
    super(billingReasonSentence(reason, fallback));
    this.name = 'BillingError';
    this.reason = typeof reason === 'string' ? reason : '';
    this.sessionExpired = reason === 'session_expired';
  }
}

export function isBillingSessionExpired(err) {
  return Boolean(err && err.sessionExpired === true);
}

/** Sentence to show for any failure of a billing call. */
export function billingErrorSentence(err, fallback = BILLING_GENERIC_ERROR) {
  if (err instanceof BillingError) return err.message;
  return fallback;
}

// Payment states from /status. The server also sends payment_message (English
// text); screens use their own sentence for the payment_state key instead.
const PAYMENT_STATE_SENTENCES = Object.freeze({
  awaiting_payment: 'Waiting for your Bitcoin payment.',
  awaiting_confirmation: 'Payment received. Premium activates after the required Bitcoin confirmation.',
  checking: 'Checking your Bitcoin payment confirmation…',
});

export function paymentStateSentence(state) {
  if (typeof state === 'string' && Object.prototype.hasOwnProperty.call(PAYMENT_STATE_SENTENCES, state)) {
    return PAYMENT_STATE_SENTENCES[state];
  }
  return 'Checking your Bitcoin payment confirmation…';
}
