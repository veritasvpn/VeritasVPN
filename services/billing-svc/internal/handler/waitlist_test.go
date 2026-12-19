package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/billing-svc/internal/service"
)

func TestWaitlistRequiresBearerToken(t *testing.T) {
	log, err := logging.New("error")
	if err != nil {
		t.Fatal(err)
	}
	svc := service.New(log, nil, nil, nil, nil, nil, service.BillingConfig{})
	h := NewBillingHandler(log, svc, nil, []string{"https://veritasvpn.cloud"}, "https://veritasvpn.cloud/account/", false)
	mux := http.NewServeMux()
	h.RegisterRoutes(mux)
	for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodDelete} {
		req := httptest.NewRequest(method, "/api/v1/billing/waitlist", nil)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("%s without token: status %d, want 401", method, rec.Code)
		}
	}
	req := httptest.NewRequest(http.MethodPut, "/api/v1/billing/waitlist", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("PUT: status %d, want 405", rec.Code)
	}
	pre := httptest.NewRequest(http.MethodOptions, "/api/v1/billing/waitlist", nil)
	pre.Header.Set("Origin", "https://veritasvpn.cloud")
	pre.Header.Set("Access-Control-Request-Method", "DELETE")
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, pre)
	if rec.Code != http.StatusNoContent || rec.Header().Get("Access-Control-Allow-Methods") != "GET, POST, DELETE, OPTIONS" {
		t.Errorf("preflight: status %d methods %q", rec.Code, rec.Header().Get("Access-Control-Allow-Methods"))
	}
}
