package service

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus/testutil"
	"github.com/veritasvpn/lib/logging"
	"github.com/veritasvpn/services/billing-svc/internal/metrics"
	"github.com/veritasvpn/services/billing-svc/internal/model"
	"github.com/veritasvpn/services/billing-svc/internal/provider"
)

type failingStatusChecker struct {
	err error
}

func (f *failingStatusChecker) GetInvoiceStatus(context.Context, string) (string, error) {
	return "", f.err
}

func newTestBillingServiceWithMetrics(now time.Time) (*BillingService, *memBillingStore, *fakeStatusChecker, *metrics.Metrics) {
	store := newMemBillingStore()
	cur := now.UTC()
	store.now = func() time.Time { return cur }
	checker := &fakeStatusChecker{statuses: map[string]string{}}
	m := metrics.New()
	log, _ := logging.New("error")
	svc := &BillingService{
		log:           log,
		db:            store,
		invoices:      &fakeInvoiceCreator{},
		statusChecker: checker,
		cfg: BillingConfig{
			PremiumPriceUSDCents: 300,
			PremiumPeriodDays:    30,
			RenewalMaxAheadDays:  DefaultRenewalMaxAheadDays,
		},
		now:     func() time.Time { return cur },
		metrics: m,
	}
	return svc, store, checker, m
}

func TestLateSettlementFromFailedCreditsOnceAndIncrementsMetric(t *testing.T) {
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	svc, store, _, m := newTestBillingServiceWithMetrics(now)
	ctx := context.Background()

	if _, err := svc.EnsureFree(ctx, "acc-late"); err != nil {
		t.Fatalf("EnsureFree: %v", err)
	}
	sub, _ := store.GetSubscription(ctx, "acc-late")
	if err := store.CreatePaymentRecord(ctx, &model.PaymentRecord{
		SubscriptionID:        sub.ID,
		AccountID:             "acc-late",
		Amount:                300,
		Currency:              "usd",
		Status:                model.PaymentFailed,
		ProviderTransactionID: "inv-late-1",
		PlanID:                model.PlanMonthly,
		PeriodDays:            30,
		Provider:              model.PaymentBTCPay,
		CreatedAt:             now.Add(-5 * 24 * time.Hour),
	}); err != nil {
		t.Fatalf("CreatePaymentRecord: %v", err)
	}

	if err := svc.SettleInvoice(ctx, "inv-late-1", "acc-late"); err != nil {
		t.Fatalf("SettleInvoice from failed: %v", err)
	}

	gotSub, err := store.GetSubscription(ctx, "acc-late")
	if err != nil {
		t.Fatalf("GetSubscription: %v", err)
	}
	if gotSub.Tier != model.TierPremium || gotSub.Status != model.StatusActive {
		t.Fatalf("subscription not activated: %+v", gotSub)
	}
	wantEnd := now.Add(30 * 24 * time.Hour)
	if !gotSub.CurrentPeriodEnd.Equal(wantEnd) {
		t.Fatalf("period_end = %v, want %v", gotSub.CurrentPeriodEnd, wantEnd)
	}
	if got := testutil.ToFloat64(m.LateSettlementsTotal.WithLabelValues(model.PaymentBTCPay)); got != 1 {
		t.Fatalf("late_settlements_total = %v, want 1", got)
	}

	// Double delivery must be a no-op: no extra 30 days, no extra metric increment.
	if err := svc.SettleInvoice(ctx, "inv-late-1", "acc-late"); err != nil {
		t.Fatalf("second SettleInvoice: %v", err)
	}
	gotSub2, _ := store.GetSubscription(ctx, "acc-late")
	if !gotSub2.CurrentPeriodEnd.Equal(wantEnd) {
		t.Fatalf("double delivery changed period_end to %v, want %v", gotSub2.CurrentPeriodEnd, wantEnd)
	}
	if store.settled != 1 {
		t.Fatalf("settled count = %d, want 1", store.settled)
	}
	if got := testutil.ToFloat64(m.LateSettlementsTotal.WithLabelValues(model.PaymentBTCPay)); got != 1 {
		t.Fatalf("late_settlements_total after duplicate = %v, want 1", got)
	}
}

