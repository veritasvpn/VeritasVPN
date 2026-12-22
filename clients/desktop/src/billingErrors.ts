import { ApiError, GENERIC_ERROR_MESSAGE, SERVER_TIMEOUT_MESSAGE, SERVER_UNREACHABLE_MESSAGE, isServerUnavailableStatus, looksLikeEdgeResponse, toUserMessage } from "./errorMapper";
import { bt, getBillingLang } from "./billingCopy";

const NO_INTERNET = "No internet connection. Check your network and try again.";

// Plain-language billing errors (plan B2). billing-svc answers errors with
// { error, reason }. Billing screens show the fixed sentence for the reason
// key and never the server text, so safeErrorText is not used for billing.

export type BillingAction = "status" | "checkout" | "cancel";

export const BILLING_GENERIC_ERROR = "Something went wrong. Please try again in a few minutes.";

const REASON_SENTENCES: Record<string, string> = {
  bitcoin_syncing: "Bitcoin payments are paused for a few minutes while the Bitcoin network syncs. Please try again shortly.",
  wallet_not_ready: "Bitcoin payments are not available right now. Please try again in a few minutes.",
  stablecoin_off: "USDC and USDT checkout is temporarily unavailable. Please try again later or contact contact@veritasvpn.cloud.",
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
  if (!Object.prototype.hasOwnProperty.call(REASON_SENTENCES, reason)) return null;
  return bt(reason as Parameters<typeof bt>[0]);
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
    if (error.httpCode === 401) return bt("session_expired");
    const mapped = billingReasonSentence(error.reason);
    if (mapped) return mapped;
    if (isServerUnavailableStatus(error.httpCode)) return SERVER_UNREACHABLE_MESSAGE;
    return bt(`${action}_fallback` as Parameters<typeof bt>[0]);
  }
  const message = toUserMessage(error);
  // toUserMessage never returns raw text; keep only its own fixed sentences,
  // translated for the billing language.
  if (getBillingLang() === "es") {
    if (message === SERVER_UNREACHABLE_MESSAGE) return bt("unreachable");
    if (message === SERVER_TIMEOUT_MESSAGE) return bt("timeout");
    if (message === NO_INTERNET) return bt("offline");
    if (message === GENERIC_ERROR_MESSAGE) return bt("generic");
  }
  return message || bt("generic");
}

// Payment states from /status. The server also sends payment_message (English
// text); the app shows its own sentence for the payment_state key instead.
export function paymentStateSentence(state: string | undefined): string {
  switch (state) {
    case "awaiting_payment":
      return bt("payment_state_awaiting_payment");
    case "awaiting_confirmation":
      return bt("payment_state_awaiting_confirmation");
    default:
      return bt("payment_state_checking");
  }
}
