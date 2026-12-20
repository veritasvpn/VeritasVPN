package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/veritasvpn/lib/jwt"
	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/billing-svc/internal/service"
	"github.com/veritasvpn/services/billing-svc/internal/tokenauth"
)

// testJWTSecret is a throwaway HMAC key built at test start, so no key-like literal is committed.
var testJWTSecret = "test-" + strings.Repeat("0123456789abcdef", 3)

func newTestMux(t *testing.T) (*http.ServeMux, string) {
	t.Helper()
	log, err := logging.New("error")
	if err != nil {
		t.Fatal(err)
	}
	svc := service.New(log, nil, nil, nil, nil, nil, service.BillingConfig{})
	h := NewBillingHandler(log, svc, tokenauth.NewVerifier(testJWTSecret, nil), []string{"https://veritasvpn.cloud"}, "https://veritasvpn.cloud/account/", false)
	mux := http.NewServeMux()
	h.RegisterRoutes(mux)
	tok, _, err := jwt.NewManager(testJWTSecret, time.Hour, 0).GenerateAccessToken("acct-b2-test", "free")
	if err != nil {
		t.Fatal(err)
	}
	return mux, tok
}

func decodeError(t *testing.T, rec *httptest.ResponseRecorder) (string, string) {
	t.Helper()
	var body map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("error body is not JSON: %s", rec.Body.String())
	}
	return body["error"], body["reason"]
}

func TestBillingErrorsArePlainSentencesWithReasons(t *testing.T) {
	mux, tok := newTestMux(t)
	cases := []struct {
		name, method, path, body, auth string
		status                         int
		reason                         string
	}{
		{"status without token", "GET", "/api/v1/billing/status", "", "", 401, reasonSessionExpired},
		{"status with bad token", "GET", "/api/v1/billing/status", "", "Bearer not-a-token", 401, reasonSessionExpired},
		{"subscribe without token", "POST", "/api/v1/billing/subscribe", "{}", "", 401, reasonSessionExpired},
		{"cancel without token", "POST", "/api/v1/billing/cancel", "{}", "", 401, reasonSessionExpired},
		{"waitlist without token", "GET", "/api/v1/billing/waitlist", "", "", 401, reasonSessionExpired},
		{"subscribe wrong method", "GET", "/api/v1/billing/subscribe", "", "", 405, reasonInvalidRequest},
		{"status wrong method", "POST", "/api/v1/billing/status", "{}", "", 405, reasonInvalidRequest},
		{"cancel wrong method", "GET", "/api/v1/billing/cancel", "", "", 405, reasonInvalidRequest},
		{"waitlist wrong method", "PUT", "/api/v1/billing/waitlist", "", "", 405, reasonInvalidRequest},
		{"subscribe bad json", "POST", "/api/v1/billing/subscribe", "{not json", "Bearer " + tok, 400, reasonInvalidRequest},
		{"subscribe other tier", "POST", "/api/v1/billing/subscribe", `{"tier":"gold"}`, "Bearer " + tok, 400, reasonInvalidRequest},
		{"subscribe unknown method", "POST", "/api/v1/billing/subscribe", `{"payment_method":"card"}`, "Bearer " + tok, 400, reasonInvalidRequest},
		{"subscribe stablecoin", "POST", "/api/v1/billing/subscribe", `{"payment_method":"usdc"}`, "Bearer " + tok, 400, reasonStablecoinOff},
		{"subscribe moonpay", "POST", "/api/v1/billing/subscribe", `{"payment_method":"moonpay"}`, "Bearer " + tok, 400, reasonStablecoinOff},
		{"subscribe bad return target", "POST", "/api/v1/billing/subscribe", `{"return_target":"https://evil.example"}`, "Bearer " + tok, 400, reasonInvalidRequest},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			req := httptest.NewRequest(c.method, c.path, strings.NewReader(c.body))
			if c.auth != "" {
				req.Header.Set("Authorization", c.auth)
			}
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			if rec.Code != c.status {
				t.Fatalf("status %d, want %d: %s", rec.Code, c.status, rec.Body.String())
			}
			sentence, reason := decodeError(t, rec)
			if reason != c.reason {
				t.Errorf("reason %q, want %q", reason, c.reason)
			}
			if sentence == "" || !strings.HasSuffix(sentence, ".") || sentence != strings.TrimSpace(sentence) {
				t.Errorf("error is not a plain sentence: %q", sentence)
			}
			for _, dev := range []string{"btcpay", "only ", "failed to", "invalid token", "bearer", "method not allowed", "pq:", "sql"} {
				if strings.Contains(strings.ToLower(sentence), dev) {
					t.Errorf("developer text %q leaked in %q", dev, sentence)
				}
			}
		})
	}
}

func TestEveryBillingReasonHasAPlainSentence(t *testing.T) {
	reasons := []string{reasonBitcoinSyncing, reasonWalletNotReady, reasonStablecoinOff, reasonPlayAutoRenewing, reasonPlayOnHold, reasonRenewTooFar, reasonPaymentConfirming, reasonInvalidRequest, reasonSessionExpired, reasonCheckoutFailed, reasonStatusFailed, reasonCancelFailed}
	if len(billingErrorSentences) != len(reasons) {
		t.Fatalf("sentence table has %d entries, want %d", len(billingErrorSentences), len(reasons))
	}
	for _, r := range reasons {
		s, ok := billingErrorSentences[r]
		if !ok || !strings.HasSuffix(s, ".") {
			t.Errorf("reason %s has no plain sentence (%q)", r, s)
		}
	}
	rec := httptest.NewRecorder()
	writeBillingError(rec, 400, "made_up")
	if _, reason := decodeError(t, rec); reason != reasonInvalidRequest {
		t.Errorf("unknown reason became %q", reason)
	}
}

func TestGooglePlayVerifyErrorsCarryReasons(t *testing.T) {
	h := &BillingHandler{}
	for _, tc := range []struct {
		err    error
		status int
	}{
		{service.ErrPlayNotConfigured, 503},
		{service.ErrPlayAccountMismatch, 403},
		{service.ErrPlayRejected, 400},
	} {
		rec := httptest.NewRecorder()
		h.writePlayError(rec, tc.err)
		sentence, reason := decodeError(t, rec)
		if rec.Code != tc.status || reason == "" || !strings.HasSuffix(sentence, ".") {
			t.Errorf("%v: status %d reason %q sentence %q", tc.err, rec.Code, reason, sentence)
		}
	}
}