func TestRefundedPaymentCannotBeSettled(t *testing.T) {
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	svc, store, _, _ := newTestBillingServiceWithMetrics(now)
	ctx := context.Background()

	_, _ = svc.EnsureFree(ctx, "acc-refund")
	sub, _ := store.GetSubscription(ctx, "acc-refund")
	_ = store.CreatePaymentRecord(ctx, &model.PaymentRecord{
		SubscriptionID:        sub.ID,
		AccountID:             "acc-refund",
		Amount:                300,
		Currency:              "usd",
		Status:                model.PaymentRefunded,
		ProviderTransactionID: "inv-refund-1",
		PlanID:                model.PlanMonthly,
		PeriodDays:            30,
		Provider:              model.PaymentBTCPay,
	})

	if err := svc.SettleInvoice(ctx, "inv-refund-1", "acc-refund"); err == nil {
		t.Fatal("expected error settling refunded payment, got nil")
	}
}

func TestProviderAwareReconcilePendingPayment(t *testing.T) {
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	svc, store, checker, _ := newTestBillingServiceWithMetrics(now)
	ctx := context.Background()

	// 1. Active Premium account with pending BTCPay early renewal settles and stacks.
	origEnd := now.Add(20 * 24 * time.Hour)
	_ = store.CreateSubscription(ctx, &model.Subscription{
		AccountID:          "acc-prem",
		Tier:               model.TierPremium,
		Status:             model.StatusActive,
		PaymentMethod:      model.PaymentBTCPay,
		PlanID:             model.PlanMonthly,
		BillingPeriod:      "monthly",
		PriceCents:         300,
		PeriodDays:         30,
		CurrentPeriodStart: now.Add(-10 * 24 * time.Hour),
		CurrentPeriodEnd:   origEnd,
	})
	sub, _ := store.GetSubscription(ctx, "acc-prem")
	_ = store.CreatePaymentRecord(ctx, &model.PaymentRecord{
		SubscriptionID:        sub.ID,
		AccountID:             "acc-prem",
		Amount:                300,
		Currency:              "usd",
		Status:                model.PaymentPending,
		ProviderTransactionID: "inv-prem-ext",
		PlanID:                model.PlanMonthly,
		PeriodDays:            30,
		Provider:              model.PaymentBTCPay,
	})
	checker.statuses["inv-prem-ext"] = "Settled"

	status, err := svc.GetStatus(ctx, "acc-prem")
	if err != nil {
		t.Fatalf("GetStatus: %v", err)
	}
	if status.PaymentState != model.PaymentStateSettled {
		t.Fatalf("PaymentState = %q, want settled", status.PaymentState)
	}
	wantStackedEnd := origEnd.Add(30 * 24 * time.Hour)
	if status.CurrentPeriodEnd == nil || !status.CurrentPeriodEnd.Equal(wantStackedEnd) {
		t.Fatalf("CurrentPeriodEnd = %v, want %v", status.CurrentPeriodEnd, wantStackedEnd)
	}

	// 2. Pending MoonPay payment dispatches to MoonPay branch (does not call BTCPay checker).
	_, _ = svc.EnsureFree(ctx, "acc-moonpay")
	mpSub, _ := store.GetSubscription(ctx, "acc-moonpay")
	_ = store.CreatePaymentRecord(ctx, &model.PaymentRecord{
		SubscriptionID:        mpSub.ID,
		AccountID:             "acc-moonpay",
		Amount:                300,
		Currency:              "usd",
		Status:                model.PaymentPending,
		ProviderTransactionID: "mp-charge-1",
		PlanID:                model.PlanMonthly,
		PeriodDays:            30,
		Provider:              "moonpay",
	})
	svc.statusChecker = &failingStatusChecker{err: errors.New("btcpay must not be called for moonpay")}
	state, err := svc.reconcilePendingPayment(ctx, "acc-moonpay")
	if err != nil {
		t.Fatalf("reconcilePendingPayment(moonpay): %v", err)
	}
	if state != model.PaymentStateChecking {
		t.Fatalf("moonpay state = %q, want checking", state)
	}
}

