package handler

import (
	"net/http"
	"time"
)

// Billing error reasons (plan B2). Every billing error body is
// {"error": "<plain English sentence>", "reason": "<key>"}. Clients map the
// reason to their own sentence and never show server text.
const (
	reasonBitcoinSyncing    = "bitcoin_syncing"
	reasonWalletNotReady    = "wallet_not_ready"
	reasonStablecoinOff     = "stablecoin_off"
	reasonPlayAutoRenewing  = "play_auto_renewing"
	reasonPlayOnHold        = "play_on_hold"
	reasonRenewTooFar       = "renew_too_far"
	reasonPaymentConfirming = "payment_confirming"
	reasonInvalidRequest    = "invalid_request"
	reasonSessionExpired    = "session_expired"
	reasonCheckoutFailed    = "checkout_failed"
	reasonStatusFailed      = "status_failed"
	reasonCancelFailed      = "cancel_failed"
)

// billingErrorSentences holds the plain sentence for every reason.
var billingErrorSentences = map[string]string{
	reasonBitcoinSyncing:    "Bitcoin payments are paused for a few minutes while the Bitcoin network syncs. Please try again shortly.",
	reasonWalletNotReady:    "Bitcoin payments are not available right now. Please try again in a few minutes.",
	reasonStablecoinOff:     "USDC and USDT checkout is temporarily unavailable. Please try again later or contact contact@veritasvpn.cloud.",
	reasonPlayAutoRenewing:  "Your Google Play subscription renews automatically. Cancel it in Google Play before paying another way.",
	reasonPlayOnHold:        "Your Google Play subscription is on hold. Fix the payment in Google Play first.",
	reasonRenewTooFar:       "You already have as much Premium time as you can hold ahead. You can add more closer to your end date.",
	reasonPaymentConfirming: "Your last payment is still being confirmed. Please wait for it to finish.",
	reasonInvalidRequest:    "That request could not be processed. Please refresh the page and try again.",
	reasonSessionExpired:    "Your session has ended. Please sign in again.",
	reasonCheckoutFailed:    "We could not start the Bitcoin checkout. Please try again in a few minutes.",
	reasonStatusFailed:      "We could not load your subscription. Please try again in a few minutes.",
	reasonCancelFailed:      "We could not cancel your subscription. Please try again in a few minutes.",
}

// writeBillingError writes a plain sentence plus its reason key.
func writeBillingError(w http.ResponseWriter, status int, reason string) {
	sentence, ok := billingErrorSentences[reason]
	if !ok {
		reason = reasonInvalidRequest
		sentence = billingErrorSentences[reason]
	}
	writeJSON(w, status, map[string]string{"error": sentence, "reason": reason})
}

// writeBillingErrorText is for errors whose plain sentence is specific to one
// endpoint (for example the waitlist) but still carries a reason key.
func writeBillingErrorText(w http.ResponseWriter, status int, reason, sentence string) {
	writeJSON(w, status, map[string]string{"error": sentence, "reason": reason})
}

// writeRenewTooFarError returns the renew_too_far error with extend_available_from
// (current end - RENEWAL_MAX_AHEAD_DAYS) so clients can show the exact date.
func writeRenewTooFarError(w http.ResponseWriter, availableFrom time.Time) {
	body := map[string]interface{}{
		"error":  billingErrorSentences[reasonRenewTooFar],
		"reason": reasonRenewTooFar,
	}
	if !availableFrom.IsZero() {
		body["extend_available_from"] = availableFrom.UTC().Format(time.RFC3339)
	}
	writeJSON(w, http.StatusConflict, body)
}

// stablecoinCheckoutFailedSentence is the plain sentence for a MoonPay
// checkout failure (reason checkout_failed).
const stablecoinCheckoutFailedSentence = "We could not start the USDC or USDT checkout. Please try again in a few minutes."
