package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/billing-svc/internal/metrics"
	"github.com/veritasvpn/services/billing-svc/internal/model"
	"github.com/veritasvpn/services/billing-svc/internal/service"
	"github.com/veritasvpn/services/billing-svc/internal/tokenauth"
	"go.uber.org/zap"
)

type BillingHandler struct {
	log        *logging.Logger
	service    *service.BillingService
	tokenAuth  *tokenauth.Verifier
	corsAllow  map[string]struct{}
	successURL string
	enableMock bool
	metrics    *metrics.Metrics
}

func NewBillingHandler(log *logging.Logger, svc *service.BillingService, verifier *tokenauth.Verifier, corsOrigins []string, successURL string, enableMock bool) *BillingHandler {
	allow := make(map[string]struct{}, len(corsOrigins))
	for _, o := range corsOrigins {
		allow[o] = struct{}{}
	}
	if successURL == "" {
		successURL = "https://veritasvpn.cloud/account/#/subscription"
	}
	return &BillingHandler{log: log, service: svc, tokenAuth: verifier, corsAllow: allow, successURL: successURL, enableMock: enableMock, metrics: metrics.New()}
}

// SetMetrics attaches shared Prometheus collectors to the HTTP handler.
func (h *BillingHandler) SetMetrics(m *metrics.Metrics) {
	if m != nil {
		h.metrics = m
	}
}

func (h *BillingHandler) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("/healthz", h.handleHealth)
	if h.metrics != nil {
		mux.Handle("/metrics", h.metrics.Handler())
	}
	mux.HandleFunc("/readyz", h.handleReady)
	mux.HandleFunc("/api/v1/billing/readyz", h.handleReady)
	mux.HandleFunc("/api/v1/billing/plans", h.withCORS(h.handlePlans))
	mux.HandleFunc("/api/v1/billing/subscribe", h.withCORS(h.handleSubscribe))
	mux.HandleFunc("/api/v1/billing/cancel", h.withCORS(h.handleCancel))
	mux.HandleFunc("/api/v1/billing/status", h.withCORS(h.handleStatus))
	mux.HandleFunc("/api/v1/billing/referral", h.withCORS(h.handleReferral))
	mux.HandleFunc("/api/v1/billing/referral/apply", h.withCORS(h.handleReferralApply))
	mux.HandleFunc("/api/v1/billing/vouchers/redeem", h.withCORS(h.handleVoucherRedeem))
	mux.HandleFunc("/api/v1/billing/gifts", h.withCORS(h.handleGifts))
	mux.HandleFunc("/api/v1/billing/gifts/", h.withCORS(h.handleGiftSubroute))
	mux.HandleFunc("/api/v1/billing/waitlist", h.withCORS(h.handleWaitlist))
	mux.HandleFunc("/api/v1/billing/webhook/btcpay", h.handleBTCPayWebhook)
	mux.HandleFunc("/api/v1/billing/methods", h.withCORS(h.handleMethods))
	mux.HandleFunc("/api/v1/billing/webhook/moonpay", h.handleMoonPayWebhook)
	mux.HandleFunc("/api/v1/billing/google-play/verify", h.withCORS(h.handleGooglePlayVerify))
	mux.HandleFunc("/api/v1/billing/webhook/google-play", h.handleGooglePlayNotification)
	if h.enableMock {
		mux.HandleFunc("/api/v1/billing/mock-checkout", h.handleMockCheckout)
		mux.HandleFunc("/api/v1/billing/mock-settle", h.handleMockSettle)
	}
}

