package handler

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"

	"github.com/veritasvpn/services/billing-svc/internal/model"
	"github.com/veritasvpn/services/billing-svc/internal/service"
	"go.uber.org/zap"
)

var giftOrderUUIDRe = regexp.MustCompile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

func (h *BillingHandler) handleGifts(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		h.handleGiftList(w, r)
	case http.MethodPost:
		h.handleGiftCreate(w, r)
	default:
		writeBillingError(w, http.StatusMethodNotAllowed, reasonInvalidRequest)
	}
}

func (h *BillingHandler) handleGiftList(w http.ResponseWriter, r *http.Request) {
	uid, ok := h.requireUID(w, r)
	if !ok {
		return
	}
	orders, err := h.service.ListGiftOrders(r.Context(), uid)
	if err != nil {
		h.log.Error("failed to list gift orders", zap.Error(err))
		writeBillingErrorText(w, http.StatusInternalServerError, "gift_list_failed", "We could not load your gift codes. Please try again in a few minutes.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"gifts": orders})
}

func (h *BillingHandler) handleGiftCreate(w http.ResponseWriter, r *http.Request) {
	uid, ok := h.requireUID(w, r)
	if !ok {
		return
	}
	var req struct {
		PlanID        string `json:"plan_id"`
		PaymentMethod string `json:"payment_method"`
		Provider      string `json:"provider"`
		Asset         string `json:"asset"`
		ReturnTarget  string `json:"return_target"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil && err != io.EOF {
		writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
		return
	}
	method := strings.ToLower(strings.TrimSpace(req.PaymentMethod))
	if method == "" {
		method = strings.ToLower(strings.TrimSpace(req.Provider))
	}
	if method == "" {
		method = model.PaymentBTCPay
	}
	if method != model.PaymentBTCPay && method != model.PaymentMoonPay {
		writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
		return
	}
	if req.PlanID == "" {
		req.PlanID = model.PlanMonthly
	}
	if _, ok := model.PlanByID(req.PlanID); !ok {
		writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
		return
	}
	redirectURL, err := h.giftCheckoutSuccessURL(req.ReturnTarget)
	if err != nil {
		writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
		return
	}

	res, err := h.service.CreateGiftCheckout(r.Context(), uid, method, req.Asset, req.PlanID, redirectURL)
	if err != nil {
		h.log.Error("failed to create gift checkout", zap.Error(err))
		switch {
		case errors.Is(err, service.ErrBitcoinNotReady):
			h.metrics.RecordCheckoutError(method, reasonBitcoinSyncing)
			writeBillingError(w, http.StatusServiceUnavailable, reasonBitcoinSyncing)
		case errors.Is(err, service.ErrBitcoinWalletNotConfigured):
			h.metrics.RecordCheckoutError(method, reasonWalletNotReady)
			writeBillingError(w, http.StatusServiceUnavailable, reasonWalletNotReady)
		case errors.Is(err, service.ErrStablecoinOff):
			h.metrics.RecordCheckoutError(method, reasonStablecoinOff)
			writeBillingError(w, http.StatusBadRequest, reasonStablecoinOff)
		case errors.Is(err, service.ErrStablecoinInvalidAsset):
			h.metrics.RecordCheckoutError(method, reasonInvalidRequest)
			writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
		default:
			h.metrics.RecordCheckoutError(method, reasonCheckoutFailed)
			writeBillingErrorText(w, http.StatusBadRequest, "gift_checkout_failed", "We could not start the gift purchase. Please try again in a few minutes.")
		}
		return
	}

	writeJSON(w, http.StatusCreated, res)
}

func (h *BillingHandler) handleGiftSubroute(w http.ResponseWriter, r *http.Request) {
	// Expected path: /api/v1/billing/gifts/{id}/claim
	rest := strings.TrimPrefix(r.URL.Path, "/api/v1/billing/gifts/")
	parts := strings.Split(strings.Trim(rest, "/"), "/")
	if len(parts) != 2 || parts[1] != "claim" {
		writeBillingError(w, http.StatusNotFound, reasonInvalidRequest)
		return
	}
	if r.Method != http.MethodPost {
		writeBillingError(w, http.StatusMethodNotAllowed, reasonInvalidRequest)
		return
	}
	uid, ok := h.requireUID(w, r)
	if !ok {
		return
	}
	orderID := parts[0]
	if !giftOrderUUIDRe.MatchString(orderID) {
		writeBillingErrorText(w, http.StatusBadRequest, "gift_not_found", "We could not find that gift order.")
		return
	}
	res, err := h.service.ClaimGiftOrder(r.Context(), uid, orderID)
	if err != nil {
		switch {
		case errors.Is(err, service.ErrGiftOrderNotFound):
			writeBillingErrorText(w, http.StatusNotFound, "gift_not_found", "We could not find that gift order.")
		case errors.Is(err, service.ErrGiftAlreadyClaimed):
			writeBillingErrorText(w, http.StatusConflict, "gift_already_claimed", "This code was already shown.")
		case errors.Is(err, service.ErrGiftNotPaid):
			writeBillingErrorText(w, http.StatusConflict, "gift_not_paid", "This gift order is still waiting for payment.")
		case errors.Is(err, service.ErrGiftNotClaimable):
			writeBillingErrorText(w, http.StatusConflict, "gift_not_claimable", "This gift order can no longer be claimed.")
		default:
			h.log.Error("failed to claim gift order", zap.Error(err))
			writeBillingErrorText(w, http.StatusInternalServerError, "gift_claim_failed", "We could not reveal that gift code right now. Please try again in a few minutes.")
		}
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *BillingHandler) giftCheckoutSuccessURL(target string) (string, error) {
	baseURL, err := h.checkoutSuccessURL(target)
	if err != nil {
		return "", err
	}
	parsed, err := url.Parse(baseURL)
	if err != nil {
		return "", err
	}
	q := parsed.Query()
	q.Set("gift", "1")
	parsed.RawQuery = q.Encode()
	return parsed.String(), nil
}