func TestReconcilePaymentsJobPendingAndDailyFailed(t *testing.T) {
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	svc, store, checker, m := newTestBillingServiceWithMetrics(now)
	ctx := context.Background()

	addAccount := func(id string) *model.Subscription {
		_, _ = svc.EnsureFree(ctx, id)
		sub, _ := store.GetSubscription(ctx, id)
		return sub
	}

	s1 := addAccount("acc-p-recent")
	_ = store.CreatePaymentRecord(ctx, &model.PaymentRecord{
		SubscriptionID: s1.ID, AccountID: s1.AccountID, Amount: 300, Currency: "usd",
		Status: model.PaymentPending, ProviderTransactionID: "inv-p-recent",
		PlanID: model.PlanMonthly, PeriodDays: 30, Provider: model.PaymentBTCPay,
		CreatedAt: now.Add(-2 * 24 * time.Hour),
	})
	checker.statuses["inv-p-recent"] = "Settled"

	s2 := addAccount("acc-p-old")
	_ = store.CreatePaymentRecord(ctx, &model.PaymentRecord{
		SubscriptionID: s2.ID, AccountID: s2.AccountID, Amount: 300, Currency: "usd",
		Status: model.PaymentPending, ProviderTransactionID: "inv-p-old",
		PlanID: model.PlanMonthly, PeriodDays: 30, Provider: model.PaymentBTCPay,
		CreatedAt: now.Add(-8 * 24 * time.Hour),
	})
	checker.statuses["inv-p-old"] = "Settled"

	s3 := addAccount("acc-f-recent")
	_ = store.CreatePaymentRecord(ctx, &model.PaymentRecord{
		SubscriptionID: s3.ID, AccountID: s3.AccountID, Amount: 300, Currency: "usd",
		Status: model.PaymentFailed, ProviderTransactionID: "inv-f-recent",
		PlanID: model.PlanMonthly, PeriodDays: 30, Provider: model.PaymentBTCPay,
		CreatedAt: now.Add(-10 * 24 * time.Hour),
	})
	checker.statuses["inv-f-recent"] = "Settled"

	s4 := addAccount("acc-f-old")
	_ = store.CreatePaymentRecord(ctx, &model.PaymentRecord{
		SubscriptionID: s4.ID, AccountID: s4.AccountID, Amount: 300, Currency: "usd",
		Status: model.PaymentFailed, ProviderTransactionID: "inv-f-old",
		PlanID: model.PlanMonthly, PeriodDays: 30, Provider: model.PaymentBTCPay,
		CreatedAt: now.Add(-35 * 24 * time.Hour),
	})
	checker.statuses["inv-f-old"] = "Settled"

	// First pass with includeFailed=false: settles only recent pending, skips >7d pending and all failed.
	sum, err := svc.ReconcilePayments(ctx, false)
	if err != nil {
		t.Fatalf("ReconcilePayments(false): %v", err)
	}
	if sum.PendingChecked != 1 || sum.FailedChecked != 0 || sum.Settled != 1 || sum.LateSettled != 0 {
		t.Fatalf("unexpected summary (pending only): %+v", sum)
	}
	if got := testutil.ToFloat64(m.ReconcileLastSuccessTimestamp); got != float64(now.Unix()) {
		t.Fatalf("reconcile timestamp = %v, want %v", got, float64(now.Unix()))
	}

	// RunHourlyReconcile runs daily failed pass on first call, settles recent failed, skips >30d failed.
	sum2, err := svc.RunHourlyReconcile(ctx)
	if err != nil {
		t.Fatalf("RunHourlyReconcile(1): %v", err)
	}
	if sum2.FailedChecked != 1 || sum2.Settled != 1 || sum2.LateSettled != 1 {
		t.Fatalf("unexpected summary (first hourly with daily failed): %+v", sum2)
	}
	if got := testutil.ToFloat64(m.LateSettlementsTotal.WithLabelValues(model.PaymentBTCPay)); got != 1 {
		t.Fatalf("late_settlements_total = %v, want 1", got)
	}

	// Next hour: should NOT run failed pass again until 24h have elapsed.
	nextHour := now.Add(1 * time.Hour)
	svc.now = func() time.Time { return nextHour }
	sum3, err := svc.RunHourlyReconcile(ctx)
	if err != nil {
		t.Fatalf("RunHourlyReconcile(2): %v", err)
	}
	if sum3.FailedChecked != 0 {
		t.Fatalf("expected FailedChecked=0 within 24h, got %+v", sum3)
	}

	// Paid-not-credited detection: settled invoice whose account has no subscription row.
	_ = store.CreatePaymentRecord(ctx, &model.PaymentRecord{
		SubscriptionID: "sub-orphan", AccountID: "acc-missing-sub", Amount: 300, Currency: "usd",
		Status: model.PaymentPending, ProviderTransactionID: "inv-orphan",
		PlanID: model.PlanMonthly, PeriodDays: 30, Provider: model.PaymentBTCPay,
		CreatedAt: nextHour.Add(-1 * time.Hour),
	})
	checker.statuses["inv-orphan"] = "Settled"

	sum4, err := svc.ReconcilePayments(ctx, false)
	if err != nil {
		t.Fatalf("ReconcilePayments(orphan): %v", err)
	}
	if sum4.PaidNotCredited != 1 {
		t.Fatalf("PaidNotCredited = %d, want 1", sum4.PaidNotCredited)
	}
	if got := testutil.ToFloat64(m.PaidNotCredited); got != 1 {
		t.Fatalf("veritas_billing_paid_not_credited = %v, want 1", got)
	}
}