func (h *BillingHandler) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *BillingHandler) handleReady(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeBillingError(w, http.StatusMethodNotAllowed, reasonInvalidRequest)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := h.service.Ready(ctx); err != nil {
		if errors.Is(err, service.ErrBitcoinNotReady) || errors.Is(err, service.ErrBitcoinWalletNotConfigured) {
			if errors.Is(err, service.ErrBitcoinWalletNotConfigured) {
				writeBillingError(w, http.StatusServiceUnavailable, reasonWalletNotReady)
				return
			}
			writeBillingError(w, http.StatusServiceUnavailable, reasonBitcoinSyncing)
			return
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ready"})
}

func (h *BillingHandler) withCORS(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" {
			if _, ok := h.corsAllow[origin]; ok {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Set("Vary", "Origin")
				w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
			}
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next(w, r)
	}
}

func (h *BillingHandler) requireUID(w http.ResponseWriter, r *http.Request) (string, bool) {
	auth := r.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "Bearer ") {
		writeBillingError(w, http.StatusUnauthorized, reasonSessionExpired)
		return "", false
	}
	token := strings.TrimSpace(strings.TrimPrefix(auth, "Bearer "))
	uid, _, err := h.tokenAuth.Verify(r.Context(), token)
	if err != nil {
		h.log.Warn("token auth failed", zap.Error(err))
		writeBillingError(w, http.StatusUnauthorized, reasonSessionExpired)
		return "", false
	}
	return uid, true
}

func (h *BillingHandler) handlePlans(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeBillingError(w, http.StatusMethodNotAllowed, reasonInvalidRequest)
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"plans": model.Plans()})
}

