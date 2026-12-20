package metrics

import (
	"net/http"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// Metrics holds the Prometheus collectors exposed on billing-svc's internal
// /metrics endpoint. Nginx only proxies /api/v1/billing/ to billing-svc, so
// /metrics is reachable only from inside the cluster (allowed from the
// monitoring namespace via NetworkPolicy).
type Metrics struct {
	WebhooksTotal                 *prometheus.CounterVec
	PaidNotCredited               prometheus.Gauge
	NeedsReview                   prometheus.Gauge
	ReconcileLastSuccessTimestamp prometheus.Gauge
	CheckoutErrorsTotal           *prometheus.CounterVec
	LateSettlementsTotal          *prometheus.CounterVec

	registry *prometheus.Registry
}

func New() *Metrics {
	reg := prometheus.NewRegistry()
	m := &Metrics{
		WebhooksTotal: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "veritas_billing_webhooks_total",
			Help: "Total billing webhooks received by provider and result.",
		}, []string{"provider", "result"}),
		PaidNotCredited: prometheus.NewGauge(prometheus.GaugeOpts{
			Name: "veritas_billing_paid_not_credited",
			Help: "Number of provider-confirmed payments that failed to credit during the latest reconciliation run.",
		}),
		NeedsReview: prometheus.NewGauge(prometheus.GaugeOpts{
			Name: "veritas_billing_needs_review",
			Help: "Number of payment records currently flagged for operator review.",
		}),
		ReconcileLastSuccessTimestamp: prometheus.NewGauge(prometheus.GaugeOpts{
			Name: "veritas_billing_reconcile_last_success_timestamp",
			Help: "Unix timestamp of the last successful billing reconciliation run.",
		}),
		CheckoutErrorsTotal: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "veritas_billing_checkout_errors_total",
			Help: "Total billing checkout errors by provider and reason.",
		}, []string{"provider", "reason"}),
		LateSettlementsTotal: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "veritas_billing_late_settlements_total",
			Help: "Total payments settled after previously being marked failed, by provider.",
		}, []string{"provider"}),
		registry: reg,
	}

	reg.MustRegister(
		m.WebhooksTotal,
		m.PaidNotCredited,
		m.NeedsReview,
		m.ReconcileLastSuccessTimestamp,
		m.CheckoutErrorsTotal,
		m.LateSettlementsTotal,
	)

	// Initialize gauges so they are present on the first scrape.
	m.PaidNotCredited.Set(0)
	m.NeedsReview.Set(0)
	m.ReconcileLastSuccessTimestamp.Set(0)

	return m
}

func (m *Metrics) Handler() http.Handler {
	return promhttp.HandlerFor(m.registry, promhttp.HandlerOpts{})
}

func (m *Metrics) RecordWebhook(provider, result string) {
	if m == nil {
		return
	}
	m.WebhooksTotal.WithLabelValues(provider, result).Inc()
}

func (m *Metrics) RecordCheckoutError(provider, reason string) {
	if m == nil {
		return
	}
	m.CheckoutErrorsTotal.WithLabelValues(provider, reason).Inc()
}

func (m *Metrics) RecordLateSettlement(provider string) {
	if m == nil {
		return
	}
	m.LateSettlementsTotal.WithLabelValues(provider).Inc()
}
