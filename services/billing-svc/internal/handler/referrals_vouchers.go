package handler

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/veritasvpn/services/billing-svc/internal/service"
)

func (h *BillingHandler) handleReferral(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeBillingError(w, http.StatusMethodNotAllowed, reasonInvalidRequest)
		return
	}
	uid, ok := h.requireUID(w, r)
	if !ok {
		return
	}
	info, err := h.service.ReferralSummary(r.Context(), uid)
	if err != nil {
		writeBillingErrorText(w, http.StatusInternalServerError, "referral_unavailable", "We could not load your referral code. Please try again in a few minutes.")
		return
	}
	writeJSON(w, http.StatusOK, info)
}

func (h *BillingHandler) handleReferralApply(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeBillingError(w, http.StatusMethodNotAllowed, reasonInvalidRequest)
		return
	}
	uid, ok := h.requireUID(w, r)
	if !ok {
		return
	}
	var req struct {
		Code string `json:"code"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&req); err != nil {
		writeBillingErrorText(w, http.StatusBadRequest, "referral_invalid", "Enter a referral code.")
		return
	}
	if err := h.service.ClaimReferral(r.Context(), uid, req.Code); err != nil {
		h.writeReferralError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "pending"})
}

func (h *BillingHandler) writeReferralError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, service.ErrReferralRateLimited):
		writeBillingErrorText(w, http.StatusTooManyRequests, "referral_rate_limited", "Too many attempts. Please wait a few minutes and try again.")
	case errors.Is(err, service.ErrReferralSelf):
		writeBillingErrorText(w, http.StatusBadRequest, "referral_self", "You cannot use your own referral code.")
	case errors.Is(err, service.ErrReferralAlreadySet):
		writeBillingErrorText(w, http.StatusConflict, "referral_already_set", "This account already has a referral code saved.")
	case errors.Is(err, service.ErrReferralAlreadyPaid):
		writeBillingErrorText(w, http.StatusConflict, "referral_already_paid", "A referral code can only be added before the first paid purchase.")
	case errors.Is(err, service.ErrReferralAccountOld):
		writeBillingErrorText(w, http.StatusConflict, "referral_account_old", "This account was created before that referral code, so it cannot be used.")
	case errors.Is(err, service.ErrReferralCodeInvalid):
		writeBillingErrorText(w, http.StatusBadRequest, "referral_invalid", "That referral code is not valid.")
	default:
		writeBillingErrorText(w, http.StatusInternalServerError, "referral_unavailable", "We could not save that referral code. Please try again in a few minutes.")
	}
}

func (h *BillingHandler) handleVoucherRedeem(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeBillingError(w, http.StatusMethodNotAllowed, reasonInvalidRequest)
		return
	}
	uid, ok := h.requireUID(w, r)
	if !ok {
		return
	}
	var req struct {
		Code string `json:"code"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&req); err != nil {
		writeBillingErrorText(w, http.StatusBadRequest, "voucher_invalid", "Enter a voucher code.")
		return
	}
	res, err := h.service.RedeemVoucher(r.Context(), uid, req.Code)
	if err != nil {
		switch {
		case errors.Is(err, service.ErrVoucherRateLimited):
			writeBillingErrorText(w, http.StatusTooManyRequests, "voucher_rate_limited", "Too many attempts. Please wait a few minutes and try again.")
		case errors.Is(err, service.ErrVoucherCapReached):
			writeBillingErrorText(w, http.StatusConflict, "voucher_cap", "You already have as much Premium time as you can hold ahead. Try this code closer to your end date.")
		case errors.Is(err, service.ErrVoucherInvalid):
			writeBillingErrorText(w, http.StatusBadRequest, "voucher_invalid", "That code is not valid, has expired, or has already been used.")
		default:
			writeBillingErrorText(w, http.StatusInternalServerError, "voucher_unavailable", "We could not redeem that code. Please try again in a few minutes.")
		}
		return
	}
	writeJSON(w, http.StatusOK, res)
}