func (h *BillingHandler) handleSubscribe(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeBillingError(w, http.StatusMethodNotAllowed, reasonInvalidRequest)
		return
	}

	uid, ok := h.requireUID(w, r)
	if !ok {
		return
	}

	var req struct {
		Tier          string `json:"tier"`
		PaymentMethod string `json:"payment_method"`
		PlanID        string `json:"plan_id"`
		ReturnTarget  string `json:"return_target"`
		Asset         string `json:"asset"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil && err != io.EOF {
		writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
		return
	}
	if req.Tier == "" {
		req.Tier = "premium"
	}
	if req.Tier != "premium" {
		writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
		return
	}
	if req.PaymentMethod == "" {
		req.PaymentMethod = "btcpay"
	}
	if req.PaymentMethod == "moonpay" {
		h.handleStablecoinSubscribe(w, r, uid, req.Asset, req.PlanID, req.ReturnTarget)
		return
	}
	if req.PaymentMethod != "btcpay" {
		// Stablecoin checkout stays off until launch.
		switch req.PaymentMethod {
		case "moonpay", "stablecoin", "usdc", "usdt":
			h.metrics.RecordCheckoutError("moonpay", reasonStablecoinOff)
			writeBillingError(w, http.StatusBadRequest, reasonStablecoinOff)
		default:
			h.metrics.RecordCheckoutError("unknown", reasonInvalidRequest)
			writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
		}
		return
	}

	redirectURL, err := h.checkoutSuccessURL(req.ReturnTarget)
	if err != nil {
		writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
		return
	}

	checkoutURL, err := h.service.CreatePremiumCheckout(r.Context(), uid, req.PaymentMethod, req.PlanID, redirectURL)
	if err != nil {
		h.log.Error("failed to create checkout", zap.Error(err))
		var tooFar *service.RenewTooFarAheadError
		switch {
		case errors.Is(err, service.ErrBitcoinNotReady):
			h.metrics.RecordCheckoutError(req.PaymentMethod, reasonBitcoinSyncing)
			writeBillingError(w, http.StatusServiceUnavailable, reasonBitcoinSyncing)
		case errors.Is(err, service.ErrBitcoinWalletNotConfigured):
			h.metrics.RecordCheckoutError(req.PaymentMethod, reasonWalletNotReady)
			writeBillingError(w, http.StatusServiceUnavailable, reasonWalletNotReady)
		case errors.Is(err, service.ErrPlayAutoRenewing):
			h.metrics.RecordCheckoutError(req.PaymentMethod, reasonPlayAutoRenewing)
			writeBillingError(w, http.StatusConflict, reasonPlayAutoRenewing)
		case errors.Is(err, service.ErrPlayOnHold):
			h.metrics.RecordCheckoutError(req.PaymentMethod, reasonPlayOnHold)
			writeBillingError(w, http.StatusConflict, reasonPlayOnHold)
		case errors.As(err, &tooFar):
			h.metrics.RecordCheckoutError(req.PaymentMethod, reasonRenewTooFar)
			writeRenewTooFarError(w, tooFar.AvailableFrom)
		case errors.Is(err, service.ErrRenewTooFarAhead):
			h.metrics.RecordCheckoutError(req.PaymentMethod, reasonRenewTooFar)
			writeBillingError(w, http.StatusConflict, reasonRenewTooFar)
		case errors.Is(err, service.ErrPaymentAwaitingConfirmation):
			h.metrics.RecordCheckoutError(req.PaymentMethod, reasonPaymentConfirming)
			writeBillingError(w, http.StatusConflict, reasonPaymentConfirming)
		default:
			h.metrics.RecordCheckoutError(req.PaymentMethod, reasonCheckoutFailed)
			writeBillingError(w, http.StatusBadRequest, reasonCheckoutFailed)
		}
		return
	}

	writeJSON(w, http.StatusCreated, map[string]string{
		"checkout_url": checkoutURL,
	})
}

// checkoutSuccessURL maps a client-declared return target to a URL based on
// the server's configured success URL. It deliberately never accepts a URL
// from the client, so BTCPay cannot become an open redirect primitive.
func (h *BillingHandler) checkoutSuccessURL(target string) (string, error) {
	target = strings.ToLower(strings.TrimSpace(target))
	if target == "" {
		target = "web"
	}
	switch target {
	case "web", "android", "desktop":
	default:
		return "", fmt.Errorf("invalid checkout return target")
	}

	parsed, err := url.Parse(h.successURL)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
		return "", fmt.Errorf("checkout success URL is not configured safely")
	}
	if target == "android" {
		// This is a verified Android App Link, not a client-provided URL.  BTCPay
		// follows it after payment and Android brings the already-installed app to
		// the foreground before the browser can display a web dashboard.
		return "https://veritasvpn.cloud/billing/app-return", nil
	}
	query := parsed.Query()
	query.Set("return_target", target)
	parsed.RawQuery = query.Encode()
	return parsed.String(), nil
}

func (h *BillingHandler) handleCancel(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeBillingError(w, http.StatusMethodNotAllowed, reasonInvalidRequest)
		return
	}
	uid, ok := h.requireUID(w, r)
	if !ok {
		return
	}
	if err := h.service.CancelSubscription(r.Context(), uid); err != nil {
		h.log.Error("cancel subscription failed", zap.Error(err))
		writeBillingError(w, http.StatusBadRequest, reasonCancelFailed)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"success": true})
}

func (h *BillingHandler) handleStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeBillingError(w, http.StatusMethodNotAllowed, reasonInvalidRequest)
		return
	}
	uid, ok := h.requireUID(w, r)
	if !ok {
		return
	}
	status, err := h.service.GetStatus(r.Context(), uid)
	if err != nil {
		h.log.Error("failed to get status", zap.Error(err))
		writeBillingError(w, http.StatusInternalServerError, reasonStatusFailed)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (h *BillingHandler) handleBTCPayWebhook(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeBillingError(w, http.StatusMethodNotAllowed, reasonInvalidRequest)
		return
	}
	payload, err := io.ReadAll(r.Body)
	if err != nil {
		writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
		return
	}
	signature := r.Header.Get("BTCPay-Sig")
	if err := h.service.ProcessBTCPayWebhook(r.Context(), payload, signature); err != nil {
		h.log.Error("btcpay webhook failed", zap.Error(err))
		writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *BillingHandler) handleGooglePlayVerify(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeBillingError(w, http.StatusMethodNotAllowed, reasonInvalidRequest)
		return
	}
	uid, ok := h.requireUID(w, r)
	if !ok {
		return
	}
	var req struct {
		ProductID     string `json:"product_id"`
		PurchaseToken string `json:"purchase_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil && err != io.EOF {
		writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
		return
	}
	result, err := h.service.VerifyGooglePlayPurchase(r.Context(), uid, req.ProductID, req.PurchaseToken)
	if err != nil {
		h.writePlayError(w, err)
		return
	}
	h.service.NotePaidCheckout(r.Context(), uid)
	writeJSON(w, http.StatusOK, result)
}

