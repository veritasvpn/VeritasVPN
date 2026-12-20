package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/billing-svc/internal/metrics"
)

func TestMetricsRouteIsInternalOnlyAndServesPrometheusText(t *testing.T) {
	m := metrics.New()
	m.RecordWebhook("btcpay", "accepted")
	log, _ := logging.New("error")
	h := NewBillingHandler(log, nil, nil, nil, "https://veritasvpn.cloud/account/", false)
	h.SetMetrics(m)

	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	// /metrics is served on billing-svc directly (cluster-internal only).
	req := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /metrics status = %d, want 200", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "veritas_billing_webhooks_total") {
		t.Fatalf("GET /metrics missing veritas_billing_webhooks_total:\n%s", rec.Body.String())
	}

	// /api/v1/billing/metrics must NOT exist so nginx never exposes metrics publicly.
	pubReq := httptest.NewRequest(http.MethodGet, "/api/v1/billing/metrics", nil)
	pubRec := httptest.NewRecorder()
	mux.ServeHTTP(pubRec, pubReq)
	if pubRec.Code != http.StatusNotFound {
		t.Fatalf("GET /api/v1/billing/metrics status = %d, want 404", pubRec.Code)
	}
}
