package repository

import (
	"context"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/veritasvpn/services/billing-svc/internal/migrate"
	"github.com/veritasvpn/services/billing-svc/internal/model"
)

func moonPayTestPG(t *testing.T) (*Postgres, *pgxpool.Pool) {
	t.Helper()
	dsn := os.Getenv("SECURITY_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires disposable SECURITY_TEST_DATABASE_URL")
	}
	ctx := context.Background()
	admin, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := fmt.Sprintf("b7_%d", time.Now().UnixNano())
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		_, _ = admin.Exec(ctx, "DROP SCHEMA "+schema+" CASCADE")
		admin.Close()
	})
	// CREATE EXTENSION IF NOT EXISTS is not safe against concurrent sessions
	// creating the same extension (other packages run migrations in parallel
	// on the shared CI database), so retry that transient duplicate.
	var err2 error
	for attempt := 0; attempt < 10; attempt++ {
		err2 = migrate.Up(ctx, pool)
		if err2 == nil || !strings.Contains(err2.Error(), "pg_extension_name_index") {
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	if err2 != nil {
		t.Fatalf("migrate: %v", err2)
	}
	return NewPostgres(pool), pool
}

func TestPostgresMoonPayLifecycle(t *testing.T) {
	pg, pool := moonPayTestPG(t)
	ctx := context.Background()
	sub := &model.Subscription{AccountID: "acct-pg", Tier: model.TierFree, Status: model.StatusActive, PaymentMethod: model.PaymentNone,
		CurrentPeriodStart: time.Now(), CurrentPeriodEnd: time.Now().Add(time.Hour)}
	if err := pg.CreateSubscription(ctx, sub); err != nil {
		t.Fatal(err)
	}
	exp := time.Now().UTC().Add(time.Hour)
	pr := &model.PaymentRecord{SubscriptionID: sub.ID, AccountID: "acct-pg", Amount: 300, Currency: "usd", Status: model.PaymentPending,
		PlanID: model.PlanMonthly, PeriodDays: 30, OrderRef: "refpg1", Asset: "usdc", Chain: "solana", ExpectedMinor: 3000000, CheckoutExpiresAt: &exp}
	if err := pg.CreateMoonPayPayment(ctx, pr); err != nil {
		t.Fatal(err)
	}
	if err := pg.AttachMoonPayCharge(ctx, "refpg1", "charge-pg-1"); err != nil {
		t.Fatal(err)
	}
	if err := pg.AttachMoonPayCharge(ctx, "refpg1", "charge-pg-1"); err != nil {
		t.Fatalf("idempotent attach: %v", err)
	}
	got, err := pg.GetMoonPayPaymentByChargeToken(ctx, "charge-pg-1")
	if err != nil || got.OrderRef != "refpg1" || got.ExpectedMinor != 3000000 {
		t.Fatalf("by token: %+v %v", got, err)
	}
	if open, err := pg.ListOpenMoonPayPayments(ctx, "acct-pg"); err != nil || len(open) != 1 {
		t.Fatalf("open = %v %v", open, err)
	}

	// Underpaid progress is cumulative, never summed.
	_ = pg.RecordMoonPayUnderpaid(ctx, got.ID, 1000000)
	_ = pg.RecordMoonPayUnderpaid(ctx, got.ID, 2000000)
	_ = pg.RecordMoonPayUnderpaid(ctx, got.ID, 1500000)
	got, _ = pg.GetMoonPayPaymentByOrderRef(ctx, "refpg1")
	if got.ReceivedMinor != 2000000 || got.ProviderState != "underpaid" {
		t.Fatalf("underpaid row = %+v", got)
	}
	// Underpaid rows are not expired by the checkout expiry.
	if n, err := pg.FailExpiredMoonPayPayments(ctx, exp.Add(time.Hour), 15*time.Minute); err != nil || n != 0 {
		t.Fatalf("expiry touched underpaid row: %d %v", n, err)
	}

	apply := func(p *model.PaymentRecord, s *model.Subscription) error {
		s.Tier = model.TierPremium
		s.Status = model.StatusActive
		s.PaymentMethod = model.PaymentMoonPay
		s.CurrentPeriodStart = time.Now().UTC()
		s.CurrentPeriodEnd = time.Now().UTC().Add(30 * 24 * time.Hour)
		return nil
	}
	// Concurrent webhook + poll settle once.
	var wg sync.WaitGroup
	results := make([]bool, 4)
	for i := range results {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			already, _, err := pg.SettleMoonPayOrderTx(ctx, "refpg1", MoonPaySettlement{ProviderPaymentID: "tx-pg-1", ReceivedMinor: 3000000, ProviderState: "paid"}, apply)
			if err != nil {
				t.Errorf("settle: %v", err)
			}
			results[i] = already
		}(i)
	}
	wg.Wait()
	credited := 0
	for _, a := range results {
		if !a {
			credited++
		}
	}
	if credited != 1 {
		t.Fatalf("credited %d times, want 1", credited)
	}
	got, _ = pg.GetMoonPayPaymentByProviderPaymentID(ctx, "tx-pg-1")
	if got == nil || got.Status != "completed" || got.CreditedPeriodEnd == nil || got.NeedsReview {
		t.Fatalf("settled row = %+v", got)
	}
	var method string
	_ = pool.QueryRow(ctx, "SELECT payment_method FROM subscriptions WHERE account_id = 'acct-pg'").Scan(&method)
	if method != "moonpay" {
		t.Fatalf("method = %s", method)
	}

	// Overpaid flag + review queries.
	if err := pg.FlagMoonPayReview(ctx, got.ID, "overpaid", 5000000, ""); err != nil {
		t.Fatal(err)
	}
	if n, _ := pg.CountNeedsReview(ctx); n != 1 {
		t.Fatalf("needs review = %d", n)
	}
	if r, _ := pg.LatestMoonPayReview(ctx, "acct-pg"); r != "overpaid" {
		t.Fatalf("review = %q", r)
	}

	// Late settlement from failed sets needs_review.
	pr2 := &model.PaymentRecord{SubscriptionID: sub.ID, AccountID: "acct-pg", Amount: 300, Currency: "usd", Status: model.PaymentPending,
		PlanID: model.PlanMonthly, PeriodDays: 30, OrderRef: "refpg2", Asset: "usdt", Chain: "solana", ExpectedMinor: 3000000, CheckoutExpiresAt: &exp}
	if err := pg.CreateMoonPayPayment(ctx, pr2); err != nil {
		t.Fatal(err)
	}
	if err := pg.AttachMoonPayCharge(ctx, "refpg2", "charge-pg-2"); err != nil {
		t.Fatal(err)
	}
	if n, err := pg.FailExpiredMoonPayPayments(ctx, exp.Add(time.Hour), 15*time.Minute); err != nil || n != 1 {
		t.Fatalf("expiry n=%d err=%v", n, err)
	}
	_, late, err := pg.SettleMoonPayOrderTx(ctx, "refpg2", MoonPaySettlement{ChargeToken: "charge-pg-2", ProviderPaymentID: "tx-pg-2", ReceivedMinor: 3000000}, apply)
	if err != nil || !late {
		t.Fatalf("late settle: late=%v err=%v", late, err)
	}
	got2, _ := pg.GetMoonPayPaymentByOrderRef(ctx, "refpg2")
	if got2.Status != "completed" || !got2.NeedsReview || got2.ProviderTransactionID != "charge-pg-2" {
		t.Fatalf("late row = %+v", got2)
	}
	if r, _ := pg.LatestMoonPayReview(ctx, "acct-pg"); r != "unmatched" {
		t.Fatalf("latest review = %q", r)
	}
}