func (h *BillingHandler) handleGooglePlayNotification(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeBillingError(w, http.StatusMethodNotAllowed, reasonInvalidRequest)
		return
	}
	payload, err := io.ReadAll(r.Body)
	if err != nil {
		writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
		return
	}
	if err := h.service.ProcessGooglePlayNotification(r.Context(), payload, r.Header.Get("Authorization")); err != nil {
		// Lookup failures include the request URL, which contains the purchase token.
		h.log.Warn("google play notification rejected", "error", redactPlayNotificationError(err))
		if errors.Is(err, service.ErrPlayNotConfigured) || errors.Is(err, service.ErrPlayRTDNNotConfigured) || errors.Is(err, service.ErrPlayAccountUnbound) {
			h.metrics.RecordWebhook(model.PaymentGooglePlay, "error")
		} else {
			h.metrics.RecordWebhook(model.PaymentGooglePlay, "rejected")
		}
		h.writePlayError(w, err)
		return
	}
	h.metrics.RecordWebhook(model.PaymentGooglePlay, "accepted")
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *BillingHandler) writePlayError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, service.ErrPlayNotConfigured):
		writeBillingErrorText(w, http.StatusServiceUnavailable, reasonStatusFailed, "Google Play billing is not available right now. Please try again later.")
	case errors.Is(err, service.ErrPlayRTDNNotConfigured):
		writeBillingErrorText(w, http.StatusServiceUnavailable, reasonStatusFailed, "Google Play billing is not available right now. Please try again later.")
	case errors.Is(err, service.ErrPlayAccountUnbound):
		// Not 2xx: Pub/Sub retries instead of acknowledging a purchase that
		// is not linked to an account yet. The message must not match the
		// 400 keywords below.
		writeBillingErrorText(w, http.StatusServiceUnavailable, reasonStatusFailed, "Google Play billing is not available right now. Please try again later.")
	case errors.Is(err, service.ErrPlayAccountMismatch):
		writeBillingErrorText(w, http.StatusForbidden, reasonInvalidRequest, "This Google Play purchase is linked to a different account.")
	case errors.Is(err, service.ErrPlayUnknownProduct), errors.Is(err, service.ErrPlayPurchaseNotFound), errors.Is(err, service.ErrPlayRejected):
		writeBillingErrorText(w, http.StatusBadRequest, reasonInvalidRequest, "Google Play could not confirm this purchase.")
	default:
		message := err.Error()
		if strings.HasPrefix(message, "rtdn auth:") || strings.Contains(message, "push token") || strings.Contains(message, "missing push authorization") {
			writeBillingErrorText(w, http.StatusUnauthorized, reasonSessionExpired, "This Google Play notification was not authorized.")
			return
		}
		if strings.Contains(message, "package mismatch") || strings.Contains(message, "invalid") || strings.Contains(message, "required") || strings.Contains(message, "too long") {
			writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
			return
		}
		writeBillingErrorText(w, http.StatusBadGateway, reasonStatusFailed, "Google Play could not be reached. Please try again in a few minutes.")
	}
}