func TestBTCPayWebhookMetrics(t *testing.T) {
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	svc, store, _, m := newTestBillingServiceWithMetrics(now)
	secret := "test-webhook-secret"
	svc.btcpay = provider.NewBTCPayProvider(svc.log, "http://btcpay.local", "test-key", "store-1", secret, "")
	ctx := context.Background()

	_, _ = svc.EnsureFree(ctx, "acc-wh")
	sub, _ := store.GetSubscription(ctx, "acc-wh")
	_ = store.CreatePaymentRecord(ctx, &model.PaymentRecord{
		SubscriptionID: sub.ID, AccountID: "acc-wh", Amount: 300, Currency: "usd",
		Status: model.PaymentPending, ProviderTransactionID: "inv-wh-1",
		PlanID: model.PlanMonthly, PeriodDays: 30, Provider: model.PaymentBTCPay,
	})

	sign := func(body []byte) string {
		mac := hmac.New(sha256.New, []byte(secret))
		mac.Write(body)
		return "sha256=" + hex.EncodeToString(mac.Sum(nil))
	}

	// 1. Bad signature -> rejected
	if err := svc.ProcessBTCPayWebhook(ctx, []byte("{}"), "sha256=deadbeef"); err == nil {
		t.Fatal("expected error for bad signature")
	}
	if got := testutil.ToFloat64(m.WebhooksTotal.WithLabelValues("btcpay", "rejected")); got != 1 {
		t.Fatalf("rejected = %v, want 1", got)
	}

	// 2. Non-settlement event -> ignored
	ignoredBody := []byte("{\"type\":\"InvoiceCreated\",\"invoiceId\":\"inv-wh-1\",\"metadata\":{\"accountId\":\"acc-wh\"}}")
	if err := svc.ProcessBTCPayWebhook(ctx, ignoredBody, sign(ignoredBody)); err != nil {
		t.Fatalf("ignored webhook err: %v", err)
	}
	if got := testutil.ToFloat64(m.WebhooksTotal.WithLabelValues("btcpay", "ignored")); got != 1 {
		t.Fatalf("ignored = %v, want 1", got)
	}

	// 3. InvoiceSettled -> accepted
	settledBody := []byte("{\"type\":\"InvoiceSettled\",\"invoiceId\":\"inv-wh-1\",\"metadata\":{\"accountId\":\"acc-wh\"}}")
	if err := svc.ProcessBTCPayWebhook(ctx, settledBody, sign(settledBody)); err != nil {
		t.Fatalf("settled webhook err: %v", err)
	}
	if got := testutil.ToFloat64(m.WebhooksTotal.WithLabelValues("btcpay", "accepted")); got != 1 {
		t.Fatalf("accepted = %v, want 1", got)
	}
}
