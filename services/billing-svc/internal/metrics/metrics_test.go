package metrics

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMetricsHandlerExposesAllBillingMetrics(t *testing.T) {
	m := New()
	m.RecordWebhook("btcpay", "accepted")
	m.RecordWebhook("btcpay", "rejected")
	m.RecordCheckoutError("moonpay", "checkout_failed")
	m.RecordLateSettlement("btcpay")
	m.PaidNotCredited.Set(1)
	m.NeedsReview.Set(2)
	m.ReconcileLastSuccessTimestamp.Set(1700000000)

	req := httptest.NewRequest(http.MethodGet, "/metrics", nil)
	rec := httptest.NewRecorder()
	m.Handler().ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	body := rec.Body.String()
	for _, want := range []string{
		"veritas_billing_webhooks_total{provider=\"btcpay\",result=\"accepted\"} 1",
		"veritas_billing_webhooks_total{provider=\"btcpay\",result=\"rejected\"} 1",
		"veritas_billing_paid_not_credited 1",
		"veritas_billing_needs_review 2",
		"veritas_billing_reconcile_last_success_timestamp 1.7e+09",
		"veritas_billing_checkout_errors_total{provider=\"moonpay\",reason=\"checkout_failed\"} 1",
		"veritas_billing_late_settlements_total{provider=\"btcpay\"} 1",
	} {
		if !strings.Contains(body, want) {
			t.Errorf("metrics output missing %q\nbody:\n%s", want, body)
		}
	}
}