var (
	playLogIPv4 = regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}\b`)
	playLogIPv6 = regexp.MustCompile(`\[[0-9A-Fa-f:.]+\]`)
)

// redactPlayNotificationError strips purchase tokens and addresses from a
// Play lookup failure before it is written to the log.
func redactPlayNotificationError(err error) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	const marker = "/tokens/"
	var b strings.Builder
	for {
		i := strings.Index(msg, marker)
		if i < 0 {
			b.WriteString(msg)
			break
		}
		b.WriteString(msg[:i])
		b.WriteString("/tokens/redacted")
		msg = msg[i+len(marker):]
		k := 0
		for k < len(msg) && msg[k] != '"' && msg[k] != ' ' && msg[k] != '?' && msg[k] != '\\' {
			k++
		}
		msg = msg[k:]
	}
	out := playLogIPv4.ReplaceAllString(b.String(), "redacted")
	return playLogIPv6.ReplaceAllString(out, "redacted")
}

func (h *BillingHandler) handleMockCheckout(w http.ResponseWriter, r *http.Request) {
	invoiceID := r.URL.Query().Get("invoice_id")
	inv, ok := h.service.GetMockInvoice(invoiceID)
	if !ok {
		http.Error(w, "invoice not found (is mock mode enabled?)", http.StatusNotFound)
		return
	}

	tmpl := template.Must(template.New("mock").Parse(mockCheckoutHTML))
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_ = tmpl.Execute(w, map[string]string{
		"InvoiceID": inv.ID,
		"AccountID": inv.AccountID,
		"Tier":      inv.Tier,
		"Amount":    fmt.Sprintf("%.2f", inv.AmountUSD),
		"SettleURL": "/api/v1/billing/mock-settle?invoice_id=" + inv.ID,
	})
}

func (h *BillingHandler) handleMockSettle(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodGet {
		writeBillingError(w, http.StatusMethodNotAllowed, reasonInvalidRequest)
		return
	}
	invoiceID := r.URL.Query().Get("invoice_id")
	if invoiceID == "" {
		writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
		return
	}
	inv, ok := h.service.GetMockInvoice(invoiceID)
	if !ok {
		writeBillingError(w, http.StatusNotFound, reasonInvalidRequest)
		return
	}
	if err := h.service.SettleMockInvoice(r.Context(), invoiceID); err != nil {
		h.log.Error("mock settle failed", zap.Error(err))
		writeBillingError(w, http.StatusBadRequest, reasonCheckoutFailed)
		return
	}
	redirectURL := inv.RedirectURL
	if redirectURL == "" {
		redirectURL = h.successURL
	}
	http.Redirect(w, r, redirectURL, http.StatusSeeOther)
}

func writeJSON(w http.ResponseWriter, status int, data interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

const mockCheckoutHTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Mock Bitcoin Checkout — VeritasVPN</title>
  <style>
    body { font-family: Inter, system-ui, sans-serif; background:#05070a; color:#fff; display:flex; min-height:100vh; align-items:center; justify-content:center; margin:0; }
    .card { background:#0b1018; border:1px solid #1a2332; border-radius:16px; padding:32px; max-width:420px; width:90%; }
    h1 { font-size:22px; margin:0 0 8px; }
    p { color:#9aa8bc; line-height:1.5; }
    .amount { font-size:40px; font-weight:800; margin:16px 0; background:linear-gradient(135deg,#00d2ff,#0066ff); -webkit-background-clip:text; -webkit-text-fill-color:transparent; }
    .meta { font-size:12px; color:#6b7a90; word-break:break-all; margin-bottom:20px; }
    button { width:100%; padding:14px; border:0; border-radius:10px; font-weight:700; cursor:pointer; background:linear-gradient(135deg,#00d2ff,#0066ff); color:#fff; font-size:15px; }
    .note { margin-top:16px; font-size:12px; color:#6b7a90; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Mock Bitcoin payment</h1>
    <p>Local development stand-in for BTCPay. No real Bitcoin is sent.</p>
    <div class="amount">${{.Amount}} USD</div>
    <div class="meta">Invoice: {{.InvoiceID}}<br>Account: {{.AccountID}}<br>Tier: {{.Tier}}</div>
    <form method="POST" action="{{.SettleURL}}">
      <button type="submit">Simulate payment received</button>
    </form>
    <p class="note">Configure real BTCPay via BTCPAY_* env vars to disable mock mode.</p>
  </div>
</body>
</html>`

