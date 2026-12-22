package handler

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/veritasvpn/lib/jwt"
	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/billing-svc/internal/metrics"
	"github.com/veritasvpn/services/billing-svc/internal/provider"
	"github.com/veritasvpn/services/billing-svc/internal/service"
	"github.com/veritasvpn/services/billing-svc/internal/tokenauth"
)

func moonpayMux(t *testing.T, enabled, configured bool) (*http.ServeMux, string, string) {
	t.Helper()
	log, _ := logging.New("error")
	svc := service.New(log, nil, nil, nil, nil, nil, service.BillingConfig{})
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	token := hex.EncodeToString(b)
	if configured {
		svc.ConfigureMoonPay(provider.NewMockMoonPayProvider(token), service.StablecoinConfig{
			CheckoutEnabled:    enabled,
			PaylinkUSDCMonthly: "a", PaylinkUSDCAnnual: "b", PaylinkUSDTMonthly: "c", PaylinkUSDTAnnual: "d",
		})
	}
	m := metrics.New()
	svc.SetMetrics(m)
	h := NewBillingHandler(log, svc, tokenauth.NewVerifier(testJWTSecret, nil), []string{"https://veritasvpn.cloud"}, "https://veritasvpn.cloud/billing/success.html", false)
	h.SetMetrics(m)
	mux := http.NewServeMux()
	h.RegisterRoutes(mux)
	tok, _, err := jwt.NewManager(testJWTSecret, time.Hour, 0).GenerateAccessToken("acct-b7", "free")
	if err != nil {
		t.Fatal(err)
	}
	return mux, tok, token
}

func doReq(mux *http.ServeMux, method, path, body, auth string, headers map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if auth != "" {
		req.Header.Set("Authorization", auth)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec
}

func TestMoonPaySubscribeInertAndDisabled(t *testing.T) {
	for _, c := range []struct {
		name                string
		enabled, configured bool
	}{{"not configured", true, false}, {"configured but switch off", false, true}} {
		t.Run(c.name, func(t *testing.T) {
			mux, tok, _ := moonpayMux(t, c.enabled, c.configured)
			rec := doReq(mux, "POST", "/api/v1/billing/subscribe", `{"payment_method":"moonpay","asset":"usdc","plan_id":"premium_monthly"}`, "Bearer "+tok, nil)
			sentence, reason := decodeError(t, rec)
			if rec.Code != 400 || reason != reasonStablecoinOff || sentence != "USDC and USDT checkout is temporarily unavailable. Please try again later or contact contact@veritasvpn.cloud." {
				t.Fatalf("status=%d reason=%q sentence=%q", rec.Code, reason, sentence)
			}
		})
	}
}

func TestMethodsEndpoint(t *testing.T) {
	mux, tok, _ := moonpayMux(t, false, true)
	if rec := doReq(mux, "GET", "/api/v1/billing/methods", "", "", nil); rec.Code != 401 {
		t.Fatalf("no auth status = %d", rec.Code)
	}
	rec := doReq(mux, "GET", "/api/v1/billing/methods", "", "Bearer "+tok, nil)
	var m map[string]string
	_ = json.Unmarshal(rec.Body.Bytes(), &m)
	if rec.Code != 200 || m["bitcoin"] != "ready" || m["usdc"] != "off" || m["usdt"] != "off" {
		t.Fatalf("methods = %d %v", rec.Code, m)
	}

}

func TestMoonPayWebhookHTTP(t *testing.T) {
	mux, _, token := moonpayMux(t, false, true)
	body := `{"event":"SOMETHING"}`
	sig := provider.SignWebhookBody(token, []byte(body))
	jsonHdr := map[string]string{"Content-Type": "application/json"}

	rec := doReq(mux, "POST", "/api/v1/billing/webhook/moonpay", body, "", map[string]string{"Content-Type": "application/json", "X-Signature": sig})
	if rec.Code != 200 {
		t.Fatalf("signed unknown event = %d %s", rec.Code, rec.Body.String())
	}
	// The deprecated Authorization header alone is not accepted.
	rec = doReq(mux, "POST", "/api/v1/billing/webhook/moonpay", body, "Bearer "+token, jsonHdr)
	if rec.Code != 401 {
		t.Fatalf("authorization-only = %d", rec.Code)
	}
	if s, r := decodeError(t, rec); r == "" || !strings.HasSuffix(s, ".") {
		t.Fatalf("401 body not plain: %q %q", s, r)
	}
	rec = doReq(mux, "POST", "/api/v1/billing/webhook/moonpay", body, "", map[string]string{"Content-Type": "application/json", "X-Signature": "abcd"})
	if rec.Code != 401 {
		t.Fatalf("bad signature = %d", rec.Code)
	}
	rec = doReq(mux, "POST", "/api/v1/billing/webhook/moonpay", body, "", jsonHdr)
	if rec.Code != 401 {
		t.Fatalf("missing signature = %d", rec.Code)
	}
	big := `{"event":"CREATED","pad":"` + strings.Repeat("x", 70<<10) + `"}`
	rec = doReq(mux, "POST", "/api/v1/billing/webhook/moonpay", big, "", map[string]string{"Content-Type": "application/json", "X-Signature": provider.SignWebhookBody(token, []byte(big))})
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized = %d", rec.Code)
	}
	rec = doReq(mux, "POST", "/api/v1/billing/webhook/moonpay", body, "", map[string]string{"Content-Type": "text/plain", "X-Signature": sig})
	if rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("non-json = %d", rec.Code)
	}
	rec = doReq(mux, "GET", "/api/v1/billing/webhook/moonpay", "", "", nil)
	if rec.Code != 405 {
		t.Fatalf("GET = %d", rec.Code)
	}

	mux, _, _ = moonpayMux(t, false, false)
	rec = doReq(mux, "POST", "/api/v1/billing/webhook/moonpay", body, "", map[string]string{"Content-Type": "application/json", "X-Signature": sig})
	if rec.Code != 401 {
		t.Fatalf("unconfigured webhook = %d", rec.Code)
	}
}
