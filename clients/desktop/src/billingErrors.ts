import { ApiError, SERVER_UNREACHABLE_MESSAGE, isServerUnavailableStatus, looksLikeEdgeResponse, toUserMessage } from "./errorMapper";

// Plain-language billing errors (plan B2). billing-svc answers errors with
// { error, reason }. Billing screens show the fixed sentence for the reason
// key and never the server text, so safeErrorText is not used for billing.

export type BillingAction = "status" | "checkout" | "cancel";

export const BILLING_GENERIC_ERROR = "Something went wrong. Please try again in a few minutes.";

const REASON_SENTENCES: Record<string, string> = {
  bitcoin_syncing: "Bitcoin payments are paused for a few minutes while the Bitcoin network syncs. Please try again shortly.",
  wallet_not_ready: "Bitcoin payments are not available right now. Please try again in a few minutes.",
  stablecoin_off: "USDC and USDT checkout is not open yet.",
  play_auto_renewing: "Your Google Play subscription renews automatically. Cancel it in Google Play before paying another way.",
  play_on_hold: "Your Google Play subscription is on hold. Fix the payment in Google Play first.",
  renew_too_far: "You already have as much Premium time as you can hold ahead. You can add more closer to your end date.",
  payment_confirming: "Your last payment is still being confirmed. Please wait for it to finish.",
  invalid_request: "That request could not be processed. Please refresh and try again.",
  session_expired: "Your session expired. Please sign in again.",
  checkout_failed: "We could not start the Bitcoin checkout. Please try again in a few minutes.",
  status_failed: "We could not load your subscription. Please try again in a few minutes.",
  cancel_failed: "We could not cancel your subscription. Please try again in a few minutes.",
};

export const BILLING_REASONS = Object.keys(REASON_SENTENCES);

const ACTION_FALLBACK: Record<BillingAction, string> = {
  status: "Could not load your subscription. Please try again in a few minutes.",
  checkout: "We could not start the Bitcoin checkout. Please try again in a few minutes.",
  cancel: "Could not cancel your subscription. Please try again in a few minutes.",
};

/** A failed billing response: HTTP status, parsed JSON body (if any) and raw text. */
export class BillingResponseError extends Error {
  readonly httpCode: number;
  readonly reason: string;
  readonly action: BillingAction;

  constructor(httpCode: number, reason: string, action: BillingAction) {
    super(ACTION_FALLBACK[action]);
    this.name = "BillingResponseError";
    this.httpCode = httpCode;
    this.reason = reason;
    this.action = action;
  }
}

export function billingReasonSentence(reason: unknown): string | null {
  if (typeof reason !== "string") return null;
  return Object.prototype.hasOwnProperty.call(REASON_SENTENCES, reason) ? REASON_SENTENCES[reason] : null;
}

/**
 * Read a billing response. Throws BillingResponseError for non-2xx answers,
 * keeping only the status and the reason key (never the server text).
 */
export async function readBillingJson<T>(response: Response, action: BillingAction): Promise<T> {
  const body = await response.text().catch(() => "");
  let data: unknown = null;
  let parsed = false;
  if (!looksLikeEdgeResponse(body)) {
    try {
      data = JSON.parse(body);
      parsed = true;
    } catch {
      parsed = false;
    }
  }
  if (!response.ok) {
    const reason = parsed && data && typeof data === "object" && typeof (data as { reason?: unknown }).reason === "string"
      ? (data as { reason: string }).reason
      : "";
    throw new BillingResponseError(response.status, reason, action);
  }
  if (!parsed || isServerUnavailableStatus(response.status)) {
    throw new ApiError(SERVER_UNREACHABLE_MESSAGE, response.status);
  }
  return data as T;
}

/** Sentence to show for any failure of a billing call. */
export function billingErrorMessage(error: unknown, action: BillingAction): string {
  if (error instanceof BillingResponseError) {
    if (error.httpCode === 401) return REASON_SENTENCES.session_expired;
    const mapped = billingReasonSentence(error.reason);
    if (mapped) return mapped;
    if (isServerUnavailableStatus(error.httpCode)) return SERVER_UNREACHABLE_MESSAGE;
    return ACTION_FALLBACK[action];
  }
  const message = toUserMessage(error);
  // toUserMessage never returns raw text; keep only its own fixed sentences.
  return message || BILLING_GENERIC_ERROR;
}

// Payment states from /status. The server also sends payment_message (English
// text); the app shows its own sentence for the payment_state key instead.
export function paymentStateSentence(state: string | undefined): string {
  switch (state) {
    case "awaiting_payment":
      return "Waiting for your Bitcoin payment.";
    case "awaiting_confirmation":
      return "Payment received. Premium activates after the required Bitcoin confirmation.";
    default:
      return "Premium activates automatically after Bitcoin confirms.";
  }
}