// handleStablecoinSubscribe starts a MoonPay USDC/USDT checkout (plan B7).
// It never calls the Bitcoin readiness check.
func (h *BillingHandler) handleStablecoinSubscribe(w http.ResponseWriter, r *http.Request, uid, asset, planID, returnTarget string) {
	redirectURL, err := h.checkoutSuccessURL(returnTarget)
	if err != nil {
		writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
		return
	}
	if !h.service.StablecoinCheckoutOpen() {
		h.metrics.RecordCheckoutError(model.PaymentMoonPay, reasonStablecoinOff)
		writeBillingError(w, http.StatusBadRequest, reasonStablecoinOff)
		return
	}
	checkoutURL, err := h.service.CreateStablecoinCheckout(r.Context(), uid, asset, planID, redirectURL)
	if err != nil {
		var tooFar *service.RenewTooFarAheadError
		switch {
		case errors.Is(err, service.ErrStablecoinOff):
			h.metrics.RecordCheckoutError(model.PaymentMoonPay, reasonStablecoinOff)
			writeBillingError(w, http.StatusBadRequest, reasonStablecoinOff)
		case errors.Is(err, service.ErrStablecoinInvalidAsset):
			h.metrics.RecordCheckoutError(model.PaymentMoonPay, reasonInvalidRequest)
			writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
		case errors.Is(err, service.ErrPlayAutoRenewing):
			h.metrics.RecordCheckoutError(model.PaymentMoonPay, reasonPlayAutoRenewing)
			writeBillingError(w, http.StatusConflict, reasonPlayAutoRenewing)
		case errors.Is(err, service.ErrPlayOnHold):
			h.metrics.RecordCheckoutError(model.PaymentMoonPay, reasonPlayOnHold)
			writeBillingError(w, http.StatusConflict, reasonPlayOnHold)
		case errors.As(err, &tooFar):
			h.metrics.RecordCheckoutError(model.PaymentMoonPay, reasonRenewTooFar)
			writeRenewTooFarError(w, tooFar.AvailableFrom)
		case errors.Is(err, service.ErrRenewTooFarAhead):
			h.metrics.RecordCheckoutError(model.PaymentMoonPay, reasonRenewTooFar)
			writeBillingError(w, http.StatusConflict, reasonRenewTooFar)
		case errors.Is(err, service.ErrPaymentAwaitingConfirmation):
			h.metrics.RecordCheckoutError(model.PaymentMoonPay, reasonPaymentConfirming)
			writeBillingError(w, http.StatusConflict, reasonPaymentConfirming)
		default:
			h.log.Error("failed to create stablecoin checkout", zap.String("account_hash", logging.HashIdentifier(uid)))
			h.metrics.RecordCheckoutError(model.PaymentMoonPay, reasonCheckoutFailed)
			writeBillingErrorText(w, http.StatusBadRequest, reasonCheckoutFailed, stablecoinCheckoutFailedSentence)
		}
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"checkout_url": checkoutURL})
}

func (h *BillingHandler) handleMethods(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeBillingError(w, http.StatusMethodNotAllowed, reasonInvalidRequest)
		return
	}
	uid, ok := h.requireUID(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, h.service.Methods(r.Context(), uid))
}

// moonPayWebhookMaxBody is the plan B7 body limit for MoonPay webhooks.
const moonPayWebhookMaxBody = 64 << 10

func (h *BillingHandler) handleMoonPayWebhook(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeBillingError(w, http.StatusMethodNotAllowed, reasonInvalidRequest)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, moonPayWebhookMaxBody)
	payload, err := io.ReadAll(r.Body)
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			h.metrics.RecordWebhook(model.PaymentMoonPay, "rejected")
			writeBillingError(w, http.StatusRequestEntityTooLarge, reasonInvalidRequest)
			return
		}
		writeBillingError(w, http.StatusBadRequest, reasonInvalidRequest)
		return
	}
	if ct := r.Header.Get("Content-Type"); ct != "" && !strings.HasPrefix(strings.ToLower(strings.TrimSpace(ct)), "application/json") {
		h.metrics.RecordWebhook(model.PaymentMoonPay, "rejected")
		writeBillingError(w, http.StatusUnsupportedMediaType, reasonInvalidRequest)
		return
	}
	// The deprecated Authorization header is ignored on purpose.
	if _, err := h.service.ProcessMoonPayWebhook(r.Context(), payload, r.Header.Get("X-Signature")); err != nil {
		if errors.Is(err, service.ErrMoonPayWebhookUnauthorized) {
			writeBillingErrorText(w, http.StatusUnauthorized, reasonInvalidRequest, "This payment notification was not authorized.")
			return
		}
		h.log.Error("moonpay webhook could not be processed", zap.Error(err))
		writeBillingErrorText(w, http.StatusServiceUnavailable, reasonStatusFailed, "This payment notification could not be processed right now.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}
